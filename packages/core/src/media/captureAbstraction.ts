import type { VideoCodecPreference } from './codecNegotiator.js';

export type CaptureBackend =
  | 'dxgi-wgc'
  | 'wayland-pipewire'
  | 'x11-xshm'
  | 'browser-display';

export type AudioBackend = 'wasapi' | 'pipewire' | 'pulseaudio' | 'web-audio';

export type EncoderImplementation =
  | 'nvenc'
  | 'amf'
  | 'vaapi'
  | 'qsv'
  | 'svt-av1'
  | 'libaom'
  | 'openh264'
  | 'libvpx';

export interface EncoderCandidate {
  codec: VideoCodecPreference;
  implementation: EncoderImplementation;
  hardware: boolean;
  maxResolution: string;
}

export interface PlatformCaptureInfo {
  os: 'windows' | 'linux' | 'other';
  displayServer: CaptureBackend;
  audioBackend: AudioBackend;
  portalAvailable: boolean;
  isRamTempBacked: boolean;
  encoders: EncoderCandidate[];
  /**
   * Explicit non-DRM compliance flags: NullMesh never enforces HDCP, Widevine,
   * PlayReady, or blackout capture-blocking.
   */
  drmRestricted: false;
  hdcpEnforced: false;
  captureBlockingEnabled: false;
}

const IMPL_PRIORITY: Record<EncoderImplementation, number> = {
  nvenc: 0,
  amf: 1,
  vaapi: 2,
  qsv: 3,
  'svt-av1': 4,
  libaom: 5,
  openh264: 6,
  libvpx: 7,
};

const CODEC_ORDER: Record<VideoCodecPreference, VideoCodecPreference[]> = {
  av1: ['av1', 'hevc', 'h264', 'vp9'],
  hevc: ['hevc', 'av1', 'h264', 'vp9'],
  h264: ['h264', 'av1', 'hevc', 'vp9'],
  vp9: ['vp9', 'av1', 'hevc', 'h264'],
};

/**
 * Ranks detected encoders deterministically:
 *  - Preferred codec (default AV1) hardware encoders first (NVENC / AMF / VAAPI / QSV)
 *  - Preferred codec software encoders next (`svt-av1` before `libaom`)
 *  - Fallback codecs (HEVC / H.264 / VP9) hardware before software
 */
export function selectBestEncoderChain(
  detected: readonly EncoderCandidate[],
  preferredCodec: VideoCodecPreference = 'av1'
): EncoderCandidate[] {
  const order = CODEC_ORDER[preferredCodec];

  return [...detected].sort((a, b) => {
    const aCodecRank = order.indexOf(a.codec);
    const bCodecRank = order.indexOf(b.codec);
    if (aCodecRank !== bCodecRank) {
      return (aCodecRank === -1 ? 99 : aCodecRank) - (bCodecRank === -1 ? 99 : bCodecRank);
    }
    if (a.hardware !== b.hardware) {
      return a.hardware ? -1 : 1;
    }
    return IMPL_PRIORITY[a.implementation] - IMPL_PRIORITY[b.implementation];
  });
}

export function describeEncoder(candidate: EncoderCandidate): string {
  const tier = candidate.hardware ? 'HW' : 'SW';
  return `${candidate.codec.toUpperCase()} (${candidate.implementation.toUpperCase()} ${tier})`;
}
