import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolvePreferencesPath,
  scrubAndDeleteLocalPreferences,
} from './localPreferences.js';

export interface SavedPermanentRoom {
  id: string;
  name: string;
  passphrase: string;
  totpSecret?: string;
  requireTotpOnJoin: boolean;
  relays?: string[];
  createdAtMs: number;
}

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface RoomVaultLoadResult {
  available: boolean;
  rooms: SavedPermanentRoom[];
}

const WIN32_DPAPI_ENTROPY = 'nullmesh-vault-v2';
const WIN32_DPAPI_AAD = Buffer.from('nullmesh-room-vault-v2', 'utf8');

function runPowerShellDpapi(mode: 'protect' | 'unprotect', inputBase64: string): string {
  const fnCall =
    mode === 'protect'
      ? '[Security.Cryptography.ProtectedData]::Protect($raw, $ent, [Security.Cryptography.DataProtectionScope]::CurrentUser)'
      : '[Security.Cryptography.ProtectedData]::Unprotect($raw, $ent, [Security.Cryptography.DataProtectionScope]::CurrentUser)';
  const psScript = [
    'Add-Type -AssemblyName System.Security',
    '$in = [Console]::In.ReadToEnd().Trim()',
    '$raw = [Convert]::FromBase64String($in)',
    `$ent = [Text.Encoding]::UTF8.GetBytes('${WIN32_DPAPI_ENTROPY}')`,
    `$out = ${fnCall}`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ');

  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
    {
      input: inputBase64,
      encoding: 'utf8',
      timeout: 6000,
      windowsHide: true,
    }
  );
  if (res.status !== 0 || !res.stdout?.trim()) {
    throw new Error(res.stderr?.trim() || `Windows DPAPI ${mode} failed`);
  }
  return res.stdout.trim();
}

export function createWindowsDpapiAdapter(): SafeStorageAdapter {
  let verified: boolean | null = null;

  return {
    isEncryptionAvailable(): boolean {
      if (process.platform !== 'win32') return false;
      if (verified !== null) return verified;
      try {
        const probe = crypto.randomBytes(16).toString('base64');
        const wrapped = runPowerShellDpapi('protect', probe);
        const unwrapped = runPowerShellDpapi('unprotect', wrapped);
        verified = unwrapped === probe;
      } catch {
        verified = false;
      }
      return verified;
    },
    encryptString(plainText: string): Buffer {
      const aesKey = crypto.randomBytes(32);
      const iv = crypto.randomBytes(12);
      try {
        const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
        cipher.setAAD(WIN32_DPAPI_AAD);
        const ciphertext = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        const wrappedKey = runPowerShellDpapi('protect', aesKey.toString('base64'));
        const envelope = {
          v: 2,
          alg: 'win32-dpapi-aes256gcm',
          wrappedKey,
          iv: iv.toString('base64'),
          tag: tag.toString('base64'),
          data: ciphertext.toString('base64'),
        };
        return Buffer.from(JSON.stringify(envelope), 'utf8');
      } finally {
        aesKey.fill(0);
      }
    },
    decryptString(encrypted: Buffer): string {
      const parsed = JSON.parse(encrypted.toString('utf8')) as {
        v?: unknown;
        alg?: unknown;
        wrappedKey?: unknown;
        iv?: unknown;
        tag?: unknown;
        data?: unknown;
      };
      if (
        parsed.v !== 2 ||
        parsed.alg !== 'win32-dpapi-aes256gcm' ||
        typeof parsed.wrappedKey !== 'string' ||
        typeof parsed.iv !== 'string' ||
        typeof parsed.tag !== 'string' ||
        typeof parsed.data !== 'string'
      ) {
        throw new Error('Unsupported DPAPI vault envelope');
      }
      const keyBase64 = runPowerShellDpapi('unprotect', parsed.wrappedKey);
      const aesKey = Buffer.from(keyBase64, 'base64');
      try {
        const iv = Buffer.from(parsed.iv, 'base64');
        const tag = Buffer.from(parsed.tag, 'base64');
        const data = Buffer.from(parsed.data, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
        decipher.setAAD(WIN32_DPAPI_AAD);
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(data), decipher.final()]);
        return plain.toString('utf8');
      } finally {
        aesKey.fill(0);
      }
    },
  };
}

