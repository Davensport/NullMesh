import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WebContents } from 'electron';
import {
  listPipeWireAudioApps,
  planPipeWireExclusionLinks,
  type PipeWireAudioApp,
  type PipeWireIncludeFilter,
} from './pipewireExclusion.js';

const execFileAsync = promisify(execFile);

export const LOOPBACK_SAMPLE_RATE = 48000;
export const LOOPBACK_CHANNELS = 2;
export const LOOPBACK_CHUNK_FRAMES = 960; // 20ms @ 48 kHz (matches Opus 20ms frame)
export const LOOPBACK_CHUNK_BYTES = LOOPBACK_CHUNK_FRAMES * LOOPBACK_CHANNELS * 4; // 7680 bytes

export interface LoopbackStartOptions {
  streamKey?: string;
  sourceId?: string | null;
  sourceKind?: 'screen' | 'window';
  sourceName?: string | null;
  appAudioName?: string | null;
  appAudioPid?: number | null;
}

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
  private linuxNullSinkModuleId: string | null = null;
  private linuxNullSinkName: string | null = null;
  private linuxSyncTimer: NodeJS.Timeout | null = null;

  constructor(private readonly streamKey?: string) {}

  isRunning(): boolean {
    return this.proc !== null;
  }

  async start(
    webContents: WebContents,
    getExcludedPids?: () => Set<number>,
    options?: LoopbackStartOptions
  ): Promise<LoopbackStartResult> {
    this.stop();

    if (process.platform === 'win32') {
      return this.startWindowsHelper(webContents, options);
    }
    if (process.platform === 'linux') {
      return this.startLinuxHelper(webContents, getExcludedPids, options);
    }
    return {
      active: false,
      backend: 'unsupported',
      error: `Native loopback helper unsupported on ${process.platform}`,
    };
  }

  async listLinuxAudioApps(getExcludedPids?: () => Set<number>): Promise<PipeWireAudioApp[]> {
    if (process.platform !== 'linux') return [];
    try {
      const { stdout } = await execFileAsync('pw-dump', [], {
        maxBuffer: 16 * 1024 * 1024,
        timeout: 2000,
      });
      const dump = JSON.parse(stdout) as unknown;
      return listPipeWireAudioApps(dump, this.collectLinuxExcludedPids(getExcludedPids));
    } catch {
      return [];
    }
  }

  private collectLinuxExcludedPids(getExcludedPids?: () => Set<number>): Set<number> {
    const excluded = new Set<number>([process.pid]);
    if (getExcludedPids) {
      for (const pid of getExcludedPids()) {
        if (Number.isInteger(pid) && pid > 0) excluded.add(pid);
      }
    }
    // Walk /proc to include any Electron helper / Chromium child PIDs
    try {
      const parentOf = new Map<number, number>();
      for (const entry of fs.readdirSync('/proc')) {
        const pid = Number(entry);
        if (!Number.isInteger(pid) || pid <= 0) continue;
        try {
          const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
          const rparen = stat.lastIndexOf(')');
          if (rparen === -1) continue;
          const rest = stat.slice(rparen + 2).split(' ');
          const ppid = Number(rest[1]);
          if (Number.isInteger(ppid) && ppid > 0) {
            parentOf.set(pid, ppid);
          }
        } catch {
          // Process may have exited mid-scan
        }
      }
      let added = true;
      while (added) {
        added = false;
        for (const [pid, ppid] of parentOf) {
          if (!excluded.has(pid) && excluded.has(ppid)) {
            excluded.add(pid);
            added = true;
          }
        }
      }
    } catch {
      // Ignore if /proc unavailable
    }
    return excluded;
  }

  private async startWindowsHelper(
    webContents: WebContents,
    options?: LoopbackStartOptions
  ): Promise<LoopbackStartResult> {
    const exePath = path.join(__dirname, 'wasapi-loopback.exe');
    if (!fs.existsSync(exePath)) {
      return {
        active: false,
        backend: 'wasapi-missing',
        error: `Missing ${exePath}; rebuild desktop app`,
      };
    }

    const args = ['--exclude-pid', String(process.pid)];
    if (options?.sourceKind === 'window' && options.sourceId) {
      const hwndMatch = /^window:(\d+):/.exec(options.sourceId);
      if (hwndMatch?.[1]) {
        args.push('--include-hwnd', hwndMatch[1]);
      }
    }

    const child = spawn(exePath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    return this.attachChild(child, webContents, 'wasapi');
  }

  private async startLinuxHelper(
    webContents: WebContents,
    getExcludedPids?: () => Set<number>,
    options?: LoopbackStartOptions
  ): Promise<LoopbackStartResult> {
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

    // Candidate 0: Ephemeral PipeWire capture mix excluding NullMesh's own playback
    const excludedRes = await this.startLinuxExcludedPipeWire(
      webContents,
      tryLinuxCandidate,
      getExcludedPids,
      options
    );
    if (excludedRes.active) return excludedRes;

    // Candidate 1: PulseAudio monitor via pipewire-pulse (streams immediately even when idle)
    const parecRes = await tryLinuxCandidate(
      'parec',
      [
        '--raw',
        '--rate=48000',
        '--channels=2',
        '--format=float32le',
        '--latency-msec=60',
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
        '60ms',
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
      error: `excluded: ${excludedRes.error ?? 'failed'}; parec: ${parecRes.error ?? 'failed'}; pw-cat: ${pwRes.error ?? 'failed'}`,
    };
  }

  private async startLinuxExcludedPipeWire(
    webContents: WebContents,
    tryLinuxCandidate: (
      cmd: string,
      args: string[],
      label: string,
      acceptAliveWithoutBytes: boolean
    ) => Promise<LoopbackStartResult>,
    getExcludedPids?: () => Set<number>,
    options?: LoopbackStartOptions
  ): Promise<LoopbackStartResult> {
    const safeKeySuffix = this.streamKey
      ? `_${this.streamKey.replace(/[^a-zA-Z0-9_]/g, '_')}`
      : '';
    const sinkName = `nullmesh_cap_${process.pid}${safeKeySuffix}`;
    let moduleId: string | null = null;
    const unloadModule = async (id: string | null) => {
      if (!id) return;
      await execFileAsync('pactl', ['unload-module', id], { timeout: 1500 }).catch(() => {});
    };

    const hasExplicitAppFilter = Boolean(options?.appAudioPid || options?.appAudioName);
    let activeFilter: PipeWireIncludeFilter | null = null;
    if (options?.sourceKind === 'window') {
      if (hasExplicitAppFilter) {
        activeFilter = {
          pid: options?.appAudioPid ?? undefined,
          appName: options?.appAudioName ?? undefined,
        };
      } else if (options?.sourceName) {
        activeFilter = { appName: options.sourceName };
      }
    }

    const backendLabel = activeFilter ? 'pipewire-app-parec' : 'pipewire-excluded-parec';

    try {
      // Load null-sink without forced rate=48000 and with priority.driver=0 so the
      // hardware DAC remains master clock and PipeWire doesn't stutter game audio.
      let loadStdout = '';
      try {
        const res = await execFileAsync(
          'pactl',
          [
            'load-module',
            'module-null-sink',
            `sink_name=${sinkName}`,
            'channels=2',
            'channel_map=front-left,front-right',
            'sink_properties=device.description=NullMesh_Capture_Mix priority.driver=0',
          ],
          { timeout: 2000 }
        );
        loadStdout = res.stdout;
      } catch {
        const fallbackRes = await execFileAsync(
          'pactl',
          [
            'load-module',
            'module-null-sink',
            `sink_name=${sinkName}`,
            'channels=2',
            'channel_map=front-left,front-right',
            'sink_properties=device.description=NullMesh_Capture_Mix',
          ],
          { timeout: 2000 }
        );
        loadStdout = fallbackRes.stdout;
      }

      moduleId = loadStdout.trim();
      if (!moduleId) {
        return { active: false, backend: backendLabel, error: 'Empty module id' };
      }

      const syncLinks = async (isInitial: boolean) => {
        const { stdout: dumpRaw } = await execFileAsync('pw-dump', [], {
          maxBuffer: 16 * 1024 * 1024,
          timeout: 2000,
        });
        const dump = JSON.parse(dumpRaw) as unknown;
        const excluded = this.collectLinuxExcludedPids(getExcludedPids);
        let plan = planPipeWireExclusionLinks(dump, sinkName, excluded, activeFilter);
        if (!plan.captureSinkFound) return;

        // If an inferred window-title filter matched 0 apps on initial scan,
        // fall back cleanly to capturing all non-NullMesh desktop apps.
        if (isInitial && activeFilter && !hasExplicitAppFilter && plan.includedNodes === 0) {
          activeFilter = null;
          plan = planPipeWireExclusionLinks(dump, sinkName, excluded, null);
        }

        for (const link of plan.linksToCreate) {
          await execFileAsync(
            'pw-link',
            [String(link.outputPortId), String(link.inputPortId)],
            { timeout: 1000 }
          ).catch(() => {});
        }
      };

      await syncLinks(true);

      const res = await tryLinuxCandidate(
        'parec',
        [
          '--raw',
          '--rate=48000',
          '--channels=2',
          '--format=float32le',
          '--latency-msec=60',
          '-d',
          `${sinkName}.monitor`,
        ],
        activeFilter ? 'pipewire-app-parec' : 'pipewire-excluded-parec',
        false
      );
      if (!res.active) {
        await unloadModule(moduleId);
        return res;
      }

      this.linuxNullSinkModuleId = moduleId;
      this.linuxNullSinkName = sinkName;
      void syncLinks(false).catch(() => {});
      this.linuxSyncTimer = setInterval(() => {
        if (this.linuxNullSinkName !== sinkName) return;
        void syncLinks(false).catch(() => {});
      }, 4000);
      return res;
    } catch (err) {
      await unloadModule(moduleId);
      return {
        active: false,
        backend: backendLabel,
        error: err instanceof Error ? err.message : String(err),
      };
    }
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
      if (this.streamKey) {
        webContents.send('nullmesh:loopback-pcm-stream', {
          streamKey: this.streamKey,
          pcm: owned,
        });
      } else {
        webContents.send('nullmesh:loopback-pcm', owned);
      }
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
    if (this.linuxSyncTimer) {
      clearInterval(this.linuxSyncTimer);
      this.linuxSyncTimer = null;
    }
    const modId = this.linuxNullSinkModuleId;
    this.linuxNullSinkModuleId = null;
    this.linuxNullSinkName = null;
    if (modId) {
      try {
        execFileSync('pactl', ['unload-module', modId], { timeout: 1500 });
      } catch {
        // ignore
      }
    }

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
