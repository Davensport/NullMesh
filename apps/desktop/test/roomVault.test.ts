import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createPlatformVaultAdapter,
  createWindowsDpapiAdapter,
  loadRoomVault,
  resolveRoomVaultPath,
  saveRoomVault,
  scrubAndDeleteRoomVault,
  type SafeStorageAdapter,
} from '../electron/roomVault.js';

function createMockSafeStorage(available = true): SafeStorageAdapter {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => {
      // Invert every byte in base64 mock wrapper so disk file contains zero plaintext substrings
      const buf = Buffer.from(plainText, 'utf8');
      for (let i = 0; i < buf.length; i++) {
        buf[i] = buf[i]! ^ 0xa5;
      }
      return buf;
    },
    decryptString: (encrypted: Buffer) => {
      const copy = Buffer.from(encrypted);
      for (let i = 0; i < copy.length; i++) {
        copy[i] = copy[i]! ^ 0xa5;
      }
      return copy.toString('utf8');
    },
  };
}

describe('Encrypted OS Keychain Room Vault', () => {
  it('resolves rooms.vault next to NullMesh config directory', () => {
    const linuxPath = resolveRoomVaultPath('linux', { XDG_CONFIG_HOME: '/home/test/.config' });
    expect(linuxPath).toBe(path.join('/home/test/.config', 'nullmesh', 'rooms.vault'));
  });

  it('returns empty rooms without creating files when vault does not exist', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullmesh-vault-empty-'));
    const vaultPath = path.join(tmpRoot, 'NullMesh', 'rooms.vault');

    const res = loadRoomVault(createMockSafeStorage(true), vaultPath);
    expect(res).toEqual({ available: true, rooms: [] });
    expect(fs.existsSync(vaultPath)).toBe(false);

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('refuses to write plaintext when OS keychain encryption is unavailable', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullmesh-vault-unavail-'));
    const vaultPath = path.join(tmpRoot, 'NullMesh', 'rooms.vault');
    const unavailable = createMockSafeStorage(false);

    const saveRes = saveRoomVault(
      [
        {
          id: 'r1',
          name: 'Squad HQ',
          passphrase: 'super-secret-passphrase',
          requireTotpOnJoin: false,
          createdAtMs: 1000,
        },
      ],
      unavailable,
      vaultPath
    );

    expect(saveRes.ok).toBe(false);
    expect(fs.existsSync(vaultPath)).toBe(false);
    expect(loadRoomVault(unavailable, vaultPath)).toEqual({ available: false, rooms: [] });

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('encrypts at rest without plaintext leakage, roundtrips cleanly, and scrubs on delete', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullmesh-vault-rw-'));
    const vaultPath = path.join(tmpRoot, 'NullMesh', 'rooms.vault');
    const storage = createMockSafeStorage(true);

    const saveRes = saveRoomVault(
      [
        {
          id: 'squad-1',
          name: 'Squad HQ',
          passphrase: 'amber-falcon-quartz-drift',
          totpSecret: 'JBSWY3DPEHPK3PXP',
          requireTotpOnJoin: true,
          relays: ['wss://nos.lol', 'wss://relay.primal.net'],
          createdAtMs: 1700000000000,
        },
      ],
      storage,
      vaultPath
    );

    expect(saveRes.ok).toBe(true);
    expect(fs.existsSync(vaultPath)).toBe(true);

    const rawOnDisk = fs.readFileSync(vaultPath, 'utf8');
    expect(rawOnDisk).not.toContain('amber-falcon-quartz-drift');
    expect(rawOnDisk).not.toContain('JBSWY3DPEHPK3PXP');
    expect(rawOnDisk).not.toContain('Squad HQ');

    const loaded = loadRoomVault(storage, vaultPath);
    expect(loaded.available).toBe(true);
    expect(loaded.rooms).toEqual(saveRes.rooms);

    const scrubbed = scrubAndDeleteRoomVault(vaultPath);
    expect(scrubbed).toEqual({ scrubbed: true });
    expect(fs.existsSync(vaultPath)).toBe(false);

    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('rejects Linux basic_text fallback so unencrypted secrets are never written', () => {
    const adapter = createPlatformVaultAdapter(
      {
        ...createMockSafeStorage(true),
        getSelectedStorageBackend: () => 'basic_text',
      },
      'linux'
    );
    expect(adapter.isEncryptionAvailable()).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')(
    'persists encrypted vault across independent Windows DPAPI instances without Chromium userData',
    () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nullmesh-dpapi-vault-'));
      const vaultPath = path.join(tmpRoot, 'NullMesh', 'rooms.vault');

      const writer = createWindowsDpapiAdapter();
      const saveRes = saveRoomVault(
        [
          {
            id: 'toxic-1',
            name: 'Toxic',
            passphrase: 'emerald-phoenix-cobalt-9x4k',
            totpSecret: 'JBSWY3DPEHPK3PXP',
            requireTotpOnJoin: true,
            createdAtMs: 1700000000000,
          },
        ],
        writer,
        vaultPath
      );
      expect(saveRes.ok).toBe(true);

      const raw = fs.readFileSync(vaultPath, 'utf8');
      expect(raw).not.toContain('emerald-phoenix-cobalt-9x4k');
      expect(raw).not.toContain('Toxic');

      // Fresh DPAPI adapter simulating a new process launch with new ephemeral userData
      const reader = createWindowsDpapiAdapter();
      const loaded = loadRoomVault(reader, vaultPath);
      expect(loaded.available).toBe(true);
      expect(loaded.rooms).toEqual(saveRes.rooms);

      expect(scrubAndDeleteRoomVault(vaultPath)).toEqual({ scrubbed: true });
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  );
});
