export const MAX_ROOM_PEERS = 6;
export const MIN_SCREEN_SLOTS = 1;
export const MAX_SCREEN_SLOTS = MAX_ROOM_PEERS;
export const DEFAULT_SCREEN_SLOTS = 2;

export type IceRouteType = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
export type ConnectionLifecycleState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export interface PeerState {
  peerId: string;
  displayName: string;
  x25519PublicKey: string;
  connectionState: ConnectionLifecycleState;
  iceRoute: IceRouteType;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  cameraActive: boolean;
  screenSharing: boolean;
  localVolumePct: number; // 0..200
  joinedAtMs: number;
}

export type AddPeerResult =
  | { ok: true; peer: PeerState; totalPeers: number; mediaEpoch: number }
  | { ok: false; reason: 'ROOM_FULL' | 'DUPLICATE_PEER'; totalPeers: number };

/**
 * Deterministic glare resolution: the lexicographically smaller peerId is the
 * "polite" peer that rolls back on WebRTC offer collisions.
 */
export function isPolitePeer(localPeerId: string, remotePeerId: string): boolean {
  return localPeerId < remotePeerId;
}

/**
 * Strictly RAM-only room roster & state machine for 5-6 concurrent peers.
 */
export class RoomController {
  readonly localPeerId: string;
  readonly maxPeers: number;
  private readonly peers = new Map<string, PeerState>();
  private mediaEpoch = 1;

  constructor(localPeerId: string, maxPeers = MAX_ROOM_PEERS) {
    if (maxPeers < 2 || maxPeers > MAX_ROOM_PEERS) {
      throw new RangeError(`maxPeers must be between 2 and ${MAX_ROOM_PEERS}`);
    }
    this.localPeerId = localPeerId;
    this.maxPeers = maxPeers;
  }

  get currentEpoch(): number {
    return this.mediaEpoch;
  }

  /**
   * Advances the room's media epoch monotonically to stay in sync with remote peers.
   */
  syncEpoch(epoch: number): number {
    if (Number.isInteger(epoch) && epoch >= 1 && epoch <= 255 && epoch > this.mediaEpoch) {
      this.mediaEpoch = epoch;
    }
    return this.mediaEpoch;
  }

  /**
   * Total peers currently in the room including the local participant.
   */
  get totalPeerCount(): number {
    return 1 + this.peers.size;
  }

  get remotePeerCount(): number {
    return this.peers.size;
  }

  isRoomFull(): boolean {
    return this.totalPeerCount >= this.maxPeers;
  }

  getPeer(peerId: string): PeerState | undefined {
    return this.peers.get(peerId);
  }

  listPeers(): PeerState[] {
    return Array.from(this.peers.values());
  }

  tryAddPeer(input: {
    peerId: string;
    displayName: string;
    x25519PublicKey: string;
    joinedAtMs?: number;
  }): AddPeerResult {
    if (input.peerId === this.localPeerId || this.peers.has(input.peerId)) {
      return { ok: false, reason: 'DUPLICATE_PEER', totalPeers: this.totalPeerCount };
    }
    if (this.isRoomFull()) {
      return { ok: false, reason: 'ROOM_FULL', totalPeers: this.totalPeerCount };
    }

    const peer: PeerState = {
      peerId: input.peerId,
      displayName: input.displayName,
      x25519PublicKey: input.x25519PublicKey,
      connectionState: 'connecting',
      iceRoute: 'unknown',
      muted: false,
      deafened: false,
      speaking: false,
      cameraActive: false,
      screenSharing: false,
      localVolumePct: 100,
      joinedAtMs: input.joinedAtMs ?? Date.now(),
    };
    this.peers.set(input.peerId, peer);
    this.mediaEpoch = ((this.mediaEpoch + 1) % 255) || 1;

    return {
      ok: true,
      peer,
      totalPeers: this.totalPeerCount,
      mediaEpoch: this.mediaEpoch,
    };
  }

  updatePeer(peerId: string, patch: Partial<Omit<PeerState, 'peerId' | 'joinedAtMs'>>): PeerState | null {
    const existing = this.peers.get(peerId);
    if (!existing) return null;
    if (patch.localVolumePct !== undefined) {
      patch.localVolumePct = Math.max(0, Math.min(200, Math.round(patch.localVolumePct)));
    }
    const updated: PeerState = { ...existing, ...patch };
    this.peers.set(peerId, updated);
    return updated;
  }

  removePeer(peerId: string): { removed: boolean; mediaEpoch: number } {
    const removed = this.peers.delete(peerId);
    if (removed) {
      this.mediaEpoch = ((this.mediaEpoch + 1) % 255) || 1;
    }
    return { removed, mediaEpoch: this.mediaEpoch };
  }

  wipe(): number {
    const count = this.peers.size;
    this.peers.clear();
    return count;
  }
}
