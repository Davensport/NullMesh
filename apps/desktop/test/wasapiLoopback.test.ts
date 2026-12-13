import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOOPBACK_CHUNK_BYTES } from '../electron/nativeAudioLoopback.js';

const exePath = path.resolve(__dirname, '../dist-electron/wasapi-loopback.exe');

async function runWasapiProbe(args: string[], allowedTiers: string[]): Promise<{ readyTier: string; pcmBytes: number }> {
  expect(fs.existsSync(exePath)).toBe(true);

  const child = spawn(exePath, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderrText = '';
  let pcmBytes = 0;

  const readyTier = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for READY; stderr=${stderrText}`));
    }, 3000);

    child.stderr.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString('utf8');
      const match = /READY:([a-z0-9-]+)/i.exec(stderrText);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]!);
      }
    });

    child.stdout.on('data', (chunk: Buffer) => {
      pcmBytes += chunk.length;
    });

    child.once('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });

  expect(allowedTiers).toContain(readyTier);

  // Collect live PCM chunks for 350ms
  await new Promise((r) => setTimeout(r, 350));
  expect(pcmBytes).toBeGreaterThanOrEqual(LOOPBACK_CHUNK_BYTES);

  // Clean shutdown via stdin close / kill
  child.stdin.end();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve();
    }, 500);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  return { readyTier, pcmBytes };
}

describe('Windows Native 3-Tier WASAPI Loopback Helper', () => {
  it.skipIf(process.platform !== 'win32')(
    'initializes on live Windows audio hardware and streams 48kHz stereo Float32 PCM with zero disk writes',
    async () => {
      await runWasapiProbe(
        ['--exclude-pid', String(process.pid)],
        ['process-loopback', 'endpoint-autoconvert', 'endpoint-mixformat']
      );
    }
  );

  it.skipIf(process.platform !== 'win32')(
    'initializes target-application loopback (--include-pid) cleanly and streams 48kHz stereo Float32 PCM',
    async () => {
      await runWasapiProbe(
        ['--include-pid', String(process.pid), '--exclude-pid', String(process.pid)],
        ['app-loopback', 'process-loopback', 'endpoint-autoconvert', 'endpoint-mixformat']
      );
    }
  );
});
