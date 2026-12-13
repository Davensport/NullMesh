const WATCH_LOOPBACK_WORKLET = `
class NullMeshWatchLoopbackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capFrames = 24000;
    this.prebufferFrames = 1920;
    this.maxHold = 4800;
    this.trimTarget = 1920;
    this.left = new Float32Array(this.capFrames);
    this.right = new Float32Array(this.capFrames);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.queuedFrames = 0;
    this.primed = false;
    this.muted = false;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data && typeof data === 'object' && 'muted' in data) {
        this.muted = Boolean(data.muted);
        return;
      }
      if (!(data instanceof ArrayBuffer)) return;
      const interleaved = new Float32Array(data);
      const frames = (interleaved.length / 2) | 0;
      if (frames <= 0) return;

      if (this.queuedFrames + frames > this.maxHold) {
        const drop = this.queuedFrames + frames - this.trimTarget;
        const actualDrop = Math.min(this.queuedFrames, Math.max(0, drop));
        this.readIdx = (this.readIdx + actualDrop) % this.capFrames;
        this.queuedFrames -= actualDrop;
      }

      for (let i = 0; i < frames; i++) {
        this.left[this.writeIdx] = interleaved[i * 2];
        this.right[this.writeIdx] = interleaved[i * 2 + 1];
        this.writeIdx = (this.writeIdx + 1) % this.capFrames;
      }
      this.queuedFrames += frames;
      if (!this.primed && this.queuedFrames >= this.prebufferFrames) {
        this.primed = true;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out[1] || out[0];
    const n = outL.length;

    if (!this.primed || this.queuedFrames < n) {
      if (this.primed) {
        this.primed = false;
      }
      for (let i = 0; i < n; i++) {
        outL[i] = 0;
        if (outR !== outL) outR[i] = 0;
      }
      return true;
    }

    for (let i = 0; i < n; i++) {
      const sL = this.muted ? 0 : this.left[this.readIdx];
      const sR = this.muted ? 0 : this.right[this.readIdx];
      outL[i] = sL;
      if (outR !== outL) outR[i] = sR;
      this.readIdx = (this.readIdx + 1) % this.capFrames;
    }
    this.queuedFrames -= n;
    return true;
  }
}

registerProcessor('nullmesh-watch-loopback-processor', NullMeshWatchLoopbackProcessor);
`;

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
 * Plays Watch Party fragmented MP4 streams inside a tiny in-viewport <video> OR
 * captures a managed Watch Browser window via getDisplayMedia + isolated OS audio
 * loopback, routing video + stereo audio into the persistent Watch Party WebRTC tracks.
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
  private initOpts: WatchPartyMediaInitOptions | null = null;

  private browserVideoStream: MediaStream | null = null;
  private browserWorkletNode: AudioWorkletNode | null = null;
  private unsubscribeBrowserPcm: (() => void) | null = null;
  private workletModuleLoaded = false;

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
    this.initOpts = opts;

    const ctx = new AudioContext({
      sampleRate: 48000,
      latencyHint: 'playback',
    });
    this.ctx = ctx;
    this.workletModuleLoaded = false;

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
    this.stopBrowserCaptureSync();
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

  async startBrowserWindowCapture(
    sourceId: string,
    sourceName?: string
  ): Promise<{ audioBackend: string | null }> {
    if (!this.ctx || !this.destNode) {
      throw new Error('Watch Party media bridge is not initialized');
    }
    if (!window.nullmeshAPI?.isElectron) {
      throw new Error('Watch Browser capture requires the NullMesh desktop app');
    }

    this.clearMedia();
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }

    await window.nullmeshAPI.selectDisplaySource(sourceId);
    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: 1920, max: 1920 },
        height: { ideal: 1080, max: 1080 },
        frameRate: { ideal: 30, max: 60 },
      },
      audio: false,
    });

    const videoTrack = displayStream.getVideoTracks()[0];
    if (!videoTrack) {
      for (const t of displayStream.getTracks()) t.stop();
      throw new Error('Watch Browser capture returned no video track');
    }

    try {
      videoTrack.contentHint = 'motion';
    } catch {
      // ignore
    }

    this.browserVideoStream = displayStream;
    this.currentVideoTrackId = videoTrack.id;
    this.capturedVideoStream = new MediaStream([videoTrack]);

    videoTrack.addEventListener('ended', () => {
      if (this.browserVideoStream === displayStream) {
        this.stopBrowserCaptureSync();
        this.initOpts?.onEnded();
      }
    });

    this.initOpts?.onVideoStream(this.capturedVideoStream, videoTrack);

    let audioBackend: string | null = null;
    const loopbackRes = await window.nullmeshAPI.startWatchAudioLoopback({
      sourceId,
      sourceKind: 'window',
      sourceName: sourceName ?? null,
    });

    if (loopbackRes.active && this.ctx && this.destNode && this.browserVideoStream === displayStream) {
      audioBackend = loopbackRes.backend;
      let blobUrl: string | null = null;
      try {
        if (!this.workletModuleLoaded) {
          const blob = new Blob([WATCH_LOOPBACK_WORKLET], { type: 'application/javascript' });
          blobUrl = URL.createObjectURL(blob);
          await this.ctx.audioWorklet.addModule(blobUrl);
          URL.revokeObjectURL(blobUrl);
          blobUrl = null;
          this.workletModuleLoaded = true;
        }

        const node = new AudioWorkletNode(this.ctx, 'nullmesh-watch-loopback-processor', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        // Route ONLY to outgoing WebRTC destNode (NOT localMonitorGain) since the browser window plays locally
        node.connect(this.destNode);
        this.browserWorkletNode = node;

        this.unsubscribeBrowserPcm = window.nullmeshAPI.onWatchLoopbackPcm((pcm) => {
          if (!this.browserWorkletNode) return;
          const copy = new ArrayBuffer(pcm.byteLength);
          new Uint8Array(copy).set(pcm);
          this.browserWorkletNode.port.postMessage(copy, [copy]);
        });
      } catch {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        await window.nullmeshAPI.stopWatchAudioLoopback().catch(() => {});
      }
    }

    return { audioBackend };
  }

  private stopBrowserCaptureSync(): void {
    if (this.unsubscribeBrowserPcm) {
      this.unsubscribeBrowserPcm();
      this.unsubscribeBrowserPcm = null;
    }
    if (this.browserWorkletNode) {
      try {
        this.browserWorkletNode.disconnect();
      } catch {
        // ignore
      }
      this.browserWorkletNode = null;
    }
    if (this.browserVideoStream) {
      for (const t of this.browserVideoStream.getTracks()) {
        t.stop();
      }
      this.browserVideoStream = null;
    }
    if (window.nullmeshAPI?.isElectron) {
      void window.nullmeshAPI.stopWatchAudioLoopback().catch(() => {});
    }
  }

  setPaused(paused: boolean): void {
    if (this.browserVideoStream) {
      for (const t of this.browserVideoStream.getVideoTracks()) {
        t.enabled = !paused;
      }
      if (this.browserWorkletNode) {
        this.browserWorkletNode.port.postMessage({ muted: paused });
      }
      return;
    }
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
    this.stopBrowserCaptureSync();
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
    this.initOpts = null;
    this.workletModuleLoaded = false;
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
