import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { WebContents } from 'electron';

export const LOOPBACK_SAMPLE_RATE = 48000;
export const LOOPBACK_CHANNELS = 2;
export const LOOPBACK_CHUNK_FRAMES = 960; // 20ms @ 48 kHz (matches Opus 20ms frame)
export const LOOPBACK_CHUNK_BYTES = LOOPBACK_CHUNK_FRAMES * LOOPBACK_CHANNELS * 4; // 7680 bytes

export interface LoopbackStartResult {
  active: boolean;
  backend: string;
  error?: string;
}

/**
 * Manages the OS-level system audio loopback capture helper strictly in RAM:
 *  - Windows: spawns `wasapi-loopback.exe --exclude-pid <pid>` (3-tier WASAPI
 *    Process Loopback -> Endpoint Autoconvert -> MixFormat resampler)
 *  - Linux (Arch/CachyOS): spawns `pw-cat` (PipeWire) or `parec` (PulseAudio monitor)
 */
export class NativeAudioLoopbackManager {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private activeBackend: string | null = null;
  private partialBuf = Buffer.alloc(0);

  isRunning(): boolean {
    return this.proc !== null;
  }

  async start(webContents: WebContents): Promise<LoopbackStartResult> {
    this.stop();

    if (process.platform === 'win32') {
      return this.startWindowsHelper(webContents);
    }
    if (process.platform === 'linux') {
      return this.startLinuxHelper(webContents);
    }
    return {
      active: false,
      backend: 'unsupported',
      error: `Native loopback helper unsupported on ${process.platform}`,
    };
  }

  private async startWindowsHelper(webContents: WebContents): Promise<LoopbackStartResult> {
    const exePath = path.join(__dirname, 'wasapi-loopback.exe');
    if (!fs.existsSync(exePath)) {
      return {
        active: false,
        backend: 'wasapi-missing',
        error: `Missing ${exePath}; rebuild desktop app`,
      };
    }

    const child = spawn(exePath, ['--exclude-pid', String(process.pid)], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    return this.attachChild(child, webContents, 'wasapi');
  }

  private async startLinuxHelper(webContents: WebContents): Promise<LoopbackStartResult> {
    const tryLinuxCandidate = (
      cmd: string,
      args: string[],
      label: string,
      acceptAliveWithoutBytes: boolean
    ) =>
      new Promise<LoopbackStartResult>((resolve) => {
        let settled = false;
        let stderrText = '';
        const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });

        const cleanupTimerAndReject = (errMsg: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          resolve({ active: false, backend: label, error: errMsg });
        };

        const timer = setTimeout(() => {
          if (settled) return;
          if (
            acceptAliveWithoutBytes &&
            child.exitCode === null &&
            !/error|failed|invalid|unrecognized|unknown/i.test(stderrText)
          ) {
            settled = true;
            this.proc = child;
            this.activeBackend = label;
            this.partialBuf = Buffer.alloc(0);
            this.wireStdout(child, webContents);
            child.once('exit', () => {
              if (this.proc === child) {
                this.proc = null;
                this.partialBuf = Buffer.alloc(0);
              }
            });
            resolve({ active: true, backend: label });
            return;
          }
          cleanupTimerAndReject(stderrText.trim() || 'No PCM output received within 1800ms');
        }, 1800);

        child.stderr.on('data', (chunk: Buffer) => {
          if (stderrText.length < 512) {
            stderrText += chunk.toString('utf8').slice(0, 512 - stderrText.length);
          }
        });

        const onFirstStdout = (firstChunk: Buffer) => {
          if (settled || firstChunk.length === 0) return;
          settled = true;
          clearTimeout(timer);
          child.stdout.removeListener('data', onFirstStdout);
          this.proc = child;
          this.activeBackend = label;
          this.partialBuf = Buffer.alloc(0);
          this.pushPcmChunk(firstChunk, child, webContents);
          this.wireStdout(child, webContents);
          child.once('exit', () => {
            if (this.proc === child) {
              this.proc = null;
              this.partialBuf = Buffer.alloc(0);
            }
          });
          resolve({ active: true, backend: label });
        };

        child.stdout.on('data', onFirstStdout);
        child.once('error', (err) => cleanupTimerAndReject(err.message));
        child.once('exit', (code) => {
          if (!settled) {
            cleanupTimerAndReject(
              stderrText.trim() || `${cmd} exited early with code ${code ?? -1}`
            );
          }
        });
      });

