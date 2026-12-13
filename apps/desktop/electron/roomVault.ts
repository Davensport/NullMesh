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
