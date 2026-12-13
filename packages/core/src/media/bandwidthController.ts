import {
  VIDEO_PRESETS,
  type VideoCodecPreference,
  type VideoPresetId,
  type VideoQualityPreset,
} from './codecNegotiator.js';

export interface ViewerQualityRequest {
  presetId: VideoPresetId | 'auto';
  maxWidth: number;
  maxHeight: number;
  maxFps: number;
  maxBitrateKbps: number;
}

export interface PeerEncodingParams {
  peerId: string;
  maxBitrateBps: number;
  maxFramerate: number;
  scaleResolutionDownBy: number;
  effectiveWidth: number;
  effectiveHeight: number;
  congestionFactor: number;
}

export interface PeerStatsSample {
  peerId: string;
  rttMs: number;
  packetLossPct: number;
  outboundKbps: number;
  inboundKbps: number;
  actualWidth?: number;
  actualHeight?: number;
  actualFps?: number;
  codecName?: string;
  encoderImpl?: string;
  isHardwareEncoder?: boolean;
  iceRoute?: 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
  freezeCountDelta?: number;
}

export interface PeerBandwidthSnapshot extends PeerStatsSample {
  congestionFactor: number;
  targetBitrateKbps: number;
  viewerCapHeight: number;
  viewerCapFps: number;
  timestampMs: number;
}

export interface MeshBandwidthSummary {
  uplinkCapKbps: number;
  totalOutboundKbps: number;
  totalInboundKbps: number;
  budgetUtilizationPct: number;
  activeViewerCount: number;
  peers: PeerBandwidthSnapshot[];
}

export const DEFAULT_SOURCE_SPEC = {
  width: 2560,
  height: 1440,
  fps: 60,
  targetBitrateKbps: 16000,
  minBitrateKbps: 4000,
};

/**
 * Per-peer P2P mesh bandwidth & adaptive bitrate controller.
 *
 * Unlike an SFU, a 5-6 peer P2P mesh sends one outbound stream per viewer.
 * This controller:
 *  1. Reserves audio headroom per peer.
 *  2. Splits remaining video uplink budget fairly across active viewers.
 *  3. Applies each viewer's independent resolution/FPS/bitrate step-down request
 *     ONLY to that viewer's RTCRtpSender, leaving full-quality peers unaffected.
 *  4. Runs per-peer AIMD congestion adaptation on RTT / packet loss spikes.
 */
export class MeshBandwidthController {
  private uplinkCapKbps: number;
  private audioReservePerPeerKbps: number;
  private sourceSpec = { ...DEFAULT_SOURCE_SPEC };
  private readonly viewerRequests = new Map<string, ViewerQualityRequest>();
  private readonly congestionFactors = new Map<string, number>();
  private readonly snapshots = new Map<string, PeerBandwidthSnapshot>();

  constructor(options?: {
    uplinkCapKbps?: number;
    audioReservePerPeerKbps?: number;
  }) {
    this.uplinkCapKbps = options?.uplinkCapKbps ?? 25000;
    this.audioReservePerPeerKbps = options?.audioReservePerPeerKbps ?? 256;
  }

  setUplinkCapKbps(kbps: number): void {
    this.uplinkCapKbps = Math.max(1000, Math.min(200000, Math.round(kbps)));
  }

  getUplinkCapKbps(): number {
    return this.uplinkCapKbps;
  }

  setAudioReservePerPeerKbps(kbps: number): void {
    this.audioReservePerPeerKbps = Math.max(32, Math.min(512, Math.round(kbps)));
  }

  setSourcePreset(presetId: VideoPresetId): void {
    const preset = VIDEO_PRESETS[presetId];
    this.sourceSpec = {
      width: preset.width,
      height: preset.height,
      fps: preset.fps,
      targetBitrateKbps: preset.targetBitrateKbps,
      minBitrateKbps: preset.minBitrateKbps,
    };
  }

  setSourceSpec(spec: {
    width: number;
    height: number;
    fps: number;
    targetBitrateKbps: number;
    minBitrateKbps?: number;
  }): void {
    this.sourceSpec = {
      width: spec.width,
      height: spec.height,
      fps: spec.fps,
      targetBitrateKbps: spec.targetBitrateKbps,
      minBitrateKbps: spec.minBitrateKbps ?? Math.round(spec.targetBitrateKbps * 0.25),
    };
  }

  setViewerQualityRequest(peerId: string, request: ViewerQualityRequest): void {
    this.viewerRequests.set(peerId, request);
  }

  setViewerPreset(peerId: string, presetId: VideoPresetId | 'auto'): void {
    if (presetId === 'auto') {
      this.viewerRequests.delete(peerId);
      return;
    }
    const preset = VIDEO_PRESETS[presetId];
    this.viewerRequests.set(peerId, {
      presetId,
      maxWidth: preset.width,
      maxHeight: preset.height,
      maxFps: preset.fps,
      maxBitrateKbps: preset.targetBitrateKbps,
    });
  }

  getViewerRequest(peerId: string): ViewerQualityRequest | undefined {
    return this.viewerRequests.get(peerId);
  }

  removePeer(peerId: string): void {
    this.viewerRequests.delete(peerId);
    this.congestionFactors.delete(peerId);
    this.snapshots.delete(peerId);
  }

  clear(): void {
    this.viewerRequests.clear();
    this.congestionFactors.clear();
    this.snapshots.clear();
  }

