import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface EphemeralRuntimeDirResult {
  dir: string;
  isRamBacked: boolean;
  backingDescription: string;
}

export interface ChromiumSwitchPair {
  flag: string;
  value?: string;
}

/**
 * Resolves and creates a per-session ephemeral runtime directory for Chromium's
 * unavoidable internal runtime handles.
 *
 * - On Linux (Arch / CachyOS): prefers `/dev/shm` (RAM-only tmpfs, mode 0700).
 * - On Windows: uses `NULLMESH_RAM_DIR` if provided (e.g. ImDisk/RAM-disk),
 *   otherwise creates a randomized temp dir that is scrubbed & deleted on exit.
 */
export function createEphemeralRuntimeDir(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): EphemeralRuntimeDirResult {
  const suffix = crypto.randomBytes(8).toString('hex');

  if (env.NULLMESH_RAM_DIR) {
    const customRoot = path.resolve(env.NULLMESH_RAM_DIR);
    if (fs.existsSync(customRoot)) {
      const dir = path.join(customRoot, `nullmesh-${suffix}`);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      return {
        dir,
        isRamBacked: true,
        backingDescription: `RAM-backed directory (${customRoot})`,
      };
    }
  }

  if (platform === 'linux') {
    const shmRoot = '/dev/shm';
    try {
      fs.accessSync(shmRoot, fs.constants.W_OK | fs.constants.X_OK);
      const dir = path.join(shmRoot, `nullmesh-${suffix}`);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      return {
        dir,
        isRamBacked: true,
        backingDescription: '/dev/shm tmpfs (RAM-only)',
      };
    } catch {
      // Fall back to tmpdir only when /dev/shm is unavailable (e.g. restricted container)
    }
  }

  const dir = path.join(os.tmpdir(), `nullmesh-ephemeral-${suffix}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return {
    dir,
    isRamBacked: false,
    backingDescription:
      platform === 'win32'
        ? 'Ephemeral memory partition + scrubbed temp runtime (set NULLMESH_RAM_DIR for RAM disk)'
        : 'Scrubbed temp runtime directory',
  };
}

/**
 * Synchronously scrubs every file inside `dir` (random overwrite + zero pass)
 * before unlinking all files and removing the directory tree.
 */
export function scrubAndRemoveDirSync(targetDir: string): {
  filesScrubbed: number;
  bytesScrubbed: number;
} {
  let filesScrubbed = 0;
  let bytesScrubbed = 0;

  if (!targetDir || !fs.existsSync(targetDir)) {
    return { filesScrubbed, bytesScrubbed };
  }

  const scrubEntry = (entryPath: string): void => {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(entryPath);
    } catch {
      return;
    }

    if (stat.isSymbolicLink()) {
      try {
        fs.unlinkSync(entryPath);
      } catch {
        // ignore
      }
      return;
    }

    if (stat.isDirectory()) {
      let children: string[] = [];
      try {
        children = fs.readdirSync(entryPath);
      } catch {
        children = [];
      }
      for (const child of children) {
        scrubEntry(path.join(entryPath, child));
      }
      try {
        fs.rmdirSync(entryPath);
      } catch {
        // ignore locked handles on Windows if any
      }
      return;
    }

    if (stat.isFile()) {
      const size = stat.size;
      if (size > 0) {
        let fd: number | null = null;
        try {
          fd = fs.openSync(entryPath, 'r+');
          const chunkSize = Math.min(65536, size);
          const randomBuf = crypto.randomBytes(chunkSize);
          const zeroBuf = Buffer.alloc(chunkSize, 0);

          for (let offset = 0; offset < size; offset += chunkSize) {
            const len = Math.min(chunkSize, size - offset);
            fs.writeSync(fd, randomBuf, 0, len, offset);
          }
          fs.fsyncSync(fd);

          for (let offset = 0; offset < size; offset += chunkSize) {
            const len = Math.min(chunkSize, size - offset);
            fs.writeSync(fd, zeroBuf, 0, len, offset);
          }
          fs.fsyncSync(fd);
          bytesScrubbed += size;
        } catch {
          // Best-effort scrub if Chromium still holds an OS lock on shutdown
        } finally {
          if (fd !== null) {
            try {
              fs.closeSync(fd);
            } catch {
              // ignore
            }
          }
        }
      }
      try {
        fs.unlinkSync(entryPath);
        filesScrubbed++;
      } catch {
        // ignore
      }
    }
  };

  scrubEntry(targetDir);
  return { filesScrubbed, bytesScrubbed };
}

/**
 * Returns Chromium command-line switches enforcing zero-disk-cache / zero-crash-dump
 * operation alongside Windows DXGI/WGC + AV1 HW and Linux PipeWire/VAAPI support.
 */
export function getZeroTraceChromiumSwitches(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): ChromiumSwitchPair[] {
  const switches: ChromiumSwitchPair[] = [
    { flag: 'disk-cache-size', value: '0' },
    { flag: 'media-cache-size', value: '0' },
    { flag: 'disable-gpu-shader-disk-cache' },
    { flag: 'disable-application-cache' },
    { flag: 'disable-breakpad' },
    { flag: 'disable-crash-reporter' },
    { flag: 'disable-domain-reliability' },
    { flag: 'disable-background-networking' },
    { flag: 'no-pings' },
    // Unrestricted WebRTC / local audio-video without DRM checks
    { flag: 'autoplay-policy', value: 'no-user-gesture-required' },
  ];

  const enableFeatures: string[] = [];

  if (platform === 'linux') {
    const isWayland =
      env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY);

    if (isWayland) {
      enableFeatures.push('WebRTCPipeWireCapturer', 'UseOzonePlatform');
      switches.push({ flag: 'ozone-platform-hint', value: 'auto' });
    }
    enableFeatures.push('VaapiVideoEncoder', 'VaapiVideoDecoder', 'PlatformHEVCDecoderSupport');
    switches.push({ flag: 'ignore-gpu-blocklist' });
  } else if (platform === 'win32') {
    enableFeatures.push(
      'D3D12VideoEncodeAccelerator',
      'WebRtcAV1HWEncode',
      'MediaFoundationH264CbpEncoding',
      'MediaFoundationAV1Encoding',
      'WebRtcAllowWgcDesktopCapturer',
      'WebRtcAllowWgcZeroHz',
      'PlatformHEVCDecoderSupport'
    );
    switches.push({ flag: 'ignore-gpu-blocklist' });
  }

  if (enableFeatures.length > 0) {
    switches.push({ flag: 'enable-features', value: enableFeatures.join(',') });
  }

  return switches;
}
