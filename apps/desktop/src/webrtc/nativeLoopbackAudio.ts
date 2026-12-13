const WORKLET_SOURCE = `
class NullMeshLoopbackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // 500ms stereo ring buffer @ 48kHz = 24000 frames per channel
    this.capFrames = 24000;
    this.prebufferFrames = 2880; // 60ms pre-buffer
    this.maxHold = 7680; // 160ms max hold before trim
    this.trimTarget = 2880; // 60ms trim target
    this.left = new Float32Array(this.capFrames);
    this.right = new Float32Array(this.capFrames);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.queuedFrames = 0;
    this.primed = false;
    this.lastL = 0;
    this.lastR = 0;
    this.fadeInRemaining = 0;
    this.fadeOutRemaining = 0;
    this.underruns = 0;
    this.overflowDrops = 0;
    this.processCount = 0;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!(data instanceof ArrayBuffer)) return;
      const interleaved = new Float32Array(data);
      const frames = (interleaved.length / 2) | 0;
      if (frames <= 0) return;

      // Drop oldest frames cleanly if buffer exceeds 160ms
      if (this.queuedFrames + frames > this.maxHold) {
        const drop = this.queuedFrames + frames - this.trimTarget;
        const actualDrop = Math.min(this.queuedFrames, Math.max(0, drop));
        this.readIdx = (this.readIdx + actualDrop) % this.capFrames;
        this.queuedFrames -= actualDrop;
        this.overflowDrops++;
        this.fadeInRemaining = 32;
      }

      for (let i = 0; i < frames; i++) {
        this.left[this.writeIdx] = interleaved[i * 2];
        this.right[this.writeIdx] = interleaved[i * 2 + 1];
        this.writeIdx = (this.writeIdx + 1) % this.capFrames;
      }
      this.queuedFrames += frames;
      if (!this.primed && this.queuedFrames >= this.prebufferFrames) {
        this.primed = true;
        this.fadeInRemaining = 32;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out[1] || out[0];
    const n = outL.length;

    this.processCount++;
    if (this.processCount % 750 === 0) {
      this.port.postMessage({
        type: 'stats',
        underruns: this.underruns,
        overflowDrops: this.overflowDrops,
        queuedFrames: this.queuedFrames,
      });
    }

    if (!this.primed || this.queuedFrames < n) {
      if (this.primed) {
        this.underruns++;
        this.primed = false;
        this.fadeOutRemaining = 64;
      }
      for (let i = 0; i < n; i++) {
        if (this.fadeOutRemaining > 0) {
          const t = (this.fadeOutRemaining - 1) / 64;
          const sL = this.lastL * t;
          const sR = this.lastR * t;
          outL[i] = sL;
          if (outR !== outL) outR[i] = sR;
          this.fadeOutRemaining--;
          if (this.fadeOutRemaining === 0) {
            this.lastL = 0;
            this.lastR = 0;
          }
        } else {
          outL[i] = 0;
          if (outR !== outL) outR[i] = 0;
          this.lastL = 0;
          this.lastR = 0;
        }
      }
      return true;
    }

    for (let i = 0; i < n; i++) {
      let sL = this.left[this.readIdx];
      let sR = this.right[this.readIdx];
      if (this.fadeInRemaining > 0) {
        const gain = (33 - this.fadeInRemaining) / 32;
        sL = this.lastL + (sL - this.lastL) * gain;
        sR = this.lastR + (sR - this.lastR) * gain;
        this.fadeInRemaining--;
      }
      outL[i] = sL;
      if (outR !== outL) outR[i] = sR;
      this.lastL = sL;
      this.lastR = sR;
      this.readIdx = (this.readIdx + 1) % this.capFrames;
    }
    this.queuedFrames -= n;
    return true;
  }
}

registerProcessor('nullmesh-loopback-processor', NullMeshLoopbackProcessor);
`;

export interface LoopbackCaptureOptions {
  streamKey?: string;
  sourceId?: string | null;
  sourceKind?: 'screen' | 'window';
  sourceName?: string | null;
  appAudioName?: string | null;
  appAudioPid?: number | null;
}

export interface NativeLoopbackTrackResult {
  track: MediaStreamTrack | null;
  backend: string;
  error: string | null;
}

/**
 * Bridges native OS-level 48kHz stereo Float32 PCM chunks from Electron IPC into
 * a standard WebAudio MediaStreamTrack for WebRTC screen-share audio streaming.
 */
