import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSignedNostrEvent,
  deriveRendezvousToken,
  deriveRotatingRelayTag,
  deriveRoomSignalingKey,
  deriveSecretFromPassphrase,
  encryptEnvelope,
  generateNostrKeypair,
  getRelaySlotIndex,
  type BlindSignalingPayload,
} from '@nullmesh/core';
import { NOSTR_EPHEMERAL_KIND, NostrSignalingTransport } from '../src/webrtc/nostrSignaling.js';

class MockWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = 0;
  sentFrames: unknown[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = MockWebSocket.OPEN;
      this.onopen?.({});
    });
  }

  send(data: string): void {
    this.sentFrames.push(JSON.parse(data));
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({});
  }

  emitFrame(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

async function buildWireEvent(params: {
  signalingKey: CryptoKey;
  rendezvousToken: string;
  tag: string;
  from: string;
  to: string;
  seq: number;
  sentAtMs: number;
  payload: BlindSignalingPayload;
}) {
  const kp = generateNostrKeypair();
  const envelope = await encryptEnvelope(
    params.signalingKey,
    {
      from: params.from,
      to: params.to,
      seq: params.seq,
      sentAtMs: params.sentAtMs,
      payload: params.payload,
    },
    `nostr:${params.rendezvousToken}`,
    params.seq
  );
  return createSignedNostrEvent({
    secretKeyHex: kp.secretKeyHex,
    pubkeyHex: kp.pubkeyHex,
    kind: NOSTR_EPHEMERAL_KIND,
    tags: [['t', params.tag]],
    content: JSON.stringify(envelope),
  });
}

describe('NostrSignalingTransport EOSE & Replay Protection', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    vi.stubGlobal('window', globalThis);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes since filter, drops pre-EOSE cached events and stale timestamps, and delivers live events once', async () => {
    const roomSecret = await deriveSecretFromPassphrase('amber-falcon-quartz-drift');
    const rendezvousToken = await deriveRendezvousToken(roomSecret);
    const signalingKey = await deriveRoomSignalingKey(roomSecret);
    const currentTag = await deriveRotatingRelayTag(roomSecret, getRelaySlotIndex());

    const received: Array<{ fromPeerId: string; payload: BlindSignalingPayload }> = [];
    const transport = new NostrSignalingTransport({
      relayUrls: ['wss://relay-a.example', 'wss://relay-b.example'],
      roomSecret,
      rendezvousToken,
      signalingKey,
      localPeerId: 'nm-local',
      callbacks: {
        onSignal: (fromPeerId, payload) => received.push({ fromPeerId, payload }),
        onRelayStatusChange: () => {},
        onLog: () => {},
      },
    });

    const connectPromise = transport.connect();
    await vi.waitFor(() => {
      expect(MockWebSocket.instances.length).toBe(2);
      expect(MockWebSocket.instances[0]!.sentFrames.length).toBe(1);
    });

    const wsA = MockWebSocket.instances[0]!;
    const wsB = MockWebSocket.instances[1]!;

    // Verify REQ filter includes `since`
    const reqFrame = wsA.sentFrames[0] as [string, string, { kinds: number[]; '#t': string[]; since?: number }];
    expect(reqFrame[0]).toBe('REQ');
    const subId = reqFrame[1];
    expect(typeof reqFrame[2].since).toBe('number');

    // 1) Pre-EOSE cached event must be dropped
    const cachedEv = await buildWireEvent({
      signalingKey,
      rendezvousToken,
      tag: currentTag,
      from: 'nm-ghost',
      to: '*',
      seq: 1,
      sentAtMs: Date.now(),
      payload: {
        kind: 'hello',
        displayName: 'Ghost',
        x25519PublicKey: 'pk-ghost',
        epoch: 1,
      },
    });
    wsA.emitFrame(['EVENT', subId, cachedEv]);
    await new Promise((r) => setTimeout(r, 20));
    expect(received.length).toBe(0);

    // Emit EOSE on both relays to complete connect
    wsA.emitFrame(['EOSE', subId]);
    wsB.emitFrame(['EOSE', subId]);
    await connectPromise;

    // 2) Stale post-EOSE event (> 2 minutes old) must be dropped
    const staleEv = await buildWireEvent({
      signalingKey,
      rendezvousToken,
      tag: currentTag,
      from: 'nm-old',
      to: '*',
      seq: 1,
      sentAtMs: Date.now() - 180_000,
      payload: {
        kind: 'hello',
        displayName: 'Old',
        x25519PublicKey: 'pk-old',
        epoch: 1,
      },
    });
    wsA.emitFrame(['EVENT', subId, staleEv]);
    await new Promise((r) => setTimeout(r, 20));
    expect(received.length).toBe(0);

    // 3) Live post-EOSE event arrives on both relays -> delivered exactly once
    const liveEv = await buildWireEvent({
      signalingKey,
      rendezvousToken,
      tag: currentTag,
      from: 'nm-shadow',
      to: '*',
      seq: 1,
      sentAtMs: Date.now(),
      payload: {
        kind: 'hello',
        displayName: 'th3shadow',
        x25519PublicKey: 'pk-shadow',
        epoch: 1,
        requestReply: true,
        clientInstanceId: 'cli-shadow',
      },
    });
    wsA.emitFrame(['EVENT', subId, liveEv]);
    wsB.emitFrame(['EVENT', subId, liveEv]);

    await vi.waitFor(() => {
      expect(received.length).toBe(1);
    });
    expect(received[0]!.fromPeerId).toBe('nm-shadow');
    expect(received[0]!.payload.kind).toBe('hello');

    transport.close();
    roomSecret.zeroize();
  });
});
