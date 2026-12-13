import {
  ReplayGuard,
  ZeroizeBuffer,
  createSignedNostrEvent,
  decryptEnvelope,
  deriveRelaySubscriptionTags,
  encryptEnvelope,
  generateNostrKeypair,
  getRelaySlotIndex,
  type BlindSignalingPayload,
  type EncryptedEnvelope,
  type NostrEvent,
} from '@nullmesh/core';

export const NOSTR_EPHEMERAL_KIND = 25050;
const MAX_SEEN_EVENT_IDS = 2000;

interface NostrWirePacket {
  from: string;
  to: string;
  seq: number;
  sentAtMs?: number;
  payload: BlindSignalingPayload;
}

export interface NostrSignalingCallbacks {
  onSignal: (fromPeerId: string, payload: BlindSignalingPayload) => void;
  onRelayStatusChange: (connectedCount: number, totalCount: number) => void;
  onLog: (message: string, details?: Record<string, unknown>) => void;
}

interface RelaySocketState {
  url: string;
  ws: WebSocket | null;
  connected: boolean;
  eose: boolean;
  reconnectAttempt: number;
  reconnectTimer: number | null;
}

export interface NostrSignalingOptions {
  relayUrls: string[];
  roomSecret: ZeroizeBuffer;
  rendezvousToken: string;
  signalingKey: CryptoKey;
  localPeerId: string;
  callbacks: NostrSignalingCallbacks;
}

function randomHex4(): string {
  const b = new Uint8Array(4);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
}

export class NostrSignalingTransport {
  private readonly relayUrls: string[];
  private readonly roomSecret: ZeroizeBuffer;
  private readonly rendezvousToken: string;
  private readonly signalingKey: CryptoKey;
  private readonly localPeerId: string;
  private readonly callbacks: NostrSignalingCallbacks;

  private keypair: { secretKeyHex: string; pubkeyHex: string } | null;
  private readonly relays = new Map<string, RelaySocketState>();
  private readonly seenEventIds = new Set<string>();
  private readonly replayGuard = new ReplayGuard();
  private readonly subId = `nm-${randomHex4()}`;

  private currentSlotIndex = 0;
  private currentTag = '';
  private subscriptionTags: [string, string, string] = ['', '', ''];
  private slotRefreshTimer: number | null = null;
  private txSeq = 1;
  private closed = false;
  private sendChain: Promise<void> = Promise.resolve();

  constructor(options: NostrSignalingOptions) {
    this.relayUrls = Array.from(
      new Set(options.relayUrls.map((u) => u.trim()).filter(Boolean))
    );
    this.roomSecret = options.roomSecret;
    this.rendezvousToken = options.rendezvousToken;
    this.signalingKey = options.signalingKey;
    this.localPeerId = options.localPeerId;
    this.callbacks = options.callbacks;
    this.keypair = generateNostrKeypair();
  }

  getStatus(): { connected: number; total: number } {
    let connected = 0;
    for (const st of this.relays.values()) {
      if (st.connected) connected++;
    }
    return { connected, total: this.relayUrls.length };
  }

  private emitRelayStatus(): void {
    const st = this.getStatus();
    this.callbacks.onRelayStatusChange(st.connected, st.total);
  }

  private rememberEventId(id: string): void {
    if (this.seenEventIds.has(id)) return;
    this.seenEventIds.add(id);
    if (this.seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const oldest = this.seenEventIds.values().next().value;
      if (typeof oldest === 'string') {
        this.seenEventIds.delete(oldest);
      }
    }
  }

  private async refreshSlotTags(forceResubscribe: boolean): Promise<boolean> {
    if (this.closed) return false;
    const slot = getRelaySlotIndex();
    if (!forceResubscribe && this.currentTag && slot === this.currentSlotIndex) {
      return false;
    }
    const derived = await deriveRelaySubscriptionTags(this.roomSecret);
    if (this.closed) return false;
    const changed = derived.currentTag !== this.currentTag;
    this.currentSlotIndex = derived.slotIndex;
    this.currentTag = derived.currentTag;
    this.subscriptionTags = derived.tags;
    if (changed || forceResubscribe) {
      this.resubscribeAllRelays();
    }
    return changed;
  }

