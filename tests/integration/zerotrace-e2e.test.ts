import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  EphemeralChatStore,
  EphemeralIdentity,
  MAX_ROOM_PEERS,
  MeshBandwidthController,
  PanicWipeRegistry,
  ReplayGuard,
  RoomController,
  SFrameCryptoEngine,
  ScreenShareSlotGuard,
  ZeroizeBuffer,
  decryptEnvelope,
  deriveRendezvousToken,
  deriveRoomMediaKeyMaterial,
  deriveRoomSignalingKey,
  encryptEnvelope,
  generateRoomInvite,
  parseRoomInvite,
  type ServerToClientSignal,
} from '@nullmesh/core';
import {
  createSignalingServer,
  type NullMeshSignalingServer,
} from '@nullmesh/signaling';

function snapshotTree(dir: string): string[] {
  const entries: string[] = [];
  const walk = (current: string) => {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      if (item.name === 'node_modules' || item.name === '.git') continue;
      const full = path.join(current, item.name);
      entries.push(full);
      if (item.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return entries.sort();
}

describe('6-Peer E2EE Lifecycle & Zero-Disk-Write Audit', () => {
  let server: NullMeshSignalingServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.destroy();
      server = null;
    }
  });

  it('runs a full 6-peer encrypted room lifecycle with ZERO fs writes and clean Panic Wipe', async () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const treeBefore = snapshotTree(repoRoot);

    // Instrument Node fs write methods during the live session
    const diskWrites: string[] = [];
    const orig = {
      writeFile: fs.writeFile,
      writeFileSync: fs.writeFileSync,
      appendFile: fs.appendFile,
      appendFileSync: fs.appendFileSync,
      createWriteStream: fs.createWriteStream,
      mkdir: fs.mkdir,
      mkdirSync: fs.mkdirSync,
      openSync: fs.openSync,
      pWriteFile: fsPromises.writeFile,
      pAppendFile: fsPromises.appendFile,
      pMkdir: fsPromises.mkdir,
      pOpen: fsPromises.open,
    };

    const recordWrite = (op: string, target: unknown) => {
      diskWrites.push(`${op}:${String(target)}`);
    };

    (fs as unknown as Record<string, unknown>).writeFileSync = (p: unknown, ...rest: unknown[]) => {
      recordWrite('writeFileSync', p);
      return (orig.writeFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    };
    (fs as unknown as Record<string, unknown>).appendFileSync = (p: unknown, ...rest: unknown[]) => {
      recordWrite('appendFileSync', p);
      return (orig.appendFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    };
    (fs as unknown as Record<string, unknown>).mkdirSync = (p: unknown, ...rest: unknown[]) => {
      recordWrite('mkdirSync', p);
      return (orig.mkdirSync as (...a: unknown[]) => unknown)(p, ...rest);
    };
    (fs as unknown as Record<string, unknown>).createWriteStream = (p: unknown, ...rest: unknown[]) => {
      recordWrite('createWriteStream', p);
      return (orig.createWriteStream as (...a: unknown[]) => unknown)(p, ...rest);
    };
    (fsPromises as unknown as Record<string, unknown>).writeFile = (p: unknown, ...rest: unknown[]) => {
      recordWrite('promises.writeFile', p);
      return (orig.pWriteFile as (...a: unknown[]) => unknown)(p, ...rest);
    };
    (fsPromises as unknown as Record<string, unknown>).mkdir = (p: unknown, ...rest: unknown[]) => {
      recordWrite('promises.mkdir', p);
      return (orig.pMkdir as (...a: unknown[]) => unknown)(p, ...rest);
    };

    try {
      server = await createSignalingServer({ host: '127.0.0.1', port: 0, maxPeersPerRoom: 6 });
      const hostInvite = await generateRoomInvite();

      interface SimPeer {
        id: string;
        ws: WebSocket;
        secret: ZeroizeBuffer;
        sigKey: CryptoKey;
        identity: EphemeralIdentity;
        room: RoomController;
        chat: EphemeralChatStore;
        sframe: SFrameCryptoEngine;
        slots: ScreenShareSlotGuard;
        bw: MeshBandwidthController;
        replay: ReplayGuard;
        registry: PanicWipeRegistry;
        secretRawView: Uint8Array;
      }

      const peers: SimPeer[] = [];

      // Connect 6 concurrent peers using the shared invite URI
      for (let i = 1; i <= MAX_ROOM_PEERS; i++) {
        const peerId = `sim-peer-${i}`;
        const secret = parseRoomInvite(hostInvite.uri);
        const token = await deriveRendezvousToken(secret);
        const sigKey = await deriveRoomSignalingKey(secret);
        const identity = await EphemeralIdentity.create();
        const registry = new PanicWipeRegistry();
        const secretRawView = secret.view();
        registry.registerBuffer(secret);

        const chat = new EphemeralChatStore(250);
        registry.registerStore(chat);

        const sframe = new SFrameCryptoEngine();
        const epoch1 = await deriveRoomMediaKeyMaterial(secret, 1);
        await sframe.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
        epoch1.keyBytes.zeroize();
        epoch1.baseSalt.zeroize();

        const ws = await new Promise<WebSocket>((resolve, reject) => {
          const sock = new WebSocket(server!.url);
          sock.once('error', reject);
          sock.once('message', (raw) => {
            const msg = JSON.parse(raw.toString('utf8')) as ServerToClientSignal;
            if (msg.type === 'joined') resolve(sock);
            else reject(new Error(`Unexpected join response: ${msg.type}`));
          });
          sock.once('open', () => {
            sock.send(JSON.stringify({ type: 'join', roomToken: token, peerId }));
          });
        });
        registry.registerConnection(ws);

        peers.push({
          id: peerId,
          ws,
          secret,
          sigKey,
          identity,
          room: new RoomController(peerId, MAX_ROOM_PEERS),
          chat,
          sframe,
          slots: new ScreenShareSlotGuard(2),
          bw: new MeshBandwidthController({ uplinkCapKbps: 35000 }),
          replay: new ReplayGuard(),
          registry,
          secretRawView,
        });
      }

      expect(server.getMetrics()).toEqual({ activeRooms: 1, activePeers: 6 });

      // Verify 7th peer is rejected
      const seventhBlocked = await new Promise<boolean>((resolve) => {
        const sock = new WebSocket(server!.url);
        sock.once('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8')) as ServerToClientSignal;
          sock.close();
          resolve(msg.type === 'room-full');
        });
        sock.once('open', () => {
          sock.send(
            JSON.stringify({
              type: 'join',
              roomToken: hostInvite.rendezvousToken,
              peerId: 'sim-peer-7',
            })
          );
        });
      });
      expect(seventhBlocked).toBe(true);

      // Simulate encrypted SDP relay via blind server from peer 1 to peer 2
      const p1 = peers[0]!;
      const p2 = peers[1]!;
      const p3 = peers[2]!;

      const receivedByP2 = new Promise<ServerToClientSignal>((resolve) => {
        p2.ws.on('message', (raw) => {
          const m = JSON.parse(raw.toString('utf8')) as ServerToClientSignal;
          if (m.type === 'relay') resolve(m);
        });
      });

      const sigEnv = await encryptEnvelope(
        p1.sigKey,
        { kind: 'sdp', sdpType: 'offer', sdp: 'v=0\r\nm=video ... AV1' },
        `sig:${hostInvite.rendezvousToken}:${p1.id}:${p2.id}`,
        1
      );
      p1.ws.send(JSON.stringify({ type: 'relay', to: p2.id, envelope: sigEnv }));
      const relayed = await receivedByP2;
      expect(relayed.type).toBe('relay');
      if (relayed.type === 'relay') {
        const decSdp = await decryptEnvelope<{ sdp: string }>(
          p2.sigKey,
          relayed.envelope,
          `sig:${hostInvite.rendezvousToken}:${p1.id}:${p2.id}`,
          { guard: p2.replay, streamKey: p1.id }
        );
        expect(decSdp.sdp).toContain('AV1');
      }

      // Pairwise X25519 E2EE chat into RAM ring buffers
      const k12 = await p1.identity.derivePeerKey(
        p2.identity.publicKeyBase64Url,
        hostInvite.rendezvousToken,
        p1.id,
        p2.id
      );
      const k21 = await p2.identity.derivePeerKey(
        p1.identity.publicKeyBase64Url,
        hostInvite.rendezvousToken,
        p2.id,
        p1.id
      );
      const chatCipher = await encryptEnvelope(k12, { kind: 'chat', text: 'RAM-only secret' }, 'dc', 1);
      const chatPlain = await decryptEnvelope<{ text: string }>(k21, chatCipher, 'dc');
      p2.chat.push({ id: 'c1', senderId: p1.id, senderName: 'Peer1', text: chatPlain.text });
      const chatBufRaw = p2.chat.getActiveBuffers()[0]!.view();

      // 2 concurrent screen shares claimed; 3rd denied
      expect(p1.slots.claimSlot(p1.id).granted).toBe(true);
      expect(p1.slots.claimSlot(p2.id).granted).toBe(true);
      expect(p1.slots.claimSlot(p3.id).granted).toBe(false);

      // Per-peer viewer quality divergence: p2 steps down to 720p30 while p3 stays 1440p60
      p1.bw.setSourcePreset('1440p60-high');
      p1.bw.setViewerPreset(p2.id, '720p30');
      expect(p1.bw.computePeerEncodingParams(p2.id, 5).effectiveHeight).toBe(720);
      expect(p1.bw.computePeerEncodingParams(p3.id, 5).effectiveHeight).toBe(1440);

      // SFrame audio/video frame encryption + epoch rotation on leave
      const mediaSample = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
      const encFrame = await p1.sframe.encryptFrame(mediaSample, p1.id, 0);
      const decFrame = await p2.sframe.decryptFrame(encFrame, p1.id, 0);
      expect(decFrame.frame).toEqual(mediaSample);

      const epoch2 = await deriveRoomMediaKeyMaterial(p1.secret, 2);
      await p1.sframe.rotateEpoch(2, epoch2.keyBytes.view(), epoch2.baseSalt.view(), false);
      await p2.sframe.rotateEpoch(2, epoch2.keyBytes.view(), epoch2.baseSalt.view(), false);
      epoch2.keyBytes.zeroize();
      epoch2.baseSalt.zeroize();
      await expect(p2.sframe.decryptFrame(encFrame, p1.id, 0)).rejects.toThrow();

      // Panic Wipe across all 6 peers
      for (const peer of peers) {
        peer.sframe.destroy();
        peer.identity.wipe();
        const report = peer.registry.panicWipe();
        expect(report.buffersZeroed).toBeGreaterThanOrEqual(1);
        expect(peer.secretRawView.every((b) => b === 0)).toBe(true);
      }
      hostInvite.secret.zeroize();
      expect(chatBufRaw.every((b) => b === 0)).toBe(true);

      // Wait briefly for server close callbacks to finish cleaning RAM
      await new Promise((r) => setTimeout(r, 80));
      expect(server.getMetrics()).toEqual({ activeRooms: 0, activePeers: 0 });

      // Assert ZERO filesystem writes occurred during the entire 6-peer session
      expect(diskWrites).toEqual([]);
      const treeAfter = snapshotTree(repoRoot);
      expect(treeAfter).toEqual(treeBefore);
    } finally {
      Object.assign(fs, {
        writeFile: orig.writeFile,
        writeFileSync: orig.writeFileSync,
        appendFile: orig.appendFile,
        appendFileSync: orig.appendFileSync,
        createWriteStream: orig.createWriteStream,
        mkdir: orig.mkdir,
        mkdirSync: orig.mkdirSync,
        openSync: orig.openSync,
      });
      Object.assign(fsPromises, {
        writeFile: orig.pWriteFile,
        appendFile: orig.pAppendFile,
        mkdir: orig.pMkdir,
        open: orig.pOpen,
      });
    }
  });
});