export function createPlatformVaultAdapter(
  electronSafeStorage: SafeStorageAdapter & { getSelectedStorageBackend?: () => string },
  platform: NodeJS.Platform = process.platform
): SafeStorageAdapter {
  if (platform === 'win32') {
    return createWindowsDpapiAdapter();
  }
  if (platform === 'linux') {
    return {
      isEncryptionAvailable(): boolean {
        if (!electronSafeStorage.isEncryptionAvailable()) return false;
        const backend = electronSafeStorage.getSelectedStorageBackend?.();
        return backend !== 'basic_text';
      },
      encryptString: (plainText: string) => electronSafeStorage.encryptString(plainText),
      decryptString: (encrypted: Buffer) => electronSafeStorage.decryptString(encrypted),
    };
  }
  return electronSafeStorage;
}

const MAX_VAULT_ROOMS = 16;
const MAX_RELAYS = 10;

export function resolveRoomVaultPath(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): string {
  return path.join(path.dirname(resolvePreferencesPath(platform, env)), 'rooms.vault');
}

function sanitizeString(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  return val.trim().slice(0, maxLen);
}

function sanitizeRelays(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'wss:' || parsed.protocol === 'ws:') {
        out.push(trimmed);
      }
    } catch {
      // ignore invalid URL
    }
    if (out.length >= MAX_RELAYS) break;
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeSavedPermanentRooms(raw: unknown): SavedPermanentRoom[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedPermanentRoom[] = [];
  const seenIds = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = sanitizeString(rec.id, 64);
    const name = sanitizeString(rec.name, 48);
    const passphrase = sanitizeString(rec.passphrase, 256);
    if (!id || seenIds.has(id) || !name || !passphrase || passphrase.length < 6) {
      continue;
    }

    const totpSecretRaw = sanitizeString(rec.totpSecret, 128);
    const totpSecret = totpSecretRaw && totpSecretRaw.length > 0 ? totpSecretRaw : undefined;
    const requireTotpOnJoin = Boolean(totpSecret && rec.requireTotpOnJoin);
    const relays = sanitizeRelays(rec.relays);
    const createdAtMs =
      typeof rec.createdAtMs === 'number' && Number.isFinite(rec.createdAtMs)
        ? Math.round(rec.createdAtMs)
        : Date.now();

    seenIds.add(id);
    out.push({
      id,
      name,
      passphrase,
      ...(totpSecret ? { totpSecret } : {}),
      requireTotpOnJoin,
      ...(relays ? { relays } : {}),
      createdAtMs,
    });

    if (out.length >= MAX_VAULT_ROOMS) break;
  }

  return out;
}

export function loadRoomVault(
  storage: SafeStorageAdapter,
  filePath: string = resolveRoomVaultPath()
): RoomVaultLoadResult {
  if (!storage.isEncryptionAvailable()) {
    return { available: false, rooms: [] };
  }
  if (!fs.existsSync(filePath)) {
    return { available: true, rooms: [] };
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      ciphertext?: unknown;
    };
    if (parsed.version !== 1 || typeof parsed.ciphertext !== 'string' || !parsed.ciphertext) {
      return { available: true, rooms: [] };
    }
    const decrypted = storage.decryptString(Buffer.from(parsed.ciphertext, 'base64'));
    const decoded = JSON.parse(decrypted) as unknown;
    return {
      available: true,
      rooms: sanitizeSavedPermanentRooms(decoded),
    };
  } catch {
    return { available: true, rooms: [] };
  }
}

export function saveRoomVault(
  rooms: SavedPermanentRoom[],
  storage: SafeStorageAdapter,
  filePath: string = resolveRoomVaultPath()
): { ok: boolean; rooms: SavedPermanentRoom[]; error?: string } {
  if (!storage.isEncryptionAvailable()) {
    return {
      ok: false,
      rooms: [],
      error: 'OS keychain encryption is unavailable on this system; use Zero-Disk passphrase mode.',
    };
  }

  const clean = sanitizeSavedPermanentRooms(rooms);
  if (clean.length === 0) {
    scrubAndDeleteRoomVault(filePath);
    return { ok: true, rooms: [] };
  }

  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const encryptedBuf = storage.encryptString(JSON.stringify(clean));
  const payload = {
    version: 1,
    backend: 'os-keychain',
    ciphertext: encryptedBuf.toString('base64'),
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });

  return { ok: true, rooms: clean };
}

export function scrubAndDeleteRoomVault(
  filePath: string = resolveRoomVaultPath()
): { scrubbed: boolean } {
  return scrubAndDeleteLocalPreferences(filePath);
}