    // Candidate 1: PulseAudio monitor via pipewire-pulse (streams immediately even when idle)
    const parecRes = await tryLinuxCandidate(
      'parec',
      [
        '--raw',
        '--rate=48000',
        '--channels=2',
        '--format=float32le',
        '--latency-msec=20',
        '-d',
        '@DEFAULT_MONITOR@',
      ],
      'pulse-parec',
      false
    );
    if (parecRes.active) return parecRes;

    // Candidate 2: Native PipeWire pw-cat capturing default sink monitor
    const pwRes = await tryLinuxCandidate(
      'pw-cat',
      [
        '--record',
        '--raw',
        '--rate',
        String(LOOPBACK_SAMPLE_RATE),
        '--channels',
        String(LOOPBACK_CHANNELS),
        '--format',
        'f32',
        '--latency',
        '20ms',
        '-P',
        '{ stream.capture.sink = true }',
        '-',
      ],
      'pipewire-pw-cat',
      true
    );
    if (pwRes.active) return pwRes;

    return {
      active: false,
      backend: 'linux-loopback',
      error: `parec: ${parecRes.error ?? 'failed'}; pw-cat: ${pwRes.error ?? 'failed'}`,
    };
  }

  private attachChild(
    child: ChildProcessWithoutNullStreams,
    webContents: WebContents,
    fallbackLabel: string
  ): Promise<LoopbackStartResult> {
    this.proc = child;
    this.partialBuf = Buffer.alloc(0);

    return new Promise((resolve) => {
      let settled = false;
      let stderrText = '';

      const finish = (res: LoopbackStartResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (!res.active) {
          this.stop();
        }
        resolve(res);
      };

      const timeout = setTimeout(() => {
        finish({
          active: false,
          backend: fallbackLabel,
          error: stderrText.trim() || 'Timed out waiting for WASAPI loopback helper',
        });
      }, 3000);

      child.stderr.on('data', (chunk: Buffer) => {
        stderrText += chunk.toString('utf8');
        const lines = stderrText.split(/\r?\n/);
        for (const line of lines) {
          if (line.startsWith('READY:')) {
            const tier = line.slice('READY:'.length).trim() || fallbackLabel;
            this.activeBackend = tier;
            finish({ active: true, backend: tier });
            return;
          }
          if (line.startsWith('ERROR:')) {
            finish({
              active: false,
              backend: fallbackLabel,
              error: line.slice('ERROR:'.length).trim(),
            });
            return;
          }
        }
      });

      this.wireStdout(child, webContents);

      child.once('error', (err) => {
        finish({ active: false, backend: fallbackLabel, error: err.message });
      });

      child.once('exit', (code) => {
        if (this.proc === child) {
          this.proc = null;
          this.partialBuf = Buffer.alloc(0);
        }
        if (!settled) {
          finish({
            active: false,
            backend: fallbackLabel,
            error: stderrText.trim() || `Helper exited with code ${code ?? -1}`,
          });
        }
      });
    });
  }

  private pushPcmChunk(
    chunk: Buffer,
    child: ChildProcessWithoutNullStreams,
    webContents: WebContents
  ): void {
    if (webContents.isDestroyed() || this.proc !== child) return;

    const combined =
      this.partialBuf.length > 0 ? Buffer.concat([this.partialBuf, chunk]) : chunk;

    let offset = 0;
    while (offset + LOOPBACK_CHUNK_BYTES <= combined.length) {
      const frame = new Uint8Array(
        combined.buffer,
        combined.byteOffset + offset,
        LOOPBACK_CHUNK_BYTES
      );
      // Copy out exact 7680B slice so IPC transfer never shares pooled Buffer slab
      const owned = new Uint8Array(LOOPBACK_CHUNK_BYTES);
      owned.set(frame);
      webContents.send('nullmesh:loopback-pcm', owned);
      offset += LOOPBACK_CHUNK_BYTES;
    }

    this.partialBuf =
      offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
  }

  private wireStdout(child: ChildProcessWithoutNullStreams, webContents: WebContents): void {
    child.stdout.on('data', (chunk: Buffer) => {
      this.pushPcmChunk(chunk, child, webContents);
    });
  }

  stop(): void {
    const child = this.proc;
    this.proc = null;
    this.activeBackend = null;
    if (this.partialBuf.length > 0) {
      this.partialBuf.fill(0);
      this.partialBuf = Buffer.alloc(0);
    }
    if (child) {
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }

  getBackend(): string | null {
    return this.activeBackend;
  }
}
