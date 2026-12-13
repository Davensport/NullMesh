import { describe, expect, it } from 'vitest';
import { evaluateSmartVoiceFrame } from '../src/webrtc/audioPipeline.js';

function makeTimeSignal(amplitude: number, samples = 1024): Float32Array {
  const buf = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    // Alternating peak gives exact RMS == amplitude / sqrt(2)
    buf[i] = Math.sin((2 * Math.PI * i) / 32) * amplitude;
  }
  return buf;
}

function makeFlatSpectrum(binCount = 512, floorDb = -100): Float32Array {
  return new Float32Array(binCount).fill(floorDb);
}

describe('Smart Keyboard & Breath Voice Gate Filter', () => {
  const sampleRate = 48000;

  it('accepts clear speech-band energy above threshold', () => {
    // 440 Hz falls near bin 9 (48000 / 1024 = 46.875 Hz/bin)
    const time = makeTimeSignal(0.06); // ~ -27.5 dB RMS
    const freq = makeFlatSpectrum();
    freq[9] = -26;
    freq[10] = -30;

    const res = evaluateSmartVoiceFrame(time, freq, sampleRate, -44, true);
    expect(res.isSpeechCandidate).toBe(true);
    expect(res.voiceBandDb).toBeGreaterThan(-30);
  });

  it('rejects mechanical keyboard clicks dominated by high-frequency energy (>4.2 kHz)', () => {
    const time = makeTimeSignal(0.05); // ~ -29 dB RMS broadband click
    const freq = makeFlatSpectrum();
    // 8 kHz click peak (bin ~170), negligible speech-band energy
    freq[170] = -26;
    freq[171] = -29;
    freq[10] = -58;

    const res = evaluateSmartVoiceFrame(time, freq, sampleRate, -44, true);
    expect(res.highClickDb).toBeGreaterThan(res.voiceBandDb + 5);
    expect(res.isSpeechCandidate).toBe(false);
  });

  it('rejects sub-bass breath puffs / desk thumps (<140 Hz)', () => {
    const time = makeTimeSignal(0.05); // ~ -29 dB RMS puff
    const freq = makeFlatSpectrum();
    // 60-90 Hz sub-bass energy (bins 1..2), low voice-band energy
    freq[1] = -26;
    freq[2] = -29;
    freq[12] = -58;

    const res = evaluateSmartVoiceFrame(time, freq, sampleRate, -44, true);
    expect(res.lowRumbleDb).toBeGreaterThan(res.voiceBandDb + 8);
    expect(res.isSpeechCandidate).toBe(false);
  });

  it('rejects quiet room noise below threshold and falls back to broadband when disabled', () => {
    const quietTime = makeTimeSignal(0.005); // ~ -49 dB RMS
    const quietFreq = makeFlatSpectrum();
    quietFreq[9] = -49;

    expect(evaluateSmartVoiceFrame(quietTime, quietFreq, sampleRate, -44, true).isSpeechCandidate).toBe(
      false
    );

    const clickTime = makeTimeSignal(0.05);
    const clickFreq = makeFlatSpectrum();
    clickFreq[170] = -26;
    // With smartNoiseGate disabled, classic broadband VAD threshold applies directly
    expect(evaluateSmartVoiceFrame(clickTime, clickFreq, sampleRate, -44, false).isSpeechCandidate).toBe(
      true
    );
  });
});