export class NativeLoopbackAudioTrack {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private destNode: MediaStreamAudioDestinationNode | null = null;
  private unsubscribePcm: (() => void) | null = null;
  private activeBackend: string | null = null;
  private activeStreamKey: string | undefined = undefined;
  private chunksReceived = 0;
  private underruns = 0;
  private overflowDrops = 0;
  private queuedFrames = 0;

  getBackend(): string | null {
    return this.activeBackend;
  }

  getStats(): {
    backend: string | null;
    chunksReceived: number;
    underruns: number;
    overflowDrops: number;
    queuedFrames: number;
  } | null {
    if (!this.activeBackend) return null;
    return {
      backend: this.activeBackend,
      chunksReceived: this.chunksReceived,
      underruns: this.underruns,
      overflowDrops: this.overflowDrops,
      queuedFrames: this.queuedFrames,
    };
  }

  async start(options?: LoopbackCaptureOptions): Promise<NativeLoopbackTrackResult> {
    await this.stop();

    if (!window.nullmeshAPI?.isElectron) {
      return { track: null, backend: 'browser', error: 'Not running in Electron' };
    }

    const startRes = await window.nullmeshAPI.startNativeAudioLoopback(options);
    if (!startRes.active) {
      return {
        track: null,
        backend: startRes.backend,
        error: startRes.error ?? 'Native audio loopback failed to start',
      };
    }

    let blobUrl: string | null = null;
    try {
      let ctx: AudioContext;
      try {
        ctx = new AudioContext({
          sampleRate: 48000,
          latencyHint: 'playback',
          sinkId: { type: 'none' },
        } as AudioContextOptions);
      } catch {
        ctx = new AudioContext({
          sampleRate: 48000,
          latencyHint: 'playback',
        });
      }
      this.ctx = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(blobUrl);
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;

      const node = new AudioWorkletNode(ctx, 'nullmesh-loopback-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.port.onmessage = (ev: MessageEvent<{
        type?: string;
        underruns?: number;
        overflowDrops?: number;
        queuedFrames?: number;
      }>) => {
        if (ev.data?.type === 'stats') {
          this.underruns = ev.data.underruns ?? 0;
          this.overflowDrops = ev.data.overflowDrops ?? 0;
          this.queuedFrames = ev.data.queuedFrames ?? 0;
        }
      };
      const dest = ctx.createMediaStreamDestination();
      node.connect(dest);

      this.workletNode = node;
      this.destNode = dest;
      this.activeBackend = startRes.backend;
      this.activeStreamKey = options?.streamKey;
      this.chunksReceived = 0;
      this.underruns = 0;
      this.overflowDrops = 0;
      this.queuedFrames = 0;

      const targetKey = options?.streamKey;
      if (targetKey && window.nullmeshAPI.onStreamLoopbackPcm) {
        this.unsubscribePcm = window.nullmeshAPI.onStreamLoopbackPcm((payload) => {
          if (!this.workletNode || payload.streamKey !== targetKey) return;
          this.chunksReceived++;
          const copy = new ArrayBuffer(payload.pcm.byteLength);
          new Uint8Array(copy).set(payload.pcm);
          this.workletNode.port.postMessage(copy, [copy]);
        });
      } else {
        this.unsubscribePcm = window.nullmeshAPI.onLoopbackPcm((pcm) => {
          if (!this.workletNode) return;
          this.chunksReceived++;
          const copy = new ArrayBuffer(pcm.byteLength);
          new Uint8Array(copy).set(pcm);
          this.workletNode.port.postMessage(copy, [copy]);
        });
      }

      const track = dest.stream.getAudioTracks()[0] ?? null;
      if (!track) {
        await this.stop();
        return { track: null, backend: startRes.backend, error: 'AudioContext yielded no track' };
      }

      return { track, backend: startRes.backend, error: null };
    } catch (err) {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      await this.stop();
      return {
        track: null,
        backend: startRes.backend,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async stop(): Promise<void> {
    if (this.unsubscribePcm) {
      this.unsubscribePcm();
      this.unsubscribePcm = null;
    }
    if (this.workletNode) {
      try {
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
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
    const stoppedKey = this.activeStreamKey;
    this.activeBackend = null;
    this.activeStreamKey = undefined;
    this.chunksReceived = 0;
    this.underruns = 0;
    this.overflowDrops = 0;
    this.queuedFrames = 0;
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.stopNativeAudioLoopback(stoppedKey).catch(() => {});
    }
  }
}
