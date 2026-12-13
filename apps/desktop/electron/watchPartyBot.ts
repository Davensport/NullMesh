import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import type { WatchPartyMediaItem } from '@nullmesh/core';
import { findBinary } from './musicBot.js';

export interface WatchPartyStreamResult {
  ok: boolean;
  playId: number;
  streamUrl?: string;
  error?: string;
}

const STREAMABLE_VIDEO_FORMAT =
  'bestvideo[height<=1080][fps<=60][protocol^=http]+bestaudio[protocol^=http]/best[height<=1080][protocol^=http]/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best';

function normalizeHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
  }
  return parsed.toString();
}

function getDomainLabel(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, '') || 'Web Media';
  } catch {
    return 'Web Media';
  }
}

export class WatchPartyBotManager {
  private server: http.Server | null = null;
  private serverPort = 0;
  private readonly sessionToken = crypto.randomBytes(32).toString('hex');
  private playSeq = 0;
  private activeStream: { playId: number; url: string } | null = null;
  private ytDlpProc: ChildProcessWithoutNullStreams | null = null;
  private ffmpegProc: ChildProcessWithoutNullStreams | null = null;

  private getJsRuntimeArgs(): string[] {
    const nodePath = findBinary('node');
    return nodePath ? ['--js-runtimes', `node:${nodePath}`] : [];
  }

  private killActiveProcesses(): void {
    if (this.ytDlpProc) {
      try {
        this.ytDlpProc.stdout.unpipe();
        this.ytDlpProc.kill();
      } catch {
        // ignore
      }
      this.ytDlpProc = null;
    }
    if (this.ffmpegProc) {
      try {
        this.ffmpegProc.stdout.unpipe();
        this.ffmpegProc.kill();
      } catch {
        // ignore
      }
      this.ffmpegProc = null;
    }
  }

  private async ensureServer(): Promise<number> {
    if (this.server && this.serverPort > 0) {
      return this.serverPort;
    }

    const srv = http.createServer((req, res) => {
      const reqUrl = req.url ?? '/';
      const active = this.activeStream;
      const expectedPath = active ? `/${this.sessionToken}/stream/${active.playId}.mp4` : null;

      if (!active || !expectedPath || reqUrl !== expectedPath) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Cache-Control': 'no-store',
          'Accept-Ranges': 'none',
          'Access-Control-Allow-Origin': '*',
        });
        res.end();
        return;
      }

      if (req.method !== 'GET') {
        res.writeHead(405);
        res.end('Method Not Allowed');
        return;
      }

      const ytDlpPath = findBinary('yt-dlp');
      const ffmpegPath = findBinary('ffmpeg');
      if (!ytDlpPath || !ffmpegPath) {
        res.writeHead(503);
        res.end('Missing yt-dlp or ffmpeg');
        return;
      }

