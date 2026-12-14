import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface LocalPreferences {
  displayName?: string;
  inputDeviceId?: string;
  inputDeviceLabel?: string;
  outputDeviceId?: string;
  outputDeviceLabel?: string;
  preferredCodec?: 'av1' | 'hevc' | 'h264' | 'vp9';
  screenPresetId?:
    | '4k60'
    | '1440p60-high'
    | '1440p60-balanced'
    | '1080p60-ultra'
    | '1080p60-balanced'
    | '1080p30'
    | '720p60'
    | '720p30'
    | '480p30';
  audioProfileId?: 'voice-clean' | 'music-128' | 'studio-256';
  uplinkCapKbps?: number;
  maxScreenSlots?: number;
  transmissionMode?: 'vad' | 'ptt';
  vadThresholdDb?: number;
  noiseSuppression?: boolean;
  voiceIsolation?: boolean;
  smartNoiseGate?: boolean;
  echoCancellation?: boolean;
  autoGainControl?: boolean;
  pttAccelerator?: string;
  ptmAccelerator?: string;
  muteAccelerator?: string;
  deafenAccelerator?: string;
  debugLogAccelerator?: string;
  soundCuesEnabled?: boolean;
  voiceCompressorEnabled?: boolean;
  voiceHudEnabled?: boolean;
  voiceHudSpeakersOnly?: boolean;
}

export interface SavedSoundboardClip {
  id: string;
  name: string;
  dataUrl: string;
}

const MAX_SOUNDBOARD_CLIPS = 24;
const MAX_SOUNDBOARD_DATAURL_CHARS = 1_050_000;

export interface LocalPreferencesLoadResult {
  enabled: boolean;
  prefs: LocalPreferences;
}

const VALID_CODECS = new Set(['av1', 'hevc', 'h264', 'vp9']);
const VALID_PRESETS = new Set([
  '4k60',
  '1440p60-high',
  '1440p60-balanced',
  '1080p60-ultra',
  '1080p60-balanced',
  '1080p30',
  '720p60',
  '720p30',
  '480p30',
]);
const VALID_AUDIO_PROFILES = new Set(['voice-clean', 'music-128', 'studio-256']);
const VALID_TX_MODES = new Set(['vad', 'ptt']);

export function resolvePreferencesPath(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): string {
  if (platform === 'win32') {
    const base = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, 'NullMesh', 'preferences.json');
  }
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'NullMesh', 'preferences.json');
  }
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'nullmesh', 'preferences.json');
}

function clampInt(val: unknown, min: number, max: number): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function sanitizeString(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  return val.trim().slice(0, maxLen);
}

/**
 * Strictly allowlists only non-sensitive local hardware and UI preferences.
 * Never retains rooms, peers, chat messages, invites, signaling URLs, or keys.
 */
export function sanitizeLocalPreferences(raw: unknown): LocalPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const src = raw as Record<string, unknown>;
  const out: LocalPreferences = {};

  const displayName = sanitizeString(src.displayName, 32);
  if (displayName !== undefined) out.displayName = displayName;

  const inputDeviceId = sanitizeString(src.inputDeviceId, 256);
  if (inputDeviceId !== undefined) out.inputDeviceId = inputDeviceId;

  const inputDeviceLabel = sanitizeString(src.inputDeviceLabel, 256);
  if (inputDeviceLabel !== undefined) out.inputDeviceLabel = inputDeviceLabel;

  const outputDeviceId = sanitizeString(src.outputDeviceId, 256);
  if (outputDeviceId !== undefined) out.outputDeviceId = outputDeviceId;

  const outputDeviceLabel = sanitizeString(src.outputDeviceLabel, 256);
  if (outputDeviceLabel !== undefined) out.outputDeviceLabel = outputDeviceLabel;

  if (typeof src.preferredCodec === 'string' && VALID_CODECS.has(src.preferredCodec)) {
    out.preferredCodec = src.preferredCodec as LocalPreferences['preferredCodec'];
  }
  if (typeof src.screenPresetId === 'string' && VALID_PRESETS.has(src.screenPresetId)) {
    out.screenPresetId = src.screenPresetId as LocalPreferences['screenPresetId'];
  }
  if (typeof src.audioProfileId === 'string' && VALID_AUDIO_PROFILES.has(src.audioProfileId)) {
    out.audioProfileId = src.audioProfileId as LocalPreferences['audioProfileId'];
  }

  const uplinkCapKbps = clampInt(src.uplinkCapKbps, 2000, 150000);
  if (uplinkCapKbps !== undefined) out.uplinkCapKbps = uplinkCapKbps;

  const maxScreenSlots = clampInt(src.maxScreenSlots, 1, 6);
  if (maxScreenSlots !== undefined) out.maxScreenSlots = maxScreenSlots;

  if (typeof src.transmissionMode === 'string' && VALID_TX_MODES.has(src.transmissionMode)) {
    out.transmissionMode = src.transmissionMode as LocalPreferences['transmissionMode'];
  }

  const vadThresholdDb = clampInt(src.vadThresholdDb, -65, -15);
  if (vadThresholdDb !== undefined) out.vadThresholdDb = vadThresholdDb;

  if (typeof src.noiseSuppression === 'boolean') out.noiseSuppression = src.noiseSuppression;
  if (typeof src.voiceIsolation === 'boolean') out.voiceIsolation = src.voiceIsolation;
  if (typeof src.smartNoiseGate === 'boolean') out.smartNoiseGate = src.smartNoiseGate;
  if (typeof src.echoCancellation === 'boolean') out.echoCancellation = src.echoCancellation;
  if (typeof src.autoGainControl === 'boolean') out.autoGainControl = src.autoGainControl;

  const pttAccelerator = sanitizeString(src.pttAccelerator, 64);
  if (pttAccelerator !== undefined) out.pttAccelerator = pttAccelerator;

  const ptmAccelerator = sanitizeString(src.ptmAccelerator, 64);
  if (ptmAccelerator !== undefined) out.ptmAccelerator = ptmAccelerator;

  const muteAccelerator = sanitizeString(src.muteAccelerator, 64);
  if (muteAccelerator !== undefined) out.muteAccelerator = muteAccelerator;

  const deafenAccelerator = sanitizeString(src.deafenAccelerator, 64);
  if (deafenAccelerator !== undefined) out.deafenAccelerator = deafenAccelerator;

  const debugLogAccelerator = sanitizeString(src.debugLogAccelerator, 64);
  if (debugLogAccelerator !== undefined) out.debugLogAccelerator = debugLogAccelerator;

  if (typeof src.soundCuesEnabled === 'boolean') out.soundCuesEnabled = src.soundCuesEnabled;
  if (typeof src.voiceCompressorEnabled === 'boolean') {
    out.voiceCompressorEnabled = src.voiceCompressorEnabled;
  }
  if (typeof src.voiceHudEnabled === 'boolean') {
    out.voiceHudEnabled = src.voiceHudEnabled;
  }
  if (typeof src.voiceHudSpeakersOnly === 'boolean') {
    out.voiceHudSpeakersOnly = src.voiceHudSpeakersOnly;
  }

  return out;
}

