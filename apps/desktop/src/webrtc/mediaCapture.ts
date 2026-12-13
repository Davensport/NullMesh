import { VIDEO_PRESETS, type VideoPresetId } from '@nullmesh/core';
import { NativeLoopbackAudioTrack } from './nativeLoopbackAudio.js';

export interface CaptureOptions {
  streamId?: string;
  label?: string;
  presetId: VideoPresetId;
  captureSystemAudio: boolean;
  sourceId?: string | null;
  sourceKind?: 'screen' | 'window';
  sourceName?: string | null;
  appAudioName?: string | null;
  appAudioPid?: number | null;
}

export interface LocalScreenStreamEntry {
  streamId: string;
  label: string;
  presetId: VideoPresetId;
  stream: MediaStream;
  loopback: NativeLoopbackAudioTrack;
  options: CaptureOptions;
  startedAtMs: number;
}

export interface ScreenShareCaptureResult {
  streamId: string;
  stream: MediaStream;
  audioFallbackReason: string | null;
  audioBackend: string | null;
}

/**
 * Cross-platform unrestricted screen/window/camera capture manager.
 *
 * - Supports multiple concurrent screen/application streams from the local peer,
 *   each paired with its own isolated OS loopback audio helper (`streamKey`).
 * - Electron (Windows & Arch/CachyOS): Captures video cleanly via DXGI/WGC or
 *   PipeWire/X11 (`getDisplayMedia` with `audio: false`) and attaches native OS
 *   loopback system audio (3-tier Windows WASAPI Process Loopback / PipeWire).
 * - Browser fallback: Uses standard `getDisplayMedia` audio+video with automatic
 *   video-only retry if loopback audio fails.
 */
export class MediaCaptureManager {
  private readonly screenStreams = new Map<string, LocalScreenStreamEntry>();
  private cameraStream: MediaStream | null = null;

  getScreenStreams(): LocalScreenStreamEntry[] {
    return Array.from(this.screenStreams.values());
  }

  getScreenStreamEntry(streamId: string): LocalScreenStreamEntry | undefined {
    return this.screenStreams.get(streamId);
  }

  getScreenStream(streamId?: string): MediaStream | null {
    if (streamId) {
      return this.screenStreams.get(streamId)?.stream ?? null;
    }
    const first = this.screenStreams.values().next().value;
    return first ? first.stream : null;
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
    for (const entry of this.screenStreams.values()) {
      const stats = entry.loopback.getStats();
      if (stats) return stats;
    }
    return null;
  }

  async startScreenShare(options: CaptureOptions): Promise<ScreenShareCaptureResult> {
    const streamId =
      options.streamId ??
      `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    await this.stopScreenShare(streamId);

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
    const loopback = new NativeLoopbackAudioTrack();

    if (window.nullmeshAPI?.isElectron) {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: false,
      });

      if (options.captureSystemAudio) {
        const loopbackRes = await loopback.start({
          streamKey: streamId,
          sourceId: options.sourceId,
          sourceKind: options.sourceKind,
          sourceName: options.sourceName,
          appAudioName: options.appAudioName,
          appAudioPid: options.appAudioPid,
        });
        if (loopbackRes.track) {
          stream.addTrack(loopbackRes.track);
          audioBackend = loopbackRes.backend;
        } else {
          audioFallbackReason = loopbackRes.error ?? 'Native system audio loopback unavailable';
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

    const label =
      options.label?.trim() ||
      options.sourceName?.trim() ||
      videoTrack?.label?.trim() ||
      'Screen Share';

    this.screenStreams.set(streamId, {
      streamId,
      label,
      presetId: options.presetId,
      stream,
      loopback,
      options: { ...options, streamId, label },
      startedAtMs: performance.now(),
    });
    return { streamId, stream, audioFallbackReason, audioBackend };
  }

  async applyScreenPreset(presetId: VideoPresetId, streamId?: string): Promise<void> {
    const preset = VIDEO_PRESETS[presetId];
    const targets = streamId
      ? (() => {
          const e = this.screenStreams.get(streamId);
          return e ? [e] : [];
        })()
      : Array.from(this.screenStreams.values());

    for (const entry of targets) {
      entry.presetId = presetId;
      entry.options = { ...entry.options, presetId };
      const videoTrack = entry.stream.getVideoTracks()[0];
      if (!videoTrack || videoTrack.readyState !== 'live') continue;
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
  }

  async stopScreenShare(streamId?: string): Promise<void> {
    if (streamId) {
      const entry = this.screenStreams.get(streamId);
      if (!entry) return;
      this.screenStreams.delete(streamId);
      await entry.loopback.stop();
      for (const track of entry.stream.getTracks()) {
        track.stop();
      }
      return;
    }

    const entries = Array.from(this.screenStreams.values());
    this.screenStreams.clear();
    for (const entry of entries) {
      await entry.loopback.stop();
      for (const track of entry.stream.getTracks()) {
        track.stop();
      }
    }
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