  /**
   * Computes isolated RTCRtpEncodingParameters for a single viewer peer.
   */
  computePeerEncodingParams(peerId: string, activeViewerCount: number): PeerEncodingParams {
    const viewers = Math.max(1, activeViewerCount);
    const totalAudioKbps = viewers * this.audioReservePerPeerKbps;
    const availableVideoKbps = Math.max(600, this.uplinkCapKbps - totalAudioKbps);
    const fairShareKbps = Math.floor(availableVideoKbps / viewers);

    const request = this.viewerRequests.get(peerId);
    const congestionFactor = this.congestionFactors.get(peerId) ?? 1.0;

    const requestedMaxKbps = request
      ? Math.min(this.sourceSpec.targetBitrateKbps, request.maxBitrateKbps)
      : this.sourceSpec.targetBitrateKbps;

    const budgetKbps = Math.min(requestedMaxKbps, fairShareKbps);
    const adaptedKbps = Math.max(
      350,
      Math.round(budgetKbps * congestionFactor)
    );

    const reqHeight = request
      ? Math.min(this.sourceSpec.height, request.maxHeight)
      : this.sourceSpec.height;
    const reqFps = request
      ? Math.min(this.sourceSpec.fps, request.maxFps)
      : this.sourceSpec.fps;

    // Additional congestion resolution step-down when AIMD drops below 0.55
    let effectiveHeight = reqHeight;
    let effectiveFps = reqFps;
    if (!request && congestionFactor < 0.55 && effectiveHeight > 720) {
      effectiveHeight = 720;
      effectiveFps = Math.min(effectiveFps, 30);
    }

    const scaleResolutionDownBy = Math.max(
      1,
      Number((this.sourceSpec.height / effectiveHeight).toFixed(3))
    );
    const effectiveWidth = Math.max(
      2,
      Math.round(this.sourceSpec.width / scaleResolutionDownBy)
    );

    return {
      peerId,
      maxBitrateBps: adaptedKbps * 1000,
      maxFramerate: effectiveFps,
      scaleResolutionDownBy,
      effectiveWidth,
      effectiveHeight,
      congestionFactor,
    };
  }

  /**
   * Updates per-peer AIMD congestion factor and returns the updated snapshot.
   */
  ingestPeerStats(sample: PeerStatsSample, activeViewerCount: number): PeerBandwidthSnapshot {
    const prevFactor = this.congestionFactors.get(sample.peerId) ?? 1.0;
    const congested =
      sample.packetLossPct > 3.0 ||
      sample.rttMs > 180 ||
      (sample.freezeCountDelta ?? 0) > 0;

    let nextFactor = prevFactor;
    if (congested) {
      nextFactor = Math.max(0.25, Number((prevFactor * 0.75).toFixed(3)));
    } else if (sample.packetLossPct < 0.8 && sample.rttMs < 110) {
      nextFactor = Math.min(1.0, Number((prevFactor + 0.08).toFixed(3)));
    }
    this.congestionFactors.set(sample.peerId, nextFactor);

    const params = this.computePeerEncodingParams(sample.peerId, activeViewerCount);
    const snapshot: PeerBandwidthSnapshot = {
      ...sample,
      congestionFactor: nextFactor,
      targetBitrateKbps: Math.round(params.maxBitrateBps / 1000),
      viewerCapHeight: params.effectiveHeight,
      viewerCapFps: params.maxFramerate,
      timestampMs: Date.now(),
    };
    this.snapshots.set(sample.peerId, snapshot);
    return snapshot;
  }

  getSummary(): MeshBandwidthSummary {
    const peers = Array.from(this.snapshots.values());
    let totalOutboundKbps = 0;
    let totalInboundKbps = 0;
    for (const p of peers) {
      totalOutboundKbps += p.outboundKbps;
      totalInboundKbps += p.inboundKbps;
    }
    const budgetUtilizationPct =
      this.uplinkCapKbps > 0
        ? Math.min(999, Math.round((totalOutboundKbps / this.uplinkCapKbps) * 100))
        : 0;

    return {
      uplinkCapKbps: this.uplinkCapKbps,
      totalOutboundKbps: Math.round(totalOutboundKbps),
      totalInboundKbps: Math.round(totalInboundKbps),
      budgetUtilizationPct,
      activeViewerCount: peers.length,
      peers,
    };
  }
}

/**
 * Computes a resolution- and codec-aware bitrate ceiling (in bps) so an
 * oversized preset (e.g. 1440p60-high on a 1080p window) or a higher-efficiency
 * codec (AV1) doesn't needlessly saturate the uplink cap.
 */
export function computeSmartStreamBitrateBps(
  baseTargetBps: number,
  preset: VideoQualityPreset,
  actualWidth: number | undefined,
  actualHeight: number | undefined,
  codec: VideoCodecPreference
): number {
  let effectiveBps = baseTargetBps;
  let resolutionScale = 1;

  if (actualWidth && actualHeight && actualWidth > 0 && actualHeight > 0) {
    const presetPixels = Math.max(1, preset.width * preset.height);
    const actualPixels = actualWidth * actualHeight;
    if (actualPixels < presetPixels * 0.85) {
      resolutionScale = Math.max(0.45, Math.pow(actualPixels / presetPixels, 0.85));
      const resCapBps = Math.round(preset.targetBitrateKbps * 1000 * resolutionScale);
      effectiveBps = Math.min(effectiveBps, resCapBps);
    }
  }

  if (codec === 'av1') {
    const av1Efficiency = preset.targetBitrateKbps <= 5000 ? 0.85 : 0.75;
    const rawAv1CapBps = Math.round(
      preset.targetBitrateKbps * 1000 * resolutionScale * av1Efficiency
    );
    const minPresetBps = preset.minBitrateKbps * 1000;
    const av1CapBps = Math.max(minPresetBps, rawAv1CapBps);
    effectiveBps = Math.min(effectiveBps, av1CapBps);
  }

  return Math.max(350_000, Math.round(effectiveBps));
}
