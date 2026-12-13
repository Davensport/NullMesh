import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WebContents } from 'electron';
import type { MusicTrackInfo } from '@nullmesh/core';

const execFileAsync = promisify(execFile);

export const MUSIC_SAMPLE_RATE = 48000;
export const MUSIC_CHANNELS = 2;
export const MUSIC_CHUNK_FRAMES = 960; // 20ms @ 48 kHz
export const MUSIC_CHUNK_BYTES = MUSIC_CHUNK_FRAMES * MUSIC_CHANNELS * 4; // 7680 bytes

export interface MusicBotDepsStatus {
  ready: boolean;
  ytDlpPath: string | null;
  ffmpegPath: string | null;
  missing: Array<'yt-dlp' | 'ffmpeg'>;
  canAutoInstall: boolean;
}

export type MusicBotRuntimeEvent =
  | { type: 'track-ended'; playId: number }
  | { type: 'flush' }
  | { type: 'error'; playId: number; message: string };

function searchDirRecursive(dir: string, filename: string, maxDepth: number): string | null {
  if (maxDepth < 0 || !fs.existsSync(dir)) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) {
      return full;
    }
    if (entry.isDirectory() && maxDepth > 0) {
      const found = searchDirRecursive(full, filename, maxDepth - 1);
      if (found) return found;
    }
  }
  return null;
}

const STREAMABLE_AUDIO_FORMAT =
  'bestaudio[ext=webm][protocol^=http]/bestaudio[protocol^=http]/bestaudio/best';

export function findBinary(name: 'yt-dlp' | 'ffmpeg' | 'node'): string | null {
  const exeName = process.platform === 'win32' ? `${name}.exe` : name;

  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(whichCmd, [exeName], {
      encoding: 'utf8',
      timeout: 1500,
      windowsHide: true,
    });
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0 && fs.existsSync(s));
    if (first) return first;
  } catch {
    // Fall back to known package manager locations
  }

  if (process.platform === 'win32') {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const directCandidates = [
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links', exeName),
      path.join(os.homedir(), 'scoop', 'shims', exeName),
      path.join('C:\\ProgramData\\chocolatey\\bin', exeName),
      ...(name === 'node' ? [path.join(programFiles, 'nodejs', 'node.exe')] : []),
    ];
    for (const candidate of directCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }

    if (name !== 'node') {
      const wingetPackages = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
      const foundInPackages = searchDirRecursive(wingetPackages, exeName, 4);
      if (foundInPackages) return foundInPackages;
    }
  } else {
    for (const dir of ['/usr/bin', '/usr/local/bin']) {
      const candidate = path.join(dir, exeName);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return null;
}

function normalizeHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
  }
  return parsed.toString();
}

export class MusicBotManager {
  private ytDlpProc: ChildProcessWithoutNullStreams | null = null;
  private ffmpegProc: ChildProcessWithoutNullStreams | null = null;
  private pacerTimer: NodeJS.Timeout | null = null;
  private pcmQueue: Uint8Array[] = [];
  private partialBuf = Buffer.alloc(0);
  private paused = false;
  private playSeq = 0;
  private ffmpegExited = false;
  private ffmpegExitCode: number | null = null;
  private ffmpegStderr = '';
  private ytDlpStderr = '';
  private chunksEmitted = 0;

  private getJsRuntimeArgs(): string[] {
    const nodePath = findBinary('node');
    return nodePath ? ['--js-runtimes', `node:${nodePath}`] : [];
  }

  checkDependencies(): MusicBotDepsStatus {
    const ytDlpPath = findBinary('yt-dlp');
    const ffmpegPath = findBinary('ffmpeg');
    const missing: Array<'yt-dlp' | 'ffmpeg'> = [];
    if (!ytDlpPath) missing.push('yt-dlp');
    if (!ffmpegPath) missing.push('ffmpeg');
    return {
      ready: missing.length === 0,
      ytDlpPath,
      ffmpegPath,
      missing,
      canAutoInstall: process.platform === 'win32',
    };
  }

  async installDependenciesWindows(): Promise<MusicBotDepsStatus> {
    if (process.platform !== 'win32') {
      return this.checkDependencies();
    }
    const status = this.checkDependencies();
    const pkgMap: Record<'yt-dlp' | 'ffmpeg', string> = {
      'yt-dlp': 'yt-dlp.yt-dlp',
      ffmpeg: 'Gyan.FFmpeg',
    };
    for (const dep of status.missing) {
      await execFileAsync(
        'winget',
        [
          'install',
          '--id',
          pkgMap[dep],
          '-e',
          '--accept-package-agreements',
          '--accept-source-agreements',
        ],
        { timeout: 180000, windowsHide: true }
      ).catch(() => {});
    }
    return this.checkDependencies();
  }

