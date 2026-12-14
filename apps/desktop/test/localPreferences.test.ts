import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadLocalPreferences,
  loadSoundboardClips,
  resolvePreferencesPath,
  resolveSoundboardPath,
  sanitizeLocalPreferences,
  saveLocalPreferences,
  saveSoundboardClips,
  scrubAndDeleteLocalPreferences,
  scrubAndDeleteSoundboardClips,
} from '../electron/localPreferences.js';

describe('Opt-In Local Preferences (Zero-Trace Safe)', () => {
  it('returns disabled without creating any files or directories when prefs file is absent', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullmesh-prefs-missing-'));
    const prefsFile = path.join(tmpRoot, 'NullMesh', 'preferences.json');

    const loaded = loadLocalPreferences(prefsFile);
    expect(loaded).toEqual({ enabled: false, prefs: {} });
    expect(fs.existsSync(prefsFile)).toBe(false);
    expect(fs.existsSync(path.dirname(prefsFile))).toBe(false);

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('strictly allowlists local fields and strips sensitive or unknown keys', () => {
    const cleaned = sanitizeLocalPreferences({
      displayName: '  Dylan  ',
      inputDeviceLabel: 'Yeti Nano',
      preferredCodec: 'h264',
      screenPresetId: '1440p60-high',
      audioProfileId: 'studio-256',
      uplinkCapKbps: 9999999,
      maxScreenSlots: 99,
      transmissionMode: 'ptt',
      vadThresholdDb: -120,
      noiseSuppression: false,
      echoCancellation: true,
      autoGainControl: false,
      pttAccelerator: 'CommandOrControl+Shift+Space',
      ptmAccelerator: 'V',
      muteAccelerator: 'CommandOrControl+Shift+M',
      deafenAccelerator: 'CommandOrControl+Shift+D',
      debugLogAccelerator: 'CommandOrControl+5',
      soundCuesEnabled: false,
      voiceCompressorEnabled: true,
      // Sensitive / session fields must never survive sanitization
      roomSecret: 'secret-token',
      inviteUri: 'nullmesh://join?s=abc#def',
      messages: ['hello'],
      peers: ['nm-123'],
      ip: '192.0.2.10',
    } as unknown);

    expect(cleaned).toEqual({
      displayName: 'Dylan',
      inputDeviceLabel: 'Yeti Nano',
      preferredCodec: 'h264',
      screenPresetId: '1440p60-high',
      audioProfileId: 'studio-256',
      uplinkCapKbps: 150000,
      maxScreenSlots: 6,
      transmissionMode: 'ptt',
      vadThresholdDb: -65,
      noiseSuppression: false,
      echoCancellation: true,
      autoGainControl: false,
      pttAccelerator: 'CommandOrControl+Shift+Space',
      ptmAccelerator: 'V',
      muteAccelerator: 'CommandOrControl+Shift+M',
      deafenAccelerator: 'CommandOrControl+Shift+D',
      debugLogAccelerator: 'CommandOrControl+5',
      soundCuesEnabled: false,
      voiceCompressorEnabled: true,
    });

    expect((cleaned as Record<string, unknown>).roomSecret).toBeUndefined();
    expect((cleaned as Record<string, unknown>).inviteUri).toBeUndefined();
    expect((cleaned as Record<string, unknown>).messages).toBeUndefined();
    expect((cleaned as Record<string, unknown>).peers).toBeUndefined();
    expect((cleaned as Record<string, unknown>).ip).toBeUndefined();

    // Empty ptmAccelerator must be preserved so explicit "Disabled" persists across restarts
    expect(sanitizeLocalPreferences({ ptmAccelerator: '' })).toEqual({ ptmAccelerator: '' });
  });

  it('saves, loads, and securely scrubs & deletes preferences file and empty parent dir', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullmesh-prefs-roundtrip-'));
    const prefsDir = path.join(tmpRoot, 'NullMesh');
    const prefsFile = path.join(prefsDir, 'preferences.json');

    const saved = saveLocalPreferences(
      {
        displayName: 'Peer-B705',
        inputDeviceId: 'ephemeral-id-123',
        inputDeviceLabel: 'Yeti Nano',
        outputDeviceId: 'ephemeral-out-456',
        outputDeviceLabel: 'Logitech G733',
        preferredCodec: 'h264',
        screenPresetId: '4k60',
        maxScreenSlots: 6,
      },
      prefsFile
    );

    expect(saved.displayName).toBe('Peer-B705');
    expect(fs.existsSync(prefsFile)).toBe(true);

    const loaded = loadLocalPreferences(prefsFile);
    expect(loaded.enabled).toBe(true);
    expect(loaded.prefs).toEqual(saved);

    const cleared = scrubAndDeleteLocalPreferences(prefsFile);
    expect(cleared).toEqual({ scrubbed: true });
    expect(fs.existsSync(prefsFile)).toBe(false);
    expect(fs.existsSync(prefsDir)).toBe(false);

    // Subsequent load cleanly reports disabled
    expect(loadLocalPreferences(prefsFile)).toEqual({ enabled: false, prefs: {} });

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('resolves platform-standard user config paths cleanly', () => {
    const winPath = resolvePreferencesPath('win32', { APPDATA: 'C:\\Users\\Test\\AppData\\Roaming' });
    expect(winPath.toLowerCase()).toContain('nullmesh');
    expect(winPath.toLowerCase()).toContain('preferences.json');

    const linuxPath = resolvePreferencesPath('linux', { XDG_CONFIG_HOME: '/home/test/.config' });
    expect(linuxPath).toBe(path.join('/home/test/.config', 'nullmesh', 'preferences.json'));
  });

  it('saves, loads, and scrubs custom soundboard clips opt-in', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullmesh-sb-roundtrip-'));
    const sbPath = path.join(tmpRoot, 'NullMesh', 'soundboard.json');
    expect(resolveSoundboardPath('linux', { XDG_CONFIG_HOME: tmpRoot })).toBe(
      path.join(tmpRoot, 'nullmesh', 'soundboard.json')
    );

    const saved = saveSoundboardClips(
      [
        { id: 'c1', name: 'Vine Boom', dataUrl: 'data:audio/mpeg;base64,SUQz' },
        { id: 'bad', name: 'XSS', dataUrl: 'data:text/html;base64,abc' },
      ],
      sbPath
    );
    expect(saved).toEqual([{ id: 'c1', name: 'Vine Boom', dataUrl: 'data:audio/mpeg;base64,SUQz' }]);
    expect(loadSoundboardClips(sbPath)).toEqual(saved);

    expect(scrubAndDeleteSoundboardClips(sbPath)).toEqual({ scrubbed: true });
    expect(fs.existsSync(sbPath)).toBe(false);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
});