      this.killActiveProcesses();

      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'none',
        'Access-Control-Allow-Origin': '*',
      });

      const ytDlp = spawn(
        ytDlpPath,
        [
          '--no-part',
          '--no-cache-dir',
          '--no-playlist',
          '--quiet',
          '--no-warnings',
          ...this.getJsRuntimeArgs(),
          '-f',
          STREAMABLE_VIDEO_FORMAT,
          '-o',
          '-',
          '--',
          active.url,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      ) as unknown as ChildProcessWithoutNullStreams;

      const ffmpeg = spawn(
        ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          'pipe:0',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-tune',
          'zerolatency',
          '-pix_fmt',
          'yuv420p',
          '-vf',
          "scale='min(1280,iw)':-2",
          '-r',
          '30',
          '-g',
          '60',
          '-b:v',
          '3500k',
          '-maxrate',
          '4500k',
          '-bufsize',
          '7000k',
          '-c:a',
          'aac',
          '-b:a',
          '160k',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-f',
          'mp4',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof',
          'pipe:1',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
      ) as unknown as ChildProcessWithoutNullStreams;

      this.ytDlpProc = ytDlp;
      this.ffmpegProc = ffmpeg;

      ytDlp.stdout.pipe(ffmpeg.stdin);
      ffmpeg.stdout.pipe(res);

      ytDlp.stdout.on('error', () => {});
      ytDlp.stderr.on('data', () => {});
      ffmpeg.stdin.on('error', () => {});
      ffmpeg.stdout.on('error', () => {});
      ffmpeg.stderr.on('data', () => {});

      const cleanupCurrent = () => {
        if (this.ytDlpProc === ytDlp) {
          this.ytDlpProc = null;
        }
        if (this.ffmpegProc === ffmpeg) {
          this.ffmpegProc = null;
        }
        try {
          ytDlp.kill();
        } catch {
          // ignore
        }
        try {
          ffmpeg.kill();
        } catch {
          // ignore
        }
        if (!res.writableEnded) {
          res.end();
        }
      };

      req.on('close', cleanupCurrent);
      res.on('close', cleanupCurrent);
      ytDlp.on('error', cleanupCurrent);
      ffmpeg.on('error', cleanupCurrent);
      ffmpeg.on('close', cleanupCurrent);
      ytDlp.on('close', () => {
        try {
          ffmpeg.stdin.end();
        } catch {
          // ignore
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.serverPort = addr.port;
        }
        this.server = srv;
        resolve();
      });
    });

    return this.serverPort;
  }

  private execYtDlpJson(ytDlpPath: string, args: string[]): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      execFile(
        ytDlpPath,
        args,
        { maxBuffer: 10 * 1024 * 1024, timeout: 30_000, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) {
            const msg = (stderr || err.message || 'Failed to resolve media link').trim();
            reject(new Error(msg.slice(0, 240)));
            return;
          }
          resolve(stdout);
        }
      );
    });
  }

  async resolveMedia(query: string, requestedBy: string): Promise<WatchPartyMediaItem> {
    const trimmed = query.trim().slice(0, 500);
    if (!trimmed) {
      throw new Error('Please paste a video/media link or search query.');
    }

    const ytDlpPath = findBinary('yt-dlp');
    if (!ytDlpPath) {
      throw new Error('yt-dlp is not installed on the Watch Party host.');
    }

    const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
    const target = hasScheme ? normalizeHttpUrl(trimmed) : `ytsearch1:${trimmed}`;

    const baseArgs = [
      '--no-cache-dir',
      '--no-playlist',
      '--no-warnings',
      '--skip-download',
      '--dump-single-json',
      ...this.getJsRuntimeArgs(),
    ];

    let stdout: string;
    try {
      stdout = await this.execYtDlpJson(ytDlpPath, [
        ...baseArgs,
        '-f',
        STREAMABLE_VIDEO_FORMAT,
        '--',
        target,
      ]);
    } catch {
      // Retry without -f selector for generic web pages or raw direct video URLs
      stdout = await this.execYtDlpJson(ytDlpPath, [...baseArgs, '--', target]);
    }

    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    const entries = Array.isArray(parsed.entries)
      ? (parsed.entries as Array<Record<string, unknown>>)
      : null;
    const entry = entries ? entries[0] : parsed;
    if (!entry || typeof entry !== 'object') {
      throw new Error(`No playable media found at "${trimmed}".`);
    }

    const rawUrl =
      (typeof entry.webpage_url === 'string' && entry.webpage_url) ||
      (typeof entry.original_url === 'string' && entry.original_url) ||
      (typeof entry.url === 'string' && entry.url) ||
      (hasScheme ? target : '');
    const safeUrl = normalizeHttpUrl(rawUrl);

    const id =
      (typeof entry.id === 'string' && entry.id) || `wp-${Date.now().toString(36)}`;
    const title =
      (typeof entry.title === 'string' && entry.title.trim()) ||
      getDomainLabel(safeUrl) ||
      trimmed;
    const sourceSite =
      (typeof entry.extractor_key === 'string' && entry.extractor_key.trim()) ||
      (typeof entry.uploader === 'string' && entry.uploader.trim()) ||
      getDomainLabel(safeUrl);
    const isLive = Boolean(entry.is_live);
    const durationSec =
      !isLive && typeof entry.duration === 'number' && Number.isFinite(entry.duration)
        ? Math.round(entry.duration)
        : null;

    return {
      id,
      title,
      sourceSite,
      durationSec,
      isLive,
      url: safeUrl,
      requestedBy,
    };
  }

  async startStream(url: string): Promise<WatchPartyStreamResult> {
    const ytDlpPath = findBinary('yt-dlp');
    const ffmpegPath = findBinary('ffmpeg');
    if (!ytDlpPath || !ffmpegPath) {
      const missing: string[] = [];
      if (!ytDlpPath) missing.push('yt-dlp');
      if (!ffmpegPath) missing.push('ffmpeg');
      return {
        ok: false,
        playId: this.playSeq,
        error: `Missing ${missing.join(' & ')}`,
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

    this.stop();
    const playId = ++this.playSeq;
    const port = await this.ensureServer();
    this.activeStream = { playId, url: safeUrl };

    return {
      ok: true,
      playId,
      streamUrl: `http://127.0.0.1:${port}/${this.sessionToken}/stream/${playId}.mp4`,
    };
  }

  stop(): void {
    this.playSeq++;
    this.activeStream = null;
    this.killActiveProcesses();
  }

  destroy(): void {
    this.stop();
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // ignore
      }
      this.server = null;
      this.serverPort = 0;
    }
  }
}
