export type SoundCueType =
  | 'peer-join'
  | 'peer-leave'
  | 'mute'
  | 'unmute'
  | 'deafen'
  | 'undeafen'
  | 'stream-start'
  | 'chat'
  | 'mention';

interface CueNote {
  freq: number;
  delaySec: number;
  durationSec: number;
  gain: number;
  type: OscillatorType;
}

const CUE_PATTERN: Record<SoundCueType, CueNote[]> = {
  'peer-join': [
    { freq: 523.25, delaySec: 0, durationSec: 0.08, gain: 0.09, type: 'sine' },
    { freq: 659.25, delaySec: 0.065, durationSec: 0.11, gain: 0.09, type: 'sine' },
  ],
  'peer-leave': [
    { freq: 587.33, delaySec: 0, durationSec: 0.08, gain: 0.08, type: 'sine' },
    { freq: 440.0, delaySec: 0.065, durationSec: 0.11, gain: 0.08, type: 'sine' },
  ],
  mute: [
    { freq: 420, delaySec: 0, durationSec: 0.065, gain: 0.08, type: 'triangle' },
    { freq: 310, delaySec: 0.055, durationSec: 0.075, gain: 0.07, type: 'triangle' },
  ],
  unmute: [
    { freq: 340, delaySec: 0, durationSec: 0.065, gain: 0.08, type: 'triangle' },
    { freq: 490, delaySec: 0.055, durationSec: 0.08, gain: 0.08, type: 'triangle' },
  ],
  deafen: [
    { freq: 360, delaySec: 0, durationSec: 0.07, gain: 0.08, type: 'sine' },
    { freq: 240, delaySec: 0.06, durationSec: 0.09, gain: 0.08, type: 'sine' },
  ],
  undeafen: [
    { freq: 280, delaySec: 0, durationSec: 0.065, gain: 0.08, type: 'sine' },
    { freq: 440, delaySec: 0.06, durationSec: 0.09, gain: 0.08, type: 'sine' },
  ],
  'stream-start': [
    { freq: 587.33, delaySec: 0, durationSec: 0.07, gain: 0.08, type: 'sine' },
    { freq: 783.99, delaySec: 0.06, durationSec: 0.1, gain: 0.08, type: 'sine' },
  ],
  chat: [
    { freq: 880, delaySec: 0, durationSec: 0.07, gain: 0.055, type: 'sine' },
  ],
  mention: [
    { freq: 880, delaySec: 0, durationSec: 0.11, gain: 0.12, type: 'sine' },
    { freq: 1108.73, delaySec: 0.065, durationSec: 0.11, gain: 0.12, type: 'sine' },
    { freq: 1318.51, delaySec: 0.13, durationSec: 0.14, gain: 0.12, type: 'sine' },
  ],
};

/**
 * Synthesizes subtle Discord-style Web Audio chimes completely in RAM
 * without any sound asset files on disk.
 */
export class SoundCuePlayer {
  private ctx: AudioContext | null = null;
  private enabled = true;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  play(cue: SoundCueType): void {
    if (!this.enabled || typeof AudioContext === 'undefined') return;
    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        this.ctx = new AudioContext();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      const notes = CUE_PATTERN[cue];
      const now = this.ctx.currentTime + 0.01;
      for (const note of notes) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = note.type;
        osc.frequency.setValueAtTime(note.freq, now + note.delaySec);
        gain.gain.setValueAtTime(0.0001, now + note.delaySec);
        gain.gain.linearRampToValueAtTime(note.gain, now + note.delaySec + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.delaySec + note.durationSec);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now + note.delaySec);
        osc.stop(now + note.delaySec + note.durationSec + 0.02);
      }
    } catch {
      // Ignore Web Audio errors in headless environments
    }
  }

  destroy(): void {
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }
}
