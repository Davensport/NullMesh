import type { VideoCodecPreference } from '@nullmesh/core';

let cachedAv1HwPromise: Promise<boolean> | null = null;

/** Clear cached hardware codec probe results (unit tests only). */
export function resetHardwareCodecDetectCacheForTests(): void {
  cachedAv1HwPromise = null;
}

/**
 * Probe whether WebRTC hardware-accelerated AV1 encoding is supported on this
 * machine. Uses `RTCRtpSender.getCapabilities('video')` together with
 * `navigator.mediaCapabilities.encodingInfo({ type: 'webrtc', ... })` requiring
 * both `supported` and `powerEfficient` so software-only `libaom` encoders
 * fall back to GPU H.264.
 */
export function detectHardwareAv1Support(): Promise<boolean> {
  if (cachedAv1HwPromise) {
    return cachedAv1HwPromise;
  }

  cachedAv1HwPromise = (async () => {
    try {
      if (
        typeof RTCRtpSender !== 'undefined' &&
        typeof RTCRtpSender.getCapabilities === 'function'
      ) {
        const caps = RTCRtpSender.getCapabilities('video');
        if (caps?.codecs) {
          const hasAv1 = caps.codecs.some(
            (codec) => codec.mimeType.toLowerCase() === 'video/av1'
          );
          if (!hasAv1) {
            return false;
          }
        }
      }

      if (
        typeof navigator === 'undefined' ||
        typeof navigator.mediaCapabilities?.encodingInfo !== 'function'
      ) {
        return false;
      }

      const info = await navigator.mediaCapabilities.encodingInfo({
        type: 'webrtc',
        video: {
          contentType: 'video/AV1',
          width: 1920,
          height: 1080,
          bitrate: 5_000_000,
          framerate: 30,
        },
      });

      return Boolean(info?.supported && info?.powerEfficient);
    } catch {
      return false;
    }
  })();

  return cachedAv1HwPromise;
}

/**
 * Resolve the default video codec for this device: `'av1'` when GPU hardware
 * AV1 encoding is available, otherwise `'h264'`.
 */
export async function detectDefaultVideoCodec(): Promise<VideoCodecPreference> {
  return (await detectHardwareAv1Support()) ? 'av1' : 'h264';
}
