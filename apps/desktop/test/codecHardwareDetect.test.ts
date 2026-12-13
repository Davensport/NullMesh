import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectDefaultVideoCodec,
  detectHardwareAv1Support,
  resetHardwareCodecDetectCacheForTests,
} from '../src/webrtc/codecHardwareDetect.js';

describe('codecHardwareDetect', () => {
  beforeEach(() => {
    resetHardwareCodecDetectCacheForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetHardwareCodecDetectCacheForTests();
  });

  it('returns true and av1 when RTCRtpSender supports video/AV1 and MediaCapabilities reports powerEfficient', async () => {
    const encodingInfo = vi.fn().mockResolvedValue({
      supported: true,
      smooth: true,
      powerEfficient: true,
    });
    vi.stubGlobal('RTCRtpSender', {
      getCapabilities: vi.fn().mockReturnValue({
        codecs: [{ mimeType: 'video/H264' }, { mimeType: 'video/AV1' }],
      }),
    });
    vi.stubGlobal('navigator', {
      mediaCapabilities: { encodingInfo },
    });

    await expect(detectHardwareAv1Support()).resolves.toBe(true);
    await expect(detectDefaultVideoCodec()).resolves.toBe('av1');
    expect(encodingInfo).toHaveBeenCalledTimes(1);
    expect(encodingInfo).toHaveBeenCalledWith({
      type: 'webrtc',
      video: {
        contentType: 'video/AV1',
        width: 1920,
        height: 1080,
        bitrate: 5_000_000,
        framerate: 30,
      },
    });
  });

  it('returns false and falls back to h264 when MediaCapabilities reports powerEfficient: false', async () => {
    vi.stubGlobal('RTCRtpSender', {
      getCapabilities: vi.fn().mockReturnValue({
        codecs: [{ mimeType: 'video/AV1' }, { mimeType: 'video/H264' }],
      }),
    });
    vi.stubGlobal('navigator', {
      mediaCapabilities: {
        encodingInfo: vi.fn().mockResolvedValue({
          supported: true,
          smooth: true,
          powerEfficient: false,
        }),
      },
    });

    await expect(detectHardwareAv1Support()).resolves.toBe(false);
    await expect(detectDefaultVideoCodec()).resolves.toBe('h264');
  });

  it('returns false and falls back to h264 when RTCRtpSender.getCapabilities omits video/AV1', async () => {
    const encodingInfo = vi.fn().mockResolvedValue({
      supported: true,
      smooth: true,
      powerEfficient: true,
    });
    vi.stubGlobal('RTCRtpSender', {
      getCapabilities: vi.fn().mockReturnValue({
        codecs: [{ mimeType: 'video/H264' }, { mimeType: 'video/VP9' }],
      }),
    });
    vi.stubGlobal('navigator', {
      mediaCapabilities: { encodingInfo },
    });

    await expect(detectHardwareAv1Support()).resolves.toBe(false);
    await expect(detectDefaultVideoCodec()).resolves.toBe('h264');
    expect(encodingInfo).not.toHaveBeenCalled();
  });

  it('returns false and falls back to h264 when mediaCapabilities is missing or rejects', async () => {
    vi.stubGlobal('RTCRtpSender', undefined);
    vi.stubGlobal('navigator', {});

    await expect(detectHardwareAv1Support()).resolves.toBe(false);
    await expect(detectDefaultVideoCodec()).resolves.toBe('h264');

    resetHardwareCodecDetectCacheForTests();
    vi.stubGlobal('navigator', {
      mediaCapabilities: {
        encodingInfo: vi.fn().mockRejectedValue(new Error('probe failed')),
      },
    });

    await expect(detectHardwareAv1Support()).resolves.toBe(false);
    await expect(detectDefaultVideoCodec()).resolves.toBe('h264');
  });

  it('caches probe result across calls until resetHardwareCodecDetectCacheForTests is called', async () => {
    const encodingInfo = vi
      .fn()
      .mockResolvedValueOnce({ supported: true, smooth: true, powerEfficient: true })
      .mockResolvedValueOnce({ supported: false, smooth: false, powerEfficient: false });

    vi.stubGlobal('RTCRtpSender', {
      getCapabilities: vi.fn().mockReturnValue({
        codecs: [{ mimeType: 'video/AV1' }],
      }),
    });
    vi.stubGlobal('navigator', {
      mediaCapabilities: { encodingInfo },
    });

    await expect(detectHardwareAv1Support()).resolves.toBe(true);
    await expect(detectHardwareAv1Support()).resolves.toBe(true);
    await expect(detectDefaultVideoCodec()).resolves.toBe('av1');
    expect(encodingInfo).toHaveBeenCalledTimes(1);

    resetHardwareCodecDetectCacheForTests();
    await expect(detectHardwareAv1Support()).resolves.toBe(false);
    await expect(detectDefaultVideoCodec()).resolves.toBe('h264');
    expect(encodingInfo).toHaveBeenCalledTimes(2);
  });
});
