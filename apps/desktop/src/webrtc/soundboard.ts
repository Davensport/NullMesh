export interface SoundboardClip {
  id: string;
  name: string;
  builtin: boolean;
  dataUrl?: string;
}

export const BUILTIN_SOUNDBOARD_CLIPS: readonly SoundboardClip[] = [
  { id: 'builtin:airhorn', name: '📢 Airhorn', builtin: true },
  { id: 'builtin:rimshot', name: '🥁 Rimshot', builtin: true },
  { id: 'builtin:boom', name: '💥 Vine Boom', builtin: true },
  { id: 'builtin:sad-trombone', name: '🎺 Sad Horn', builtin: true },
  { id: 'builtin:fanfare', name: '🏆 Victory', builtin: true },
  { id: 'builtin:cricket', name: '🦗 Crickets', builtin: true },
];

/**
 * Decodes a `data:audio/...;base64,...` URI strictly in memory without `fetch()`,
 * avoiding Chromium CSP `connect-src` restrictions on `data:` URLs.
 */
export function decodeDataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Malformed audio data URL (missing comma separator)');
  }
  const header = dataUrl.slice(0, commaIdx).toLowerCase();
  if (!header.startsWith('data:audio/') || !header.includes(';base64')) {
    throw new Error('Unsupported audio data URL (must be base64 data:audio/*)');
  }
  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!b64) {
    throw new Error('Audio data URL payload is empty');
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Squad Soundboard audio engine:
 *  - Plays 6 zero-disk Web Audio starter clips with no external files
 *  - Decodes & caches custom uploaded clips strictly in RAM
 *  - Independent volume slider (0-200%) & mute state
 */
export class SoundboardPlayer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private readonly bufferCache = new Map<string, AudioBuffer>();
  private readonly activeSources = new Set<AudioNode>();
  private volumePct = 80;
  private muted = false;
  private deafened = false;
  private outputDeviceId = '';

  private async ensureCtx(): Promise<AudioContext | null> {
    if (typeof AudioContext === 'undefined') return null;
    if (!this.ctx || this.ctx.state === 'closed') {
      const ctx = new AudioContext();
      this.ctx = ctx;
      this.masterGain = ctx.createGain();
      this.applyGain();
      this.masterGain.connect(ctx.destination);
      if (this.outputDeviceId) {
        await this.applySinkToContext(ctx, this.outputDeviceId);
      }
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private async applySinkToContext(ctx: AudioContext, deviceId: string): Promise<void> {
    if ('setSinkId' in ctx && typeof ctx.setSinkId === 'function') {
      try {
        await (ctx as AudioContext & { setSinkId: (id: string) => Promise<void> }).setSinkId(
          deviceId
        );
      } catch {
        // Ignore unsupported sinkId platforms
      }
    }
  }

  private applyGain(): void {
    if (!this.masterGain || !this.ctx) return;
    const effective = this.muted || this.deafened ? 0 : Math.max(0, Math.min(2, this.volumePct / 100));
    this.masterGain.gain.setTargetAtTime(effective, this.ctx.currentTime, 0.015);
  }

  setVolume(volumePct: number, muted: boolean, deafened: boolean): void {
    this.volumePct = Math.max(0, Math.min(200, Math.round(volumePct)));
    this.muted = muted;
    this.deafened = deafened;
    this.applyGain();
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    this.outputDeviceId = deviceId;
    if (this.ctx && this.ctx.state !== 'closed') {
      await this.applySinkToContext(this.ctx, deviceId);
    }
  }

  async play(clipId: string, dataUrl?: string): Promise<{ ok: boolean; error?: string }> {
    if (this.muted || this.deafened) return { ok: true };
    const ctx = await this.ensureCtx();
    if (!ctx || !this.masterGain) {
      return { ok: false, error: 'AudioContext unavailable' };
    }

    if (clipId.startsWith('builtin:')) {
      this.playBuiltin(ctx, this.masterGain, clipId);
      return { ok: true };
    }

    if (!dataUrl || !dataUrl.startsWith('data:audio/')) {
      return { ok: false, error: 'Missing or invalid audio clip payload' };
    }
    try {
      let decoded = this.bufferCache.get(clipId);
      if (!decoded) {
        const arrBuf = decodeDataUrlToArrayBuffer(dataUrl);
        decoded = await ctx.decodeAudioData(arrBuf);
        if (this.bufferCache.size >= 32) {
          const oldest = this.bufferCache.keys().next().value;
          if (oldest) this.bufferCache.delete(oldest);
        }
        this.bufferCache.set(clipId, decoded);
      }
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.connect(this.masterGain);
      this.activeSources.add(src);
      src.onended = () => {
        this.activeSources.delete(src);
      };
      src.start();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to decode custom soundboard clip',
      };
    }
  }

  private playBuiltin(ctx: AudioContext, dest: AudioNode, clipId: string): void {
    const now = ctx.currentTime + 0.01;

    const tone = (
      freqStart: number,
      freqEnd: number,
      delay: number,
      dur: number,
      type: OscillatorType,
      peak: number
    ) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now + delay);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + delay + dur);
      }
      g.gain.setValueAtTime(0.0001, now + delay);
      g.gain.linearRampToValueAtTime(peak, now + delay + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
      osc.connect(g);
      g.connect(dest);
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.02);
    };

    const noiseBurst = (delay: number, dur: number, peak: number, highpassHz = 600) => {
      const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        ch[i] = Math.random() * 2 - 1;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = highpassHz;
      const g = ctx.createGain();
      g.gain.setValueAtTime(peak, now + delay);
      g.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
      src.connect(filter);
      filter.connect(g);
      g.connect(dest);
      src.start(now + delay);
    };

    switch (clipId) {
      case 'builtin:airhorn':
        tone(466, 466, 0, 0.2, 'sawtooth', 0.14);
        tone(587, 587, 0, 0.2, 'sawtooth', 0.11);
        tone(466, 455, 0.24, 0.45, 'sawtooth', 0.15);
        tone(587, 574, 0.24, 0.45, 'sawtooth', 0.12);
        return;
      case 'builtin:rimshot':
        tone(160, 75, 0, 0.1, 'triangle', 0.28);
        noiseBurst(0.14, 0.09, 0.2, 1200);
        noiseBurst(0.28, 0.45, 0.22, 3200);
        return;
      case 'builtin:boom':
        tone(135, 32, 0, 0.75, 'sine', 0.55);
        tone(95, 28, 0, 0.65, 'triangle', 0.35);
        noiseBurst(0, 0.18, 0.18, 120);
        return;
      case 'builtin:sad-trombone':
        tone(233.08, 226, 0, 0.3, 'sawtooth', 0.12);
        tone(220.0, 214, 0.33, 0.3, 'sawtooth', 0.12);
        tone(207.65, 200, 0.66, 0.3, 'sawtooth', 0.12);
        tone(196.0, 168, 0.99, 0.62, 'sawtooth', 0.14);
        return;
      case 'builtin:fanfare':
        tone(523.25, 523.25, 0, 0.13, 'triangle', 0.18);
        tone(659.25, 659.25, 0.13, 0.13, 'triangle', 0.18);
        tone(783.99, 783.99, 0.26, 0.13, 'triangle', 0.18);
        tone(1046.5, 1046.5, 0.4, 0.42, 'triangle', 0.22);
        return;
      case 'builtin:cricket':
        for (let c = 0; c < 3; c++) {
          const base = c * 0.34;
          for (let p = 0; p < 3; p++) {
            tone(4150, 4280, base + p * 0.055, 0.038, 'sine', 0.07);
          }
        }
        return;
    }
  }

  stopAll(): void {
    for (const src of this.activeSources) {
      try {
        (src as AudioBufferSourceNode).stop();
      } catch {
        // ignore
      }
    }
    this.activeSources.clear();
  }

  destroy(): void {
    this.stopAll();
    this.bufferCache.clear();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.masterGain = null;
  }
}