  private sendReq(state: RelaySocketState): void {
    const ws = state.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.currentTag) return;
    state.eose = false;
    try {
      ws.send(
        JSON.stringify([
          'REQ',
          this.subId,
          {
            kinds: [NOSTR_EPHEMERAL_KIND],
            '#t': this.subscriptionTags,
            since: Math.floor(Date.now() / 1000),
          },
        ])
      );
    } catch {
      // ignore transient socket error
    }
  }

  private resubscribeAllRelays(): void {
    for (const st of this.relays.values()) {
      if (st.ws && st.ws.readyState === WebSocket.OPEN) {
        this.sendReq(st);
      }
    }
  }

  async connect(): Promise<void> {
    if (this.closed) {
      throw new Error('Nostr transport is closed');
    }
    if (this.relayUrls.length === 0) {
      throw new Error('At least one ephemeral relay URL is required');
    }

    await this.refreshSlotTags(true);

    if (this.slotRefreshTimer === null) {
      this.slotRefreshTimer = window.setInterval(() => {
        void this.refreshSlotTags(false);
      }, 30_000);
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let firstOpenFallbackTimer: number | null = null;
      const overallTimer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          if (firstOpenFallbackTimer !== null) clearTimeout(firstOpenFallbackTimer);
          const anyConnected = this.getStatus().connected > 0;
          if (anyConnected) {
            resolve();
          } else {
            reject(new Error('Unable to connect to any ephemeral Nostr relay'));
          }
        }
      }, 7000);

      const finishSuccess = () => {
        if (settled) return;
        settled = true;
        clearTimeout(overallTimer);
        if (firstOpenFallbackTimer !== null) {
          clearTimeout(firstOpenFallbackTimer);
          firstOpenFallbackTimer = null;
        }
        resolve();
      };

      const onRelayOpen = () => {
        if (!settled && firstOpenFallbackTimer === null) {
          firstOpenFallbackTimer = window.setTimeout(() => {
            if (this.getStatus().connected > 0) {
              finishSuccess();
            }
          }, 800);
        }
      };

      const onRelayEose = () => {
        finishSuccess();
      };

      for (const url of this.relayUrls) {
        const state: RelaySocketState = {
          url,
          ws: null,
          connected: false,
          eose: false,
          reconnectAttempt: 0,
          reconnectTimer: null,
        };
        this.relays.set(url, state);
        this.openRelaySocket(state, onRelayOpen, onRelayEose);
      }
    });
  }

  private openRelaySocket(
    state: RelaySocketState,
    onFirstOpen?: () => void,
    onEose?: () => void
  ): void {
    if (this.closed) return;
    if (state.reconnectTimer !== null) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(state.url);
    } catch {
      this.scheduleRelayReconnect(state);
      return;
    }

    state.ws = ws;

    ws.onopen = () => {
      if (this.closed || state.ws !== ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }
      state.connected = true;
      state.reconnectAttempt = 0;
      this.sendReq(state);
      this.emitRelayStatus();
      this.callbacks.onLog(`Connected to ephemeral relay ${state.url}`);
      onFirstOpen?.();
    };

    ws.onmessage = (ev) => {
      if (this.closed || state.ws !== ws) return;
      void this.handleRelayMessage(state, String(ev.data), onEose);
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };

    ws.onclose = () => {
      if (state.ws !== ws) return;
      state.ws = null;
      const wasConnected = state.connected;
      state.connected = false;
      state.eose = false;
      if (wasConnected) {
        this.emitRelayStatus();
      }
      if (!this.closed) {
        this.scheduleRelayReconnect(state);
      }
    };
  }

  private scheduleRelayReconnect(state: RelaySocketState): void {
    if (this.closed || state.reconnectTimer !== null) return;
    const schedule = [1500, 3000, 5000, 10000];
    const delay = schedule[Math.min(state.reconnectAttempt, schedule.length - 1)]!;
    state.reconnectAttempt += 1;
    state.reconnectTimer = window.setTimeout(() => {
      state.reconnectTimer = null;
      if (!this.closed) {
        this.openRelaySocket(state);
      }
    }, delay);
  }

  private async handleRelayMessage(
    state: RelaySocketState,
    raw: string,
    onEose?: () => void
  ): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(parsed) || parsed.length < 2) return;

    const frameType = parsed[0];
    if (frameType === 'EOSE') {
      state.eose = true;
      onEose?.();
      return;
    }

    if (frameType !== 'EVENT' || parsed.length < 3) return;
    if (!state.eose) {
      // Drop historical/cached events replayed by relays before EOSE
      return;
    }
    const ev = parsed[2] as Partial<NostrEvent> | undefined;
    if (
      !ev ||
      ev.kind !== NOSTR_EPHEMERAL_KIND ||
      typeof ev.id !== 'string' ||
      typeof ev.content !== 'string'
    ) {
      return;
    }

    if (this.seenEventIds.has(ev.id)) {
      return;
    }
    this.rememberEventId(ev.id);

    let envelope: EncryptedEnvelope;
    try {
      envelope = JSON.parse(ev.content) as EncryptedEnvelope;
    } catch {
      return;
    }

    let packet: NostrWirePacket;
    try {
      packet = await decryptEnvelope<NostrWirePacket>(
        this.signalingKey,
        envelope,
        `nostr:${this.rendezvousToken}`
      );
    } catch {
      // Event on the shared relay did not decrypt with our room key — ignore silently
      return;
    }

    if (
      !packet ||
      typeof packet.from !== 'string' ||
      typeof packet.to !== 'string' ||
      typeof packet.seq !== 'number' ||
      !packet.payload ||
      typeof packet.payload !== 'object'
    ) {
      return;
    }

    if (
      typeof packet.sentAtMs === 'number' &&
      Math.abs(Date.now() - packet.sentAtMs) > 120_000
    ) {
      return;
    }

    if (packet.from === this.localPeerId) {
      return;
    }
    if (!this.replayGuard.accept(`nostr:${packet.from}`, packet.seq)) {
      return;
    }
    if (packet.to !== '*' && packet.to !== this.localPeerId) {
      return;
    }

    this.callbacks.onSignal(packet.from, packet.payload);
  }

  async send(to: string, payload: BlindSignalingPayload): Promise<void> {
    this.sendChain = this.sendChain
      .then(async () => {
        if (this.closed || !this.keypair) return;
        await this.refreshSlotTags(false);
        if (this.closed || !this.keypair) return;

        const seq = this.txSeq++;
        const packet: NostrWirePacket = {
          from: this.localPeerId,
          to,
          seq,
          sentAtMs: Date.now(),
          payload,
        };
        const envelope = await encryptEnvelope(
          this.signalingKey,
          packet,
          `nostr:${this.rendezvousToken}`,
          seq
        );
        const ev = await createSignedNostrEvent({
          secretKeyHex: this.keypair.secretKeyHex,
          pubkeyHex: this.keypair.pubkeyHex,
          kind: NOSTR_EPHEMERAL_KIND,
          tags: [['t', this.currentTag]],
          content: JSON.stringify(envelope),
        });
        this.rememberEventId(ev.id);

        const wire = JSON.stringify(['EVENT', ev]);
        for (const st of this.relays.values()) {
          if (st.ws && st.ws.readyState === WebSocket.OPEN) {
            try {
              st.ws.send(wire);
            } catch {
              // ignore transient send failure
            }
          }
        }
      })
      .catch(() => {});

    await this.sendChain;
  }

  async reconnectAll(): Promise<void> {
    if (this.closed) return;
    await this.refreshSlotTags(false);
    for (const st of this.relays.values()) {
      if (st.reconnectTimer !== null) {
        clearTimeout(st.reconnectTimer);
        st.reconnectTimer = null;
      }
      if (st.ws) {
        try {
          st.ws.close();
        } catch {
          // ignore
        }
        st.ws = null;
      }
      st.connected = false;
      st.eose = false;
      st.reconnectAttempt = 0;
    }
    this.emitRelayStatus();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        if (this.getStatus().connected > 0) resolve();
        else reject(new Error('Failed to reconnect to ephemeral relays'));
      }, 6000);

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };

      for (const st of this.relays.values()) {
        this.openRelaySocket(st, undefined, finish);
      }
    });
  }

  close(): void {
    this.closed = true;
    if (this.slotRefreshTimer !== null) {
      clearInterval(this.slotRefreshTimer);
      this.slotRefreshTimer = null;
    }
    for (const st of this.relays.values()) {
      if (st.reconnectTimer !== null) {
        clearTimeout(st.reconnectTimer);
        st.reconnectTimer = null;
      }
      if (st.ws) {
        if (st.ws.readyState === WebSocket.OPEN) {
          try {
            st.ws.send(JSON.stringify(['CLOSE', this.subId]));
          } catch {
            // ignore
          }
        }
        try {
          st.ws.close();
        } catch {
          // ignore
        }
        st.ws = null;
      }
      st.connected = false;
    }
    this.relays.clear();
    this.seenEventIds.clear();
    this.replayGuard.clear();
    this.keypair = null;
  }
}
