import { describe, expect, it } from 'vitest';
import {
  resolveAudioDevicesForSession,
  type SimpleMediaDevice,
} from '../src/webrtc/audioDeviceMatch.js';

const MOCK_DEVICES: SimpleMediaDevice[] = [
  { kind: 'audioinput', deviceId: 'default', label: 'Default - Microphone (Yeti Nano)' },
  { kind: 'audioinput', deviceId: 'communications', label: 'Communications - Microphone (Yeti Nano)' },
  { kind: 'audioinput', deviceId: 'new-mic-hash-999', label: 'Microphone (Yeti Nano) (046d:0ab1)' },
  { kind: 'audioinput', deviceId: 'other-mic-hash-111', label: 'Headset Microphone (Logitech G733)' },
  { kind: 'audiooutput', deviceId: 'default', label: 'Default - Speakers (Logitech G733)' },
  { kind: 'audiooutput', deviceId: 'new-spk-hash-888', label: 'Speakers (Logitech G733 Gaming)' },
];

describe('resolveAudioDevicesForSession', () => {
  it('keeps matching deviceId when still present in current session', () => {
    const resolved = resolveAudioDevicesForSession(MOCK_DEVICES, {
      inputDeviceId: 'new-mic-hash-999',
      inputDeviceLabel: 'Microphone (Yeti Nano) (046d:0ab1)',
      outputDeviceId: 'new-spk-hash-888',
      outputDeviceLabel: 'Speakers (Logitech G733 Gaming)',
    });
    expect(resolved).toEqual({
      inputDeviceId: 'new-mic-hash-999',
      outputDeviceId: 'new-spk-hash-888',
      inputMatchedBy: 'id',
      outputMatchedBy: 'id',
    });
  });

  it('re-matches stale ephemeral device hashes by hardware label across relaunches', () => {
    const resolved = resolveAudioDevicesForSession(MOCK_DEVICES, {
      inputDeviceId: 'old-session-salted-mic-hash',
      inputDeviceLabel: 'Microphone (Yeti Nano) (046d:0ab1)',
      outputDeviceId: 'old-session-salted-spk-hash',
      outputDeviceLabel: '  speakers (logitech g733 gaming)  ',
    });
    expect(resolved).toEqual({
      inputDeviceId: 'new-mic-hash-999',
      outputDeviceId: 'new-spk-hash-888',
      inputMatchedBy: 'label',
      outputMatchedBy: 'label',
    });
  });

  it('prefers non-default hardware IDs over default/communications aliases when matching labels', () => {
    const devices: SimpleMediaDevice[] = [
      { kind: 'audioinput', deviceId: 'default', label: 'Microphone (Yeti Nano)' },
      { kind: 'audioinput', deviceId: 'hw-yeti-id', label: 'Microphone (Yeti Nano)' },
    ];
    const resolved = resolveAudioDevicesForSession(devices, {
      inputDeviceId: 'stale-id',
      inputDeviceLabel: 'Microphone (Yeti Nano)',
    });
    expect(resolved.inputDeviceId).toBe('hw-yeti-id');
    expect(resolved.inputMatchedBy).toBe('label');
  });

  it('falls back to empty string instead of returning stale missing deviceIds', () => {
    const resolved = resolveAudioDevicesForSession(MOCK_DEVICES, {
      inputDeviceId: 'unplugged-stale-hash',
      inputDeviceLabel: 'Nonexistent USB Mic',
      outputDeviceId: 'unplugged-spk-hash',
    });
    expect(resolved).toEqual({
      inputDeviceId: '',
      outputDeviceId: '',
      inputMatchedBy: 'fallback-default',
      outputMatchedBy: 'fallback-default',
    });
  });

  it('preserves explicit default and communications device selections', () => {
    const resolved = resolveAudioDevicesForSession(MOCK_DEVICES, {
      inputDeviceId: 'default',
      outputDeviceId: 'communications',
    });
    expect(resolved).toEqual({
      inputDeviceId: 'default',
      outputDeviceId: 'communications',
      inputMatchedBy: 'default',
      outputMatchedBy: 'default',
    });
  });
});
