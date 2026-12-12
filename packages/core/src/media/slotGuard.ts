import {
  DEFAULT_SCREEN_SLOTS,
  MAX_SCREEN_SLOTS,
  MIN_SCREEN_SLOTS,
} from '../room/meshState.js';

export interface ScreenShareSlotClaim {
  peerId: string;
  lamportClock: number;
  claimedAtMs: number;
  label: string;
}

export type SlotClaimResult =
  | { granted: true; claim: ScreenShareSlotClaim; activeSlots: ScreenShareSlotClaim[] }
  | { granted: false; reason: 'SLOTS_FULL'; activeSlots: ScreenShareSlotClaim[] };

/**
 * Decentralized 1-2 concurrent screen-share slot guard sized for a 5-6 peer mesh
 * so home upload bandwidth is never saturated by 5 simultaneous 1440p60 streams.
 *
 * Uses deterministic Lamport clock + lexicographical peerId ordering so concurrent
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
        this.active.delete(victim.peerId);
        evicted.push(victim);
      }
    }
    return evicted;
  }

  isHoldingSlot(peerId: string): boolean {
    return this.active.has(peerId);
  }

  remainingSlots(): number {
    return Math.max(0, this.maxSlots - this.active.size);
  }

  getActiveSlots(): ScreenShareSlotClaim[] {
    return Array.from(this.active.values()).sort(compareClaims);
  }

  claimSlot(peerId: string, label = 'Screen Share'): SlotClaimResult {
    const existing = this.active.get(peerId);
    if (existing) {
      return { granted: true, claim: existing, activeSlots: this.getActiveSlots() };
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
      lamportClock: this.lamportClock,
      claimedAtMs: Date.now(),
      label,
    };
    this.active.set(peerId, claim);
    return { granted: true, claim, activeSlots: this.getActiveSlots() };
  }

  /**
   * Applies a remote slot claim deterministically. If two peers claim the last
   * slot simultaneously, the lower `(lamportClock, peerId)` wins and both nodes
   * converge to the exact same active set.
   */
  applyRemoteClaim(claim: ScreenShareSlotClaim): {
    accepted: boolean;
    evictedPeerId: string | null;
    activeSlots: ScreenShareSlotClaim[];
  } {
    this.lamportClock = Math.max(this.lamportClock, claim.lamportClock) + 1;

    if (this.active.has(claim.peerId)) {
      this.active.set(claim.peerId, claim);
      return { accepted: true, evictedPeerId: null, activeSlots: this.getActiveSlots() };
    }

    if (this.active.size < this.maxSlots) {
      this.active.set(claim.peerId, claim);
      return { accepted: true, evictedPeerId: null, activeSlots: this.getActiveSlots() };
    }

    // Slot table full: compare against lowest-priority (highest sort rank) incumbent
    const sorted = this.getActiveSlots();
    const lowestPriority = sorted[sorted.length - 1];
    if (lowestPriority && compareClaims(claim, lowestPriority) < 0) {
      this.active.delete(lowestPriority.peerId);
      this.active.set(claim.peerId, claim);
      return {
        accepted: true,
        evictedPeerId: lowestPriority.peerId,
        activeSlots: this.getActiveSlots(),
      };
    }

    return { accepted: false, evictedPeerId: null, activeSlots: sorted };
  }

  releaseSlot(peerId: string): boolean {
    return this.active.delete(peerId);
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
  return a.peerId.localeCompare(b.peerId);
}