export function resolveSoundboardPath(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): string {
  return path.join(path.dirname(resolvePreferencesPath(platform, env)), 'soundboard.json');
}

export function sanitizeSoundboardClips(raw: unknown): SavedSoundboardClip[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedSoundboardClip[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = sanitizeString(rec.id, 80);
    const name = sanitizeString(rec.name, 48);
    const dataUrl = typeof rec.dataUrl === 'string' ? rec.dataUrl.trim() : '';
    if (!id || !name || !dataUrl.startsWith('data:audio/') || dataUrl.length > MAX_SOUNDBOARD_DATAURL_CHARS) {
      continue;
    }
    out.push({ id, name, dataUrl });
    if (out.length >= MAX_SOUNDBOARD_CLIPS) break;
  }
  return out;
}

export function loadSoundboardClips(
  filePath: string = resolveSoundboardPath()
): SavedSoundboardClip[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return sanitizeSoundboardClips(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

export function saveSoundboardClips(
  clips: SavedSoundboardClip[],
  filePath: string = resolveSoundboardPath()
): SavedSoundboardClip[] {
  const clean = sanitizeSoundboardClips(clips);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, JSON.stringify(clean, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  return clean;
}

export function scrubAndDeleteSoundboardClips(
  filePath: string = resolveSoundboardPath()
): { scrubbed: boolean } {
  return scrubAndDeleteLocalPreferences(filePath);
}

export function loadLocalPreferences(
  filePath: string = resolvePreferencesPath()
): LocalPreferencesLoadResult {
  if (!fs.existsSync(filePath)) {
    return { enabled: false, prefs: {} };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return {
      enabled: true,
      prefs: sanitizeLocalPreferences(parsed),
    };
  } catch {
    return { enabled: false, prefs: {} };
  }
}

export function saveLocalPreferences(
  prefs: LocalPreferences,
  filePath: string = resolvePreferencesPath()
): LocalPreferences {
  const clean = sanitizeLocalPreferences(prefs);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, JSON.stringify(clean, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  return clean;
}

export function scrubAndDeleteLocalPreferences(
  filePath: string = resolvePreferencesPath()
): { scrubbed: boolean } {
  if (!fs.existsSync(filePath)) {
    return { scrubbed: false };
  }

  let fd: number | null = null;
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isFile() && stat.size > 0) {
      fd = fs.openSync(filePath, 'r+');
      const randBuf = crypto.randomBytes(stat.size);
      fs.writeSync(fd, randBuf, 0, stat.size, 0);
      fs.fsyncSync(fd);
      const zeroBuf = Buffer.alloc(stat.size);
      fs.writeSync(fd, zeroBuf, 0, stat.size, 0);
      fs.fsyncSync(fd);
    }
  } catch {
    // Best-effort overwrite before unlink
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }

  try {
    fs.unlinkSync(filePath);
  } catch {
    return { scrubbed: false };
  }

  try {
    const dir = path.dirname(filePath);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
    }
  } catch {
    // Ignore non-empty or protected parent directory
  }

  return { scrubbed: true };
}
