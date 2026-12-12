const WORKLET_SOURCE = `
class NullMeshLoopbackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // 120ms stereo ring buffer @ 48kHz = 5760 frames per channel
    this.capFrames = 5760;
    this.left = new Float32Array(this.capFrames);
    this.right = new Float32Array(this.capFrames);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.queuedFrames = 0;
    // Wait for ~20ms (960 frames) pre-buffer before draining to smooth IPC jitter
    this.primed = false;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!(data instanceof ArrayBuffer)) return;
      const interleaved = new Float32Array(data);
      const frames = (interleaved.length / 2) | 0;
      if (frames <= 0) return;

      // Drop oldest frames if buffer exceeds ~75ms so latency stays tight
      const maxHold = 3600;
      if (this.queuedFrames + frames > maxHold) {
        const drop = this.queuedFrames + frames - maxHold;
        this.readIdx = (this.readIdx + drop) % this.capFrames;
        this.queuedFrames = Math.max(0, this.queuedFrames - drop);
      }

      for (let i = 0; i < frames; i++) {
        this.left[this.writeIdx] = interleaved[i * 2];
        this.right[this.writeIdx] = interleaved[i * 2 + 1];
        this.writeIdx = (this.writeIdx + 1) % this.capFrames;
      }
      this.queuedFrames += frames;
      if (!this.primed && this.queuedFrames >= 960) {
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
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      if (this.queuedFrames === 0) {
        this.primed = false;
      }
      return true;
    }

    for (let i = 0; i < n; i++) {
      outL[i] = this.left[this.readIdx];
      if (outR !== outL) outR[i] = this.right[this.readIdx];
      this.readIdx = (this.readIdx + 1) % this.capFrames;
    }
    this.queuedFrames -= n;
    return true;
  }
}

registerProcessor('nullmesh-loopback-processor', NullMeshLoopbackProcessor);
`;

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

  getBackend(): string | null {
    return this.activeBackend;
  }

  async start(): Promise<NativeLoopbackTrackResult> {
    await this.stop();

    if (!window.nullmeshAPI?.isElectron) {
      return { track: null, backend: 'browser', error: 'Not running in Electron' };
    }

    const startRes = await window.nullmeshAPI.startNativeAudioLoopback();
    if (!startRes.active) {
      return {
        track: null,
        backend: startRes.backend,
        error: startRes.error ?? 'Native audio loopback failed to start',
      };
    }

    let blobUrl: string | null = null;
    try {
      const ctx = new AudioContext({
        sampleRate: 48000,
        latencyHint: 'interactive',
      });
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
      const dest = ctx.createMediaStreamDestination();
      node.connect(dest);

      this.workletNode = node;
      this.destNode = dest;
      this.activeBackend = startRes.backend;

      this.unsubscribePcm = window.nullmeshAPI.onLoopbackPcm((pcm) => {
        if (!this.workletNode) return;
        const copy = new ArrayBuffer(pcm.byteLength);
        new Uint8Array(copy).set(pcm);
        this.workletNode.port.postMessage(copy, [copy]);
      });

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
    this.activeBackend = null;
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.stopNativeAudioLoopback().catch(() => {});
    }
  }
}
