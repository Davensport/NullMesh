import {
  DEFAULT_SCREEN_SLOTS,
  MAX_SCREEN_SLOTS,
  MIN_SCREEN_SLOTS,
} from '../room/meshState.js';

export interface ScreenShareSlotClaim {
  peerId: string;
  streamId?: string;
  mediaStreamId?: string;
  lamportClock: number;
  claimedAtMs: number;
  label: string;
}

export function getSlotKey(
  claim: Pick<ScreenShareSlotClaim, 'peerId' | 'streamId'>
): string {
  return claim.streamId || claim.peerId;
}

export type SlotClaimResult =
  | { granted: true; claim: ScreenShareSlotClaim; activeSlots: ScreenShareSlotClaim[] }
  | { granted: false; reason: 'SLOTS_FULL'; activeSlots: ScreenShareSlotClaim[] };

/**
 * Decentralized concurrent screen-share slot guard sized for a 5-6 peer mesh.
 * Supports multiple concurrent streams per peer when `streamId` is supplied,
 * while remaining backwards-compatible with single-stream `peerId` claims.
 *
 * Uses deterministic Lamport clock + (peerId, streamId) ordering so concurrent
 * claims across peers converge identically without any central coordinator.
 */
export class ScreenShareSlotGuard {
  private maxSlots: number;
  private lamportClock = 0;
  private readonly active = new Map<string, ScreenShareSlotClaim>();

  constructor(maxSlots = DEFAULT_SCREEN_SLOTS) {
    this.maxSlots = clampSlots(maxSlots);
  }

  get limit(): number {
    return this.maxSlots;
  }

  get currentClock(): number {
    return this.lamportClock;
  }

  setMaxSlots(maxSlots: number): ScreenShareSlotClaim[] {
    this.maxSlots = clampSlots(maxSlots);
    const evicted: ScreenShareSlotClaim[] = [];
    const sorted = this.getActiveSlots();
    while (sorted.length > this.maxSlots) {
      const victim = sorted.pop();
      if (victim) {
        this.active.delete(getSlotKey(victim));
        evicted.push(victim);
      }
    }
    return evicted;
  }

  isHoldingSlot(peerId: string, streamId?: string): boolean {
    if (streamId) {
      return this.active.has(streamId);
    }
    for (const c of this.active.values()) {
      if (c.peerId === peerId) return true;
    }
    return false;
  }

  getSlotsForPeer(peerId: string): ScreenShareSlotClaim[] {
    return this.getActiveSlots().filter((c) => c.peerId === peerId);
  }

  remainingSlots(): number {
    return Math.max(0, this.maxSlots - this.active.size);
  }

  getActiveSlots(): ScreenShareSlotClaim[] {
    return Array.from(this.active.values()).sort(compareClaims);
  }

  claimSlot(
    peerId: string,
    label = 'Screen Share',
    streamId?: string,
    mediaStreamId?: string
  ): SlotClaimResult {
    const key = streamId || peerId;
    const existing = this.active.get(key);
    if (existing) {
      const updated: ScreenShareSlotClaim = {
        ...existing,
        label,
        ...(mediaStreamId !== undefined ? { mediaStreamId } : {}),
      };
      this.active.set(key, updated);
      return { granted: true, claim: updated, activeSlots: this.getActiveSlots() };
    }

    if (this.active.size >= this.maxSlots) {
      return {
        granted: false,
        reason: 'SLOTS_FULL',
        activeSlots: this.getActiveSlots(),
      };
    }

    this.lamportClock += 1;
    const claim: ScreenShareSlotClaim = {
      peerId,
      ...(streamId ? { streamId } : {}),
      ...(mediaStreamId ? { mediaStreamId } : {}),
      lamportClock: this.lamportClock,
      claimedAtMs: Date.now(),
      label,
    };
    this.active.set(key, claim);
    return { granted: true, claim, activeSlots: this.getActiveSlots() };
  }

  /**
   * Applies a remote slot claim deterministically. If two peers claim the last
   * slot simultaneously, the lower `(lamportClock, peerId, streamId)` wins and
   * both nodes converge to the exact same active set.
   */
  applyRemoteClaim(claim: ScreenShareSlotClaim): {
    accepted: boolean;
    evictedPeerId: string | null;
    evictedStreamId: string | null;
    activeSlots: ScreenShareSlotClaim[];
  } {
    this.lamportClock = Math.max(this.lamportClock, claim.lamportClock) + 1;
    const key = getSlotKey(claim);

    if (this.active.has(key)) {
      this.active.set(key, claim);
      return {
        accepted: true,
        evictedPeerId: null,
        evictedStreamId: null,
        activeSlots: this.getActiveSlots(),
      };
    }

    if (this.active.size < this.maxSlots) {
      this.active.set(key, claim);
      return {
        accepted: true,
        evictedPeerId: null,
        evictedStreamId: null,
        activeSlots: this.getActiveSlots(),
      };
    }

    // Slot table full: compare against lowest-priority (highest sort rank) incumbent
    const sorted = this.getActiveSlots();
    const lowestPriority = sorted[sorted.length - 1];
    if (lowestPriority && compareClaims(claim, lowestPriority) < 0) {
      this.active.delete(getSlotKey(lowestPriority));
      this.active.set(key, claim);
      return {
        accepted: true,
        evictedPeerId: lowestPriority.peerId,
        evictedStreamId: lowestPriority.streamId ?? null,
        activeSlots: this.getActiveSlots(),
      };
    }

    return {
      accepted: false,
      evictedPeerId: null,
      evictedStreamId: null,
      activeSlots: sorted,
    };
  }

  releaseSlot(peerId: string, streamId?: string): boolean {
    if (streamId) {
      return this.active.delete(streamId);
    }
    let removed = false;
    for (const [k, c] of Array.from(this.active.entries())) {
      if (c.peerId === peerId) {
        this.active.delete(k);
        removed = true;
      }
    }
    return removed;
  }

  clear(): void {
    this.active.clear();
    this.lamportClock = 0;
  }
}

function clampSlots(value: number): number {
  return Math.max(MIN_SCREEN_SLOTS, Math.min(MAX_SCREEN_SLOTS, Math.floor(value)));
}

function compareClaims(a: ScreenShareSlotClaim, b: ScreenShareSlotClaim): number {
  if (a.lamportClock !== b.lamportClock) {
    return a.lamportClock - b.lamportClock;
  }
  const peerCmp = a.peerId.localeCompare(b.peerId);
  if (peerCmp !== 0) return peerCmp;
  return (a.streamId ?? '').localeCompare(b.streamId ?? '');
}
