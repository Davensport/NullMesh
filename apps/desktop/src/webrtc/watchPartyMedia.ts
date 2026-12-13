export interface WatchPartyMediaInitOptions {
  volumePct: number;
  muted: boolean;
  deafened: boolean;
  outputDeviceId?: string;
  onVideoStream: (stream: MediaStream, videoTrack: MediaStreamTrack) => void;
  onEnded: () => void;
  onError: (message: string) => void;
}

type CaptureStreamVideo = HTMLVideoElement & {
  captureStream?: (fps?: number) => MediaStream;
};

/**
 * Plays Watch Party fragmented MP4 streams inside a tiny in-viewport <video>,
 * capturing synced video frames via captureStream() and routing stereo audio
 * via WebAudio into both an outgoing WebRTC MediaStreamTrack and a local monitor GainNode.
 */
export class WatchPartyMediaBridge {
  private ctx: AudioContext | null = null;
  private videoEl: CaptureStreamVideo | null = null;
  private mediaSource: MediaElementAudioSourceNode | null = null;
  private destNode: MediaStreamAudioDestinationNode | null = null;
  private localMonitorGain: GainNode | null = null;
  private capturedVideoStream: MediaStream | null = null;
  private currentVideoTrackId: string | null = null;
  private suppressVideoEvents = false;
  private activeLoadSeq = 0;

  getAudioTrack(): MediaStreamTrack | null {
    return this.destNode?.stream.getAudioTracks()[0] ?? null;
  }

  getAudioStream(): MediaStream | null {
    return this.destNode?.stream ?? null;
  }

  getVideoStream(): MediaStream | null {
    return this.capturedVideoStream;
  }

  getVideoTrack(): MediaStreamTrack | null {
    return this.capturedVideoStream?.getVideoTracks()[0] ?? null;
  }

  async init(opts: WatchPartyMediaInitOptions): Promise<{
    audioTrack: MediaStreamTrack;
    audioStream: MediaStream;
  }> {
    await this.stop();

    const ctx = new AudioContext({
      sampleRate: 48000,
      latencyHint: 'playback',
    });
    this.ctx = ctx;

    if (opts.outputDeviceId) {
      await this.setOutputDevice(opts.outputDeviceId);
    }
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const videoEl = document.createElement('video') as CaptureStreamVideo;
    videoEl.crossOrigin = 'anonymous';
    videoEl.playsInline = true;
    videoEl.autoplay = true;
    // Never set videoEl.muted = true; mute host monitoring via localMonitorGain instead
    videoEl.muted = false;
    videoEl.volume = 1;
    videoEl.preload = 'auto';
    videoEl.style.position = 'fixed';
    videoEl.style.bottom = '0';
    videoEl.style.right = '0';
    videoEl.style.width = '2px';
    videoEl.style.height = '2px';
    videoEl.style.opacity = '0.001';
    videoEl.style.pointerEvents = 'none';
    videoEl.style.zIndex = '-1';
    document.body.appendChild(videoEl);
    this.videoEl = videoEl;

    const mediaSource = ctx.createMediaElementSource(videoEl);
    const dest = ctx.createMediaStreamDestination();
    const localGain = ctx.createGain();
    localGain.gain.value =
      opts.muted || opts.deafened ? 0 : Math.max(0, Math.min(2, opts.volumePct / 100));

    mediaSource.connect(dest);
    mediaSource.connect(localGain);
    localGain.connect(ctx.destination);

    this.mediaSource = mediaSource;
    this.destNode = dest;
    this.localMonitorGain = localGain;

    const emitVideoIfReady = () => {
      if (this.suppressVideoEvents || this.videoEl !== videoEl) return;
      const captured = videoEl.captureStream?.(30);
      const vTrack = captured?.getVideoTracks()[0];
      if (!vTrack) return;
      if (vTrack.id !== this.currentVideoTrackId || !this.capturedVideoStream) {
        this.currentVideoTrackId = vTrack.id;
        this.capturedVideoStream = new MediaStream([vTrack]);
        opts.onVideoStream(this.capturedVideoStream, vTrack);
      }
    };

    videoEl.addEventListener('loadeddata', emitVideoIfReady);
    videoEl.addEventListener('playing', emitVideoIfReady);
    videoEl.addEventListener('ended', () => {
      if (this.suppressVideoEvents || !videoEl.getAttribute('src')) return;
      opts.onEnded();
    });
    videoEl.addEventListener('error', () => {
      if (this.suppressVideoEvents || !videoEl.getAttribute('src')) return;
      const code = videoEl.error?.code ?? 0;
      opts.onError(`Video decoder failed to load stream (code ${code})`);
    });

    const audioTrack = dest.stream.getAudioTracks()[0];
    if (!audioTrack) {
      await this.stop();
      throw new Error('Watch Party AudioContext yielded no audio track');
    }
    return { audioTrack, audioStream: dest.stream };
  }

  async loadUrl(streamUrl: string): Promise<void> {
    if (!this.videoEl) {
      throw new Error('Watch Party media bridge is not initialized');
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }
    const seq = ++this.activeLoadSeq;
    this.suppressVideoEvents = true;
    this.videoEl.pause();
    this.videoEl.src = streamUrl;
    this.videoEl.load();
    this.suppressVideoEvents = false;
    await this.videoEl.play().catch((err) => {
      if (seq === this.activeLoadSeq) {
        throw err instanceof Error ? err : new Error(String(err));
      }
    });
  }

  setPaused(paused: boolean): void {
    if (!this.videoEl) return;
    if (paused) {
      this.videoEl.pause();
    } else {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      void this.videoEl.play().catch(() => {});
    }
  }

  setLocalVolume(volumePct: number, muted: boolean, deafened: boolean): void {
    if (!this.localMonitorGain || !this.ctx) return;
    const gainVal = muted || deafened ? 0 : Math.max(0, Math.min(2, volumePct / 100));
    this.localMonitorGain.gain.setTargetAtTime(gainVal, this.ctx.currentTime, 0.015);
  }

  async setOutputDevice(deviceId?: string): Promise<void> {
    if (!this.ctx || !deviceId) return;
    if ('setSinkId' in this.ctx && typeof this.ctx.setSinkId === 'function') {
      try {
        await (this.ctx as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(
          deviceId
        );
      } catch {
        // Ignore unsupported sinkId platforms
      }
    }
  }

  clearMedia(): void {
    this.activeLoadSeq++;
    this.suppressVideoEvents = true;
    this.capturedVideoStream = null;
    this.currentVideoTrackId = null;
    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.removeAttribute('src');
        this.videoEl.load();
      } catch {
        // ignore
      }
    }
    this.suppressVideoEvents = false;
  }

  async stop(): Promise<void> {
    this.clearMedia();
    if (this.mediaSource) {
      try {
        this.mediaSource.disconnect();
      } catch {
        // ignore
      }
      this.mediaSource = null;
    }
    if (this.localMonitorGain) {
      try {
        this.localMonitorGain.disconnect();
      } catch {
        // ignore
      }
      this.localMonitorGain = null;
    }
    if (this.videoEl) {
      try {
        this.videoEl.remove();
      } catch {
        // ignore
      }
      this.videoEl = null;
    }
    if (this.destNode) {
      for (const t of this.destNode.stream.getTracks()) {
        t.stop();
      }
      this.destNode = null;
    }
    if (this.ctx) {
      await this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
