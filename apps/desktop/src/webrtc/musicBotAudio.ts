const MUSIC_WORKLET_SOURCE = `
class NullMeshMusicBotProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capFrames = 24000; // 500ms stereo ring buffer @ 48 kHz
    this.prebufferFrames = 2880; // 60ms prebuffer
    this.maxHold = 9600; // 200ms max hold before trim
    this.trimTarget = 2880;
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

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data && typeof data === 'object' && !(data instanceof ArrayBuffer) && data.type === 'flush') {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.queuedFrames = 0;
        this.primed = false;
        this.fadeInRemaining = 0;
        this.fadeOutRemaining = 64;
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

    if (!this.primed || this.queuedFrames < n) {
      if (this.primed) {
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

registerProcessor('nullmesh-music-bot-processor', NullMeshMusicBotProcessor);
`;

export interface MusicBotTrackStartOptions {
  volumePct: number;
  muted: boolean;
  deafened: boolean;
  outputDeviceId?: string;
}

/**
 * Bridges 48 kHz stereo Float32 PCM chunks from Electron's RAM-only yt-dlp/ffmpeg
 * pacer into a dedicated WebRTC MediaStreamTrack (100% full-scale for peers) plus
 * an independent local GainNode monitor for the host.
 */
export class MusicBotAudioTrack {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private destNode: MediaStreamAudioDestinationNode | null = null;
  private localMonitorGain: GainNode | null = null;
  private unsubscribePcm: (() => void) | null = null;

  getTrack(): MediaStreamTrack | null {
    return this.destNode?.stream.getAudioTracks()[0] ?? null;
  }

  getStream(): MediaStream | null {
    return this.destNode?.stream ?? null;
  }

  async start(opts: MusicBotTrackStartOptions): Promise<{
    track: MediaStreamTrack;
    stream: MediaStream;
  }> {
    await this.stop();
    if (!window.nullmeshAPI?.isElectron) {
      throw new Error('Music Bot requires the NullMesh desktop app');
    }

    let blobUrl: string | null = null;
    try {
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

      const blob = new Blob([MUSIC_WORKLET_SOURCE], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(blobUrl);
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;

      const node = new AudioWorkletNode(ctx, 'nullmesh-music-bot-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      const dest = ctx.createMediaStreamDestination();
      const localGain = ctx.createGain();
      localGain.gain.value = opts.muted || opts.deafened ? 0 : Math.max(0, Math.min(2, opts.volumePct / 100));

      node.connect(dest);
      node.connect(localGain);
      localGain.connect(ctx.destination);

      this.workletNode = node;
      this.destNode = dest;
      this.localMonitorGain = localGain;

      this.unsubscribePcm = window.nullmeshAPI.onMusicPcm((pcm) => {
        if (!this.workletNode) return;
        const copy = new ArrayBuffer(pcm.byteLength);
        new Uint8Array(copy).set(pcm);
        this.workletNode.port.postMessage(copy, [copy]);
      });

      const track = dest.stream.getAudioTracks()[0];
      if (!track) {
        throw new Error('AudioContext yielded no music track');
      }
      return { track, stream: dest.stream };
    } catch (err) {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      await this.stop();
      throw err;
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

  flushBuffer(): void {
    this.workletNode?.port.postMessage({ type: 'flush' });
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
    if (this.localMonitorGain) {
      try {
        this.localMonitorGain.disconnect();
      } catch {
        // ignore
      }
      this.localMonitorGain = null;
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