  async resolveTrack(query: string, requestedBy: string): Promise<MusicTrackInfo> {
    const trimmed = query.trim().slice(0, 300);
    if (!trimmed) {
      throw new Error('Please enter a song name or YouTube URL.');
    }

    const ytDlpPath = findBinary('yt-dlp');
    if (!ytDlpPath) {
      throw new Error('yt-dlp is not installed on the music bot host.');
    }

    let target: string;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
      target = normalizeHttpUrl(trimmed);
    } else {
      target = `ytsearch1:${trimmed}`;
    }

    const args = [
      '--no-cache-dir',
      '--no-playlist',
      '--no-warnings',
      '--skip-download',
      '--dump-single-json',
      ...this.getJsRuntimeArgs(),
      '-f',
      STREAMABLE_AUDIO_FORMAT,
      '--',
      target,
    ];

    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        ytDlpPath,
        args,
        { maxBuffer: 8 * 1024 * 1024, timeout: 25000, windowsHide: true },
        (err, out, errOut) => {
          if (err) {
            const msg = (errOut || err.message || 'Failed to resolve YouTube track').trim();
            reject(new Error(msg.slice(0, 220)));
            return;
          }
          resolve(out);
        }
      );
    });

    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    const entries = Array.isArray(parsed.entries)
      ? (parsed.entries as Array<Record<string, unknown>>)
      : null;
    const entry = entries ? entries[0] : parsed;
    if (!entry || typeof entry !== 'object') {
      throw new Error(`No YouTube results found for "${trimmed}".`);
    }

    const resolvedUrlRaw =
      (typeof entry.webpage_url === 'string' && entry.webpage_url) ||
      (typeof entry.original_url === 'string' && entry.original_url) ||
      (typeof entry.url === 'string' && entry.url) ||
      '';
    const safeUrl = normalizeHttpUrl(resolvedUrlRaw);
    const id =
      (typeof entry.id === 'string' && entry.id) ||
      `yt-${Date.now().toString(36)}`;
    const title =
      (typeof entry.title === 'string' && entry.title.trim()) || trimmed;
    const artist =
      (typeof entry.artist === 'string' && entry.artist.trim()) ||
      (typeof entry.uploader === 'string' && entry.uploader.trim()) ||
      (typeof entry.channel === 'string' && entry.channel.trim()) ||
      'YouTube Music';
    const durationSec =
      typeof entry.duration === 'number' && Number.isFinite(entry.duration)
        ? Math.round(entry.duration)
        : null;

    return {
      id,
      title,
      artist,
      durationSec,
      url: safeUrl,
      requestedBy,
    };
  }

  async playTrack(
    url: string,
    webContents: WebContents
  ): Promise<{ ok: boolean; playId: number; error?: string }> {
    const deps = this.checkDependencies();
    if (!deps.ready || !deps.ytDlpPath || !deps.ffmpegPath) {
      return {
        ok: false,
        playId: this.playSeq,
        error: `Missing ${deps.missing.join(' & ')}`,
      };
    }

    let safeUrl: string;
    try {
      safeUrl = normalizeHttpUrl(url);
    } catch (err) {
      return {
        ok: false,
        playId: this.playSeq,
        error: err instanceof Error ? err.message : 'Invalid URL',
      };
    }

    this.stop(webContents);
    const playId = ++this.playSeq;
    this.paused = false;
    this.ffmpegExited = false;
    this.ffmpegExitCode = null;
    this.ffmpegStderr = '';
    this.ytDlpStderr = '';
    this.chunksEmitted = 0;

    const ytDlp = spawn(
      deps.ytDlpPath,
      [
        '--no-cache-dir',
        '--no-playlist',
        '--quiet',
        '--no-warnings',
        ...this.getJsRuntimeArgs(),
        '-f',
        STREAMABLE_AUDIO_FORMAT,
        '-o',
        '-',
        '--',
        safeUrl,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    ) as unknown as ChildProcessWithoutNullStreams;

    const ffmpeg = spawn(
      deps.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        'pipe:0',
        '-vn',
        '-f',
        'f32le',
        '-acodec',
        'pcm_f32le',
        '-ar',
        String(MUSIC_SAMPLE_RATE),
        '-ac',
        String(MUSIC_CHANNELS),
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );

    this.ytDlpProc = ytDlp;
    this.ffmpegProc = ffmpeg;

    // Guard benign EPIPE when stopping or skipping mid-stream
    ytDlp.stdout.on('error', () => {});
    ffmpeg.stdin.on('error', () => {});
    ytDlp.stderr.on('data', (chunk: Buffer) => {
      if (this.playSeq !== playId) return;
      if (this.ytDlpStderr.length < 400) {
        this.ytDlpStderr += chunk.toString('utf8').slice(0, 400 - this.ytDlpStderr.length);
      }
    });
    ffmpeg.stderr.on('data', (chunk: Buffer) => {
      if (this.ffmpegStderr.length < 400) {
        this.ffmpegStderr += chunk.toString('utf8').slice(0, 400 - this.ffmpegStderr.length);
      }
    });

    ytDlp.stdout.pipe(ffmpeg.stdin);

    ffmpeg.stdout.on('data', (chunk: Buffer) => {
      if (this.playSeq !== playId || this.ffmpegProc !== ffmpeg) return;
      const combined =
        this.partialBuf.length > 0 ? Buffer.concat([this.partialBuf, chunk]) : chunk;

      let offset = 0;
      while (offset + MUSIC_CHUNK_BYTES <= combined.length) {
        const slice = Buffer.allocUnsafe(MUSIC_CHUNK_BYTES);
        combined.copy(slice, 0, offset, offset + MUSIC_CHUNK_BYTES);
        this.pcmQueue.push(new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength));
        offset += MUSIC_CHUNK_BYTES;
      }

      this.partialBuf =
        offset < combined.length
          ? Buffer.from(combined.subarray(offset))
          : Buffer.alloc(0);

      if (this.paused || this.pcmQueue.length >= 40) {
        ffmpeg.stdout.pause();
      }
    });

    const markExited = (code: number | null) => {
      if (this.playSeq !== playId) return;
      this.ffmpegExited = true;
      this.ffmpegExitCode = code;
    };

    ffmpeg.once('error', (err) => {
      if (this.playSeq !== playId) return;
      this.ffmpegStderr = err.message;
      markExited(1);
    });
    ffmpeg.once('close', (code) => {
      markExited(code);
    });

    // Drift-compensated 20ms real-time pacer
    const stepNs = 20_000_000n;
    let nextTickNs = process.hrtime.bigint();

    const tick = () => {
      if (this.playSeq !== playId) return;
      if (webContents.isDestroyed()) {
        this.stop();
        return;
      }

      if (!this.paused) {
        if (this.pcmQueue.length > 0) {
          const chunk = this.pcmQueue.shift()!;
          this.chunksEmitted++;
          webContents.send('nullmesh:music-pcm', chunk);
          if (this.ffmpegProc && this.pcmQueue.length < 20) {
            this.ffmpegProc.stdout.resume();
          }
        } else if (this.ffmpegExited) {
          const ytErrLine = this.ytDlpStderr
            .split(/\r?\n/)
            .find((l) => /ERROR:/i.test(l))
            ?.trim();
          this.sendRuntimeEvent(
            webContents,
            this.ffmpegExitCode && this.ffmpegExitCode !== 0 && this.chunksEmitted === 0
              ? {
                  type: 'error',
                  playId,
                  message:
                    ytErrLine ||
                    this.ffmpegStderr.trim() ||
                    `Audio pipeline exited with code ${this.ffmpegExitCode}`,
                }
              : { type: 'track-ended', playId }
          );
          this.cleanupProcesses();
          return;
        }
      }

      nextTickNs += stepNs;
      const nowNs = process.hrtime.bigint();
      if (nowNs - nextTickNs > 100_000_000n) {
        nextTickNs = nowNs;
      }
      const delayMs = Math.max(0, Number(nextTickNs - nowNs) / 1_000_000);
      this.pacerTimer = setTimeout(tick, delayMs);
    };

    this.pacerTimer = setTimeout(tick, 20);
    return { ok: true, playId };
  }

  setPaused(paused: boolean, webContents?: WebContents): void {
    this.paused = paused;
    if (this.ffmpegProc) {
      if (paused) {
        this.ffmpegProc.stdout.pause();
      } else if (this.pcmQueue.length < 40) {
        this.ffmpegProc.stdout.resume();
      }
    }
    if (paused && webContents && !webContents.isDestroyed()) {
      this.sendRuntimeEvent(webContents, { type: 'flush' });
    }
  }

  stop(webContents?: WebContents): void {
    this.playSeq++;
    this.cleanupProcesses();
    this.pcmQueue = [];
    this.partialBuf = Buffer.alloc(0);
    this.paused = false;
    this.ffmpegExited = false;
    this.ffmpegExitCode = null;
    this.ffmpegStderr = '';
    this.ytDlpStderr = '';
    this.chunksEmitted = 0;
    if (webContents && !webContents.isDestroyed()) {
      this.sendRuntimeEvent(webContents, { type: 'flush' });
    }
  }

  private sendRuntimeEvent(webContents: WebContents, event: MusicBotRuntimeEvent): void {
    if (!webContents.isDestroyed()) {
      webContents.send('nullmesh:music-event', event);
    }
  }

  private cleanupProcesses(): void {
    if (this.pacerTimer) {
      clearTimeout(this.pacerTimer);
      this.pacerTimer = null;
    }
    if (this.ytDlpProc) {
      try {
        this.ytDlpProc.stdout.unpipe();
        this.ytDlpProc.kill('SIGKILL');
      } catch {
        // ignore
      }
      this.ytDlpProc = null;
    }
    if (this.ffmpegProc) {
      try {
        this.ffmpegProc.kill('SIGKILL');
      } catch {
        // ignore
      }
      this.ffmpegProc = null;
    }
  }
}
