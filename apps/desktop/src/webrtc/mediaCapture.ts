import { VIDEO_PRESETS, type VideoPresetId } from '@nullmesh/core';
import { NativeLoopbackAudioTrack } from './nativeLoopbackAudio.js';

export interface CaptureOptions {
  presetId: VideoPresetId;
  captureSystemAudio: boolean;
  sourceId?: string | null;
  sourceKind?: 'screen' | 'window';
  sourceName?: string | null;
  appAudioName?: string | null;
  appAudioPid?: number | null;
}

export interface ScreenShareCaptureResult {
  stream: MediaStream;
  audioFallbackReason: string | null;
  audioBackend: string | null;
}

/**
 * Cross-platform unrestricted screen/window/camera capture manager.
 *
 * - Electron (Windows & Arch/CachyOS): Captures video cleanly via DXGI/WGC or
 *   PipeWire/X11 (`getDisplayMedia` with `audio: false`) and attaches native OS
 *   loopback system audio (3-tier Windows WASAPI Process Loopback / PipeWire)
 *   so surround headsets, Spatial Sound, and exclusive devices work natively.
 * - Browser fallback: Uses standard `getDisplayMedia` audio+video with automatic
 *   video-only retry if loopback audio fails.
 */
export class MediaCaptureManager {
  private screenStream: MediaStream | null = null;
  private cameraStream: MediaStream | null = null;
  private readonly nativeLoopback = new NativeLoopbackAudioTrack();

  getScreenStream(): MediaStream | null {
    return this.screenStream;
  }

  getCameraStream(): MediaStream | null {
    return this.cameraStream;
  }

  getLoopbackStats(): {
    backend: string | null;
    chunksReceived: number;
    underruns: number;
    overflowDrops: number;
    queuedFrames: number;
  } | null {
    return this.nativeLoopback.getStats();
  }

  async startScreenShare(options: CaptureOptions): Promise<ScreenShareCaptureResult> {
    await this.stopScreenShare();
    const preset = VIDEO_PRESETS[options.presetId];
    const videoConstraints: MediaTrackConstraints = {
      width: { ideal: preset.width, max: preset.width },
      height: { ideal: preset.height, max: preset.height },
      frameRate: { ideal: preset.fps, max: preset.fps },
    };

    if (window.nullmeshAPI?.isElectron && options.sourceId !== undefined) {
      await window.nullmeshAPI.selectDisplaySource(options.sourceId);
    }

    let stream: MediaStream;
    let audioFallbackReason: string | null = null;
    let audioBackend: string | null = null;

    if (window.nullmeshAPI?.isElectron) {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: false,
      });

      if (options.captureSystemAudio) {
        const loopback = await this.nativeLoopback.start({
          sourceId: options.sourceId,
          sourceKind: options.sourceKind,
          sourceName: options.sourceName,
          appAudioName: options.appAudioName,
          appAudioPid: options.appAudioPid,
        });
        if (loopback.track) {
          stream.addTrack(loopback.track);
          audioBackend = loopback.backend;
        } else {
          audioFallbackReason = loopback.error ?? 'Native system audio loopback unavailable';
        }
      }
    } else {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: videoConstraints,
          audio: options.captureSystemAudio,
        });
        if (stream.getAudioTracks().length > 0) {
          audioBackend = 'browser-display-audio';
        }
      } catch (err) {
        const errName = err instanceof DOMException ? err.name : '';
        const userCancelled = errName === 'NotAllowedError' || errName === 'AbortError';
        if (!options.captureSystemAudio || userCancelled) {
          throw err;
        }
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: videoConstraints,
          audio: false,
        });
        audioFallbackReason =
          err instanceof Error ? err.message : 'System audio loopback unavailable';
      }
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      try {
        videoTrack.contentHint = preset.fps >= 60 ? 'motion' : 'detail';
      } catch {
        // Ignore if unsupported
      }
    }

    this.screenStream = stream;
    return { stream, audioFallbackReason, audioBackend };
  }

  async applyScreenPreset(presetId: VideoPresetId): Promise<void> {
    const videoTrack = this.screenStream?.getVideoTracks()[0];
    if (!videoTrack || videoTrack.readyState !== 'live') return;
    const preset = VIDEO_PRESETS[presetId];
    try {
      await videoTrack.applyConstraints({
        width: { ideal: preset.width, max: preset.width },
        height: { ideal: preset.height, max: preset.height },
        frameRate: { ideal: preset.fps, max: preset.fps },
      });
    } catch {
      // Ignore constraint rejection on platform capture tracks; sender bitrate still updates
    }
    try {
      videoTrack.contentHint = preset.fps >= 60 ? 'motion' : 'detail';
    } catch {
      // Ignore if unsupported
    }
  }

  async stopScreenShare(): Promise<void> {
    await this.nativeLoopback.stop();
    if (!this.screenStream) return;
    for (const track of this.screenStream.getTracks()) {
      track.stop();
    }
    this.screenStream = null;
  }

  async startCamera(deviceId?: string): Promise<MediaStream> {
    this.stopCamera();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    });
    this.cameraStream = stream;
    return stream;
  }

  stopCamera(): void {
    if (!this.cameraStream) return;
    for (const track of this.cameraStream.getTracks()) {
      track.stop();
    }
    this.cameraStream = null;
  }

  async listDevices(): Promise<{
    audioInputs: MediaDeviceInfo[];
    audioOutputs: MediaDeviceInfo[];
    videoInputs: MediaDeviceInfo[];
  }> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return {
      audioInputs: devices.filter((d) => d.kind === 'audioinput'),
      audioOutputs: devices.filter((d) => d.kind === 'audiooutput'),
      videoInputs: devices.filter((d) => d.kind === 'videoinput'),
    };
  }

  destroy(): void {
    void this.stopScreenShare();
    this.stopCamera();
  }
}
