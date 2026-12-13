import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  createSignalingServer,
  type NullMeshSignalingServer,
} from '@nullmesh/signaling';
import { generateRoomInvite, type ServerToClientSignal } from '@nullmesh/core';

async function connectAndJoin(
  url: string,
  roomToken: string,
  peerId: string
): Promise<{ ws: WebSocket; firstMessage: ServerToClientSignal }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('error', reject);
    ws.once('message', (data) => {
      const msg = JSON.parse(data.toString('utf8')) as ServerToClientSignal;
      resolve({ ws, firstMessage: msg });
    });
    ws.once('open', () => {
      ws.send(JSON.stringify({ type: 'join', roomToken, peerId }));
    });
  });
}

describe('Stateless RAM-only Signaling Server', () => {
  let server: NullMeshSignalingServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.destroy();
      server = null;
    }
  });

  it('enforces 6-peer cap, relays opaque envelopes, and cleans RAM immediately on exit', async () => {
    server = await createSignalingServer({ host: '127.0.0.1', port: 0, maxPeersPerRoom: 6 });
    const invite = await generateRoomInvite();

    const sockets: WebSocket[] = [];
    for (let i = 1; i <= 6; i++) {
      const { ws, firstMessage } = await connectAndJoin(
        server.url,
        invite.rendezvousToken,
        `peer-${i}`
      );
      expect(firstMessage.type).toBe('joined');
      sockets.push(ws);
    }

    expect(server.getMetrics()).toEqual({ activeRooms: 1, activePeers: 6 });

    // 7th peer must receive room-full
    const seventh = await connectAndJoin(server.url, invite.rendezvousToken, 'peer-7');
    expect(seventh.firstMessage).toEqual({ type: 'room-full', maxPeers: 6 });
    seventh.ws.close();

    // Relay opaque envelope from peer-1 to peer-2
    const relayReceived = new Promise<ServerToClientSignal>((resolve) => {
      sockets[1]!.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as ServerToClientSignal;
        if (msg.type === 'relay') resolve(msg);
      });
    });

    sockets[0]!.send(
      JSON.stringify({
        type: 'relay',
        to: 'peer-2',
        envelope: { iv: 'abc', ciphertext: 'opaque-gcm-blob', seq: 1 },
      })
    );
    const relayed = await relayReceived;
    expect(relayed).toEqual({
      type: 'relay',
      from: 'peer-1',
      envelope: { iv: 'abc', ciphertext: 'opaque-gcm-blob', seq: 1 },
    });

    // Disconnect all peers and verify RAM is scrubbed back to 0 rooms / 0 peers
    await Promise.all(
      sockets.map(
        (ws) =>
          new Promise<void>((resolve) => {
            ws.once('close', () => resolve());
            ws.close();
          })
      )
    );

    // Wait briefly for server-side TCP FIN close handlers to execute
    for (let i = 0; i < 10 && server.getMetrics().activePeers > 0; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }

    expect(server.getMetrics()).toEqual({ activeRooms: 0, activePeers: 0 });
    invite.secret.zeroize();
  });

  it('responds to keepalive ping with pong and replaces stale sockets on same-peer reconnect', async () => {
    server = await createSignalingServer({ host: '127.0.0.1', port: 0, maxPeersPerRoom: 6 });
    const invite = await generateRoomInvite();

    const p1 = await connectAndJoin(server.url, invite.rendezvousToken, 'peer-1');
    const p2Old = await connectAndJoin(server.url, invite.rendezvousToken, 'peer-2');
    expect(p2Old.firstMessage).toEqual({
      type: 'joined',
      peerId: 'peer-2',
      peers: ['peer-1'],
      maxPeers: 6,
    });

    // Verify application-level ping/pong keepalive
    const pongPromise = new Promise<ServerToClientSignal>((resolve) => {
      p1.ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as ServerToClientSignal;
        if (msg.type === 'pong') resolve(msg);
      });
    });
    p1.ws.send(JSON.stringify({ type: 'ping' }));
    expect(await pongPromise).toEqual({ type: 'pong' });

    // Track peer-left + peer-joined on p1 when peer-2 reconnects before old socket closes
    const p1Events: string[] = [];
    p1.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as ServerToClientSignal;
      if (msg.type === 'peer-left' || msg.type === 'peer-joined') {
        p1Events.push(`${msg.type}:${msg.peerId}`);
      }
    });
    const oldClosed = new Promise<void>((resolve) => {
      p2Old.ws.once('close', () => resolve());
    });

    const p2New = await connectAndJoin(server.url, invite.rendezvousToken, 'peer-2');
    expect(p2New.firstMessage).toEqual({
      type: 'joined',
      peerId: 'peer-2',
      peers: ['peer-1'],
      maxPeers: 6,
    });

    await oldClosed;
    for (let i = 0; i < 10 && p1Events.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(p1Events).toEqual(['peer-left:peer-2', 'peer-joined:peer-2']);
    expect(server.getMetrics()).toEqual({ activeRooms: 1, activePeers: 2 });

    p1.ws.close();
    p2New.ws.close();
    invite.secret.zeroize();
  });
});
