import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import type { WatchPartyMediaItem } from '@nullmesh/core';
import { findBinary } from './musicBot.js';
import {
  buildFfmpegHeaderArgs,
  classifyMediaUrl,
  extractUrlFromInput,
  sanitizePlaybackHeaders,
  scrapeIframeMedia,
  type BrowserSnifferFn,
  type ElectronRuntimeLike,
  type IframeScrapeOptions,
  type ScrapedMediaCandidate,
  type ScrapedMediaKind,
} from './iframeScraper.js';
import type { WatchBrowserManagerLike } from './watchBrowserCapture.js';

export interface WatchPartyStreamResult {
  ok: boolean;
  playId: number;
  mode?: 'mp4-stream' | 'browser-window';
  streamUrl?: string;
  captureSourceId?: string;
  captureSourceName?: string;
  browserName?: string;
  error?: string;
}

export interface WatchResolveOptions extends IframeScrapeOptions {
  forceScrape?: boolean;
  forceBrowser?: boolean;
  allowBrowserFallback?: boolean;
  isolatedProfile?: boolean;
}

export interface WatchPartyCandidatePreview {
  id: string;
  url: string;
  kind: ScrapedMediaKind;
  label: string;
  score: number;
  source: ScrapedMediaCandidate['source'];
  iframeChain: string[];
}

export interface WatchPartyScrapePreview {
  pageUrl: string;
  pageTitle: string;
  usedBrowser: boolean;
  iframesVisited: string[];
  captchaDetected?: boolean;
  error?: string;
  candidates: WatchPartyCandidatePreview[];
}

export interface WatchPartyBotManagerOptions {
  electron?: ElectronRuntimeLike;
  browserSniffer?: BrowserSnifferFn;
  watchBrowser?: WatchBrowserManagerLike;
}

interface ResolvedStreamPlan {
  mode: 'yt-dlp' | 'ffmpeg-direct' | 'browser-window';
  mediaUrl: string;
  headers: Record<string, string>;
  sourcePageUrl?: string;
  title?: string;
  isolatedProfile?: boolean;
}

interface StoredPreviewEntry {
  candidate: ScrapedMediaCandidate;
  pageTitle: string;
  sourcePageUrl: string;
}

const MAX_PLAN_CACHE = 40;

const STREAMABLE_VIDEO_FORMAT =
  'bestvideo[height<=1080][fps<=60][protocol^=http]+bestaudio[protocol^=http]/best[height<=1080][protocol^=http]/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best';

const KIND_LABELS: Record<ScrapedMediaKind, string> = {
  hls: 'HLS',
  dash: 'DASH',
  video: 'VIDEO',
  audio: 'AUDIO',
  'iframe-embed': 'IFRAME',
};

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

function formatCandidateLabel(cand: ScrapedMediaCandidate): string {
  const host = getDomainLabel(cand.url);
  const tag = KIND_LABELS[cand.kind] ?? 'MEDIA';
  try {
    const u = new URL(cand.url);
    const tail = u.pathname.split('/').filter(Boolean).pop();
    if (tail && tail.length <= 42) {
      return `${host} · ${tag} · ${tail}`;
    }
  } catch {
    // ignore
  }
  return `${host} · ${tag}`;
}

function isUrlOrIframeQuery(trimmed: string): boolean {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return true;
  if (trimmed.startsWith('//')) return true;
  if (/<iframe\b/i.test(trimmed)) return true;
  return false;
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > MAX_PLAN_CACHE) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export class WatchPartyBotManager {
  private server: http.Server | null = null;
  private serverPort = 0;
  private readonly sessionToken = crypto.randomBytes(32).toString('hex');
  private playSeq = 0;
  private activeStream: { playId: number; url: string; plan: ResolvedStreamPlan } | null = null;
  private ytDlpProc: ChildProcessWithoutNullStreams | null = null;
  private ffmpegProc: ChildProcessWithoutNullStreams | null = null;
  private readonly electronRuntime?: ElectronRuntimeLike;
  private readonly browserSniffer?: BrowserSnifferFn;
  private readonly watchBrowser?: WatchBrowserManagerLike;
  private readonly streamPlans = new Map<string, ResolvedStreamPlan>();
  private readonly previewPlans = new Map<string, StoredPreviewEntry>();
  private lastYtDlpStderr = '';
  private lastFfmpegStderr = '';

  constructor(options: WatchPartyBotManagerOptions = {}) {
    this.electronRuntime = options.electron;
    this.browserSniffer = options.browserSniffer;
    this.watchBrowser = options.watchBrowser;
  }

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

  private buildYtDlpHeaderArgs(headers: Record<string, string>): string[] {
    const sanitized = sanitizePlaybackHeaders(headers);
    const args: string[] = [];
    if (sanitized.headers.Referer) {
      args.push('--referer', sanitized.headers.Referer);
    }
    if (sanitized.userAgent) {
      args.push('--user-agent', sanitized.userAgent);
    }
    return args;
  }

  private storeStreamPlan(itemId: string, url: string, plan: ResolvedStreamPlan): void {
    setBoundedMap(this.streamPlans, itemId, plan);
    setBoundedMap(this.streamPlans, url, plan);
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

      const ffmpegPath = findBinary('ffmpeg');
      if (!ffmpegPath) {
        res.writeHead(503);
        res.end('Missing ffmpeg');
        return;
      }

      const plan = active.plan;
      if (plan.mode === 'browser-window') {
        res.writeHead(400);
        res.end('Stream is using browser window capture');
        return;
      }
      const ytDlpPath = plan.mode === 'yt-dlp' ? findBinary('yt-dlp') : null;
      if (plan.mode === 'yt-dlp' && !ytDlpPath) {
        res.writeHead(503);
        res.end('Missing yt-dlp');
        return;
      }

      this.killActiveProcesses();
      this.lastYtDlpStderr = '';
      this.lastFfmpegStderr = '';

      const transcodeOutputArgs = [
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
      ];

      const attachPipelines = (
        ffmpeg: ChildProcessWithoutNullStreams,
        ytDlp?: ChildProcessWithoutNullStreams
      ) => {
        let headersSent = false;
        let cleaned = false;

        const onDrain = () => {
          if (!cleaned) {
            try {
              ffmpeg.stdout.resume();
            } catch {
              // ignore
            }
          }
        };

        ffmpeg.stdout.on('data', (chunk: Buffer) => {
          if (cleaned || chunk.length === 0 || res.writableEnded) return;
          if (!headersSent) {
            headersSent = true;
            res.writeHead(200, {
              'Content-Type': 'video/mp4',
              'Cache-Control': 'no-store',
              'Accept-Ranges': 'none',
              'Access-Control-Allow-Origin': '*',
            });
          }
          const ok = res.write(chunk);
          if (!ok) {
            try {
              ffmpeg.stdout.pause();
            } catch {
              // ignore
            }
            res.once('drain', onDrain);
          }
        });

        ffmpeg.stdout.on('error', () => {});
        ffmpeg.stderr.on('data', (chunk: Buffer) => {
          if (this.lastFfmpegStderr.length < 400) {
            this.lastFfmpegStderr += chunk
              .toString('utf8')
              .slice(0, 400 - this.lastFfmpegStderr.length);
          }
        });

        if (ytDlp) {
          ytDlp.stdout.pipe(ffmpeg.stdin);
          ytDlp.stdout.on('error', () => {});
          ytDlp.stderr.on('data', (chunk: Buffer) => {
            if (this.lastYtDlpStderr.length < 400) {
              this.lastYtDlpStderr += chunk
                .toString('utf8')
                .slice(0, 400 - this.lastYtDlpStderr.length);
            }
          });
          ffmpeg.stdin.on('error', () => {});
          ytDlp.on('close', () => {
            try {
              ffmpeg.stdin.end();
            } catch {
              // ignore
            }
          });
        }

        const cleanupCurrent = () => {
          if (cleaned) return;
          cleaned = true;
          res.removeListener('drain', onDrain);
          if (ytDlp && this.ytDlpProc === ytDlp) {
            this.ytDlpProc = null;
          }
          if (this.ffmpegProc === ffmpeg) {
            this.ffmpegProc = null;
          }
          if (ytDlp) {
            try {
              ytDlp.kill();
            } catch {
              // ignore
            }
          }
          try {
            ffmpeg.kill();
          } catch {
            // ignore
          }
          if (!headersSent && !res.writableEnded) {
            headersSent = true;
            const errMsg =
              (this.lastFfmpegStderr || this.lastYtDlpStderr).trim().slice(0, 240) ||
              'FFmpeg exited before producing stream';
            res.writeHead(502, {
              'Content-Type': 'text/plain',
              'Cache-Control': 'no-store',
            });
            res.end(errMsg);
            return;
          }
          if (!res.writableEnded) {
            res.end();
          }
        };

        req.on('close', cleanupCurrent);
        res.on('close', cleanupCurrent);
        if (ytDlp) {
          ytDlp.on('error', cleanupCurrent);
        }
        ffmpeg.on('error', cleanupCurrent);
        ffmpeg.on('close', cleanupCurrent);
      };

      if (plan.mode === 'ffmpeg-direct') {
        const headerArgs = buildFfmpegHeaderArgs(plan.headers);
        const ffmpeg = spawn(
          ffmpegPath,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-reconnect',
            '1',
            '-reconnect_streamed',
            '1',
            '-reconnect_delay_max',
            '5',
            '-rw_timeout',
            '15000000',
            '-protocol_whitelist',
            'file,http,https,tcp,tls,crypto,hls,applehttp,data',
            ...headerArgs,
            '-i',
            plan.mediaUrl,
            ...transcodeOutputArgs,
          ],
          { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
        ) as unknown as ChildProcessWithoutNullStreams;

        this.ffmpegProc = ffmpeg;
        attachPipelines(ffmpeg);
        return;
      }

      const ytDlp = spawn(
        ytDlpPath!,
        [
          '--no-part',
          '--no-cache-dir',
          '--no-playlist',
          '--quiet',
          '--no-warnings',
          ...this.getJsRuntimeArgs(),
          ...this.buildYtDlpHeaderArgs(plan.headers),
          '-f',
          STREAMABLE_VIDEO_FORMAT,
          '-o',
          '-',
          '--',
          plan.mediaUrl,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      ) as unknown as ChildProcessWithoutNullStreams;

      const ffmpeg = spawn(
        ffmpegPath,
        ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', ...transcodeOutputArgs],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
      ) as unknown as ChildProcessWithoutNullStreams;

      this.ytDlpProc = ytDlp;
      this.ffmpegProc = ffmpeg;
      attachPipelines(ffmpeg, ytDlp);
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

  private async resolveWithYtDlp(
    target: string,
    requestedBy: string,
    headers: Record<string, string> = {},
    sourcePageUrl?: string
  ): Promise<WatchPartyMediaItem> {
    const ytDlpPath = findBinary('yt-dlp');
    if (!ytDlpPath) {
      throw new Error('yt-dlp is not installed on the Watch Party host.');
    }

    const baseArgs = [
      '--no-cache-dir',
      '--no-playlist',
      '--no-warnings',
      '--skip-download',
      '--dump-single-json',
      ...this.getJsRuntimeArgs(),
      ...this.buildYtDlpHeaderArgs(headers),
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
      stdout = await this.execYtDlpJson(ytDlpPath, [...baseArgs, '--', target]);
    }

    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    const entries = Array.isArray(parsed.entries)
      ? (parsed.entries as Array<Record<string, unknown>>)
      : null;
    const entry = entries ? entries[0] : parsed;
    if (!entry || typeof entry !== 'object') {
      throw new Error(`No playable media found at "${target}".`);
    }

    const rawUrl =
      (typeof entry.webpage_url === 'string' && entry.webpage_url) ||
      (typeof entry.original_url === 'string' && entry.original_url) ||
      (typeof entry.url === 'string' && entry.url) ||
      (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(target) ? target : '');
    const safeUrl = normalizeHttpUrl(rawUrl);

    const id =
      (typeof entry.id === 'string' && entry.id) || `wp-${Date.now().toString(36)}`;
    const title =
      (typeof entry.title === 'string' && entry.title.trim()) ||
      getDomainLabel(safeUrl) ||
      target;
    const sourceSite =
      (typeof entry.extractor_key === 'string' && entry.extractor_key.trim()) ||
      (typeof entry.uploader === 'string' && entry.uploader.trim()) ||
      getDomainLabel(safeUrl);
    const isLive = Boolean(entry.is_live);
    const durationSec =
      !isLive && typeof entry.duration === 'number' && Number.isFinite(entry.duration)
        ? Math.round(entry.duration)
        : null;

    this.storeStreamPlan(id, safeUrl, {
      mode: 'yt-dlp',
      mediaUrl: safeUrl,
      headers,
      sourcePageUrl: sourcePageUrl ?? (/^https?:\/\//i.test(target) ? target : safeUrl),
      title,
    });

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

  private async materializeCandidate(
    candidate: ScrapedMediaCandidate,
    pageTitle: string,
    requestedBy: string,
    sourcePageUrl?: string
  ): Promise<WatchPartyMediaItem> {
    const safeUrl = normalizeHttpUrl(candidate.url);

    if (candidate.kind === 'iframe-embed') {
      return this.resolveWithYtDlp(
        safeUrl,
        requestedBy,
        candidate.headers,
        sourcePageUrl ?? safeUrl
      );
    }

    const id = candidate.id || `wp-${Date.now().toString(36)}`;
    const title = candidate.title?.trim() || pageTitle?.trim() || getDomainLabel(safeUrl);
    const sourceSite = `${getDomainLabel(safeUrl)} · ${KIND_LABELS[candidate.kind] ?? 'STREAM'}`;

    this.storeStreamPlan(id, safeUrl, {
      mode: 'ffmpeg-direct',
      mediaUrl: safeUrl,
      headers: candidate.headers,
      sourcePageUrl: sourcePageUrl ?? safeUrl,
      title,
    });

    return {
      id,
      title,
      sourceSite,
      durationSec: null,
      isLive: candidate.kind === 'hls' || candidate.kind === 'dash',
      url: safeUrl,
      requestedBy,
    };
  }

  async scrapeCandidates(
    query: string,
    options: IframeScrapeOptions = {}
  ): Promise<WatchPartyScrapePreview> {
    const trimmed = query.trim().slice(0, 2000);
    const { url } = extractUrlFromInput(trimmed);

    const res = await scrapeIframeMedia(url, options, {
      electron: this.electronRuntime,
      browserSniffer: this.browserSniffer,
    });

    const candidates: WatchPartyCandidatePreview[] = res.candidates.map((cand) => {
      setBoundedMap(this.previewPlans, cand.id, {
        candidate: cand,
        pageTitle: res.pageTitle,
        sourcePageUrl: res.pageUrl,
      });
      return {
        id: cand.id,
        url: cand.url,
        kind: cand.kind,
        label: formatCandidateLabel(cand),
        score: cand.score,
        source: cand.source,
        iframeChain: cand.iframeChain,
      };
    });

    return {
      pageUrl: res.pageUrl,
      pageTitle: res.pageTitle,
      usedBrowser: res.usedBrowser,
      iframesVisited: res.iframesVisited,
      captchaDetected: res.captchaDetected,
      error: res.error,
      candidates,
    };
  }

  async selectScrapedCandidate(
    candidateId: string,
    requestedBy: string
  ): Promise<WatchPartyMediaItem> {
    const entry = this.previewPlans.get(candidateId);
    if (!entry) {
      throw new Error('Scraped stream candidate expired or not found. Please scan again.');
    }
    return this.materializeCandidate(
      entry.candidate,
      entry.pageTitle,
      requestedBy,
      entry.sourcePageUrl
    );
  }

  private buildBrowserWindowItem(
    targetUrl: string,
    requestedBy: string,
    titleHint?: string,
    isolatedProfile?: boolean
  ): WatchPartyMediaItem {
    const id = `wp-wb-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const title = titleHint?.trim() || getDomainLabel(targetUrl);
    const sourceSite = `${getDomainLabel(targetUrl)} · Browser`;
    this.storeStreamPlan(id, targetUrl, {
      mode: 'browser-window',
      mediaUrl: targetUrl,
      headers: {},
      sourcePageUrl: targetUrl,
      title,
      isolatedProfile,
    });
    return {
      id,
      title,
      sourceSite,
      durationSec: null,
      isLive: true,
      url: targetUrl,
      requestedBy,
    };
  }

  async resolveMedia(
    query: string,
    requestedBy: string,
    options: WatchResolveOptions = {}
  ): Promise<WatchPartyMediaItem> {
    const trimmed = query.trim().slice(0, 2000);
    if (!trimmed) {
      throw new Error('Please paste a video/media link, <iframe> snippet, or search query.');
    }

    if (!isUrlOrIframeQuery(trimmed)) {
      return this.resolveWithYtDlp(`ytsearch1:${trimmed}`, requestedBy);
    }

    const { url: targetUrl } = extractUrlFromInput(trimmed);

    if (options.forceBrowser) {
      if (!this.watchBrowser) {
        throw new Error('Watch Browser capture is not available in this environment.');
      }
      return this.buildBrowserWindowItem(
        targetUrl,
        requestedBy,
        undefined,
        options.isolatedProfile
      );
    }

    const ffmpegPath = findBinary('ffmpeg');
    const ytDlpPath = findBinary('yt-dlp');

    // Direct media stream URLs play via FFmpeg without needing yt-dlp
    const directKind = classifyMediaUrl(targetUrl);
    if (directKind && ffmpegPath) {
      const headers: Record<string, string> = {};
      if (options.referer) headers.Referer = options.referer;
      if (options.userAgent) headers['User-Agent'] = options.userAgent;

      const id = `wp-${Date.now().toString(36)}`;
      this.storeStreamPlan(id, targetUrl, {
        mode: 'ffmpeg-direct',
        mediaUrl: targetUrl,
        headers,
        sourcePageUrl: targetUrl,
      });
      return {
        id,
        title: getDomainLabel(targetUrl),
        sourceSite: `${getDomainLabel(targetUrl)} · ${KIND_LABELS[directKind]}`,
        durationSec: null,
        isLive: directKind === 'hls' || directKind === 'dash',
        url: targetUrl,
        requestedBy,
      };
    }

    if (ffmpegPath && !options.forceScrape && ytDlpPath) {
      try {
        const ytHeaders: Record<string, string> = {};
        if (options.referer) ytHeaders.Referer = options.referer;
        if (options.userAgent) ytHeaders['User-Agent'] = options.userAgent;
        return await this.resolveWithYtDlp(targetUrl, requestedBy, ytHeaders, targetUrl);
      } catch {
        // Fall through to custom iframe scraping
      }
    }

    let scrapeResult: Awaited<ReturnType<typeof scrapeIframeMedia>> | null = null;
    let lastErr: Error | null = null;

    if (ffmpegPath) {
      scrapeResult = await scrapeIframeMedia(targetUrl, options, {
        electron: this.electronRuntime,
        browserSniffer: this.browserSniffer,
      });

      for (const candidate of scrapeResult.candidates) {
        try {
          return await this.materializeCandidate(
            candidate,
            scrapeResult.pageTitle,
            requestedBy,
            targetUrl
          );
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error(String(err));
        }
      }
    }

    if (options.allowBrowserFallback !== false && this.watchBrowser) {
      return this.buildBrowserWindowItem(
        targetUrl,
        requestedBy,
        scrapeResult?.pageTitle,
        options.isolatedProfile
      );
    }

    if (scrapeResult?.captchaDetected && scrapeResult.candidates.length === 0) {
      throw new Error(
        'Target page is gated by a CAPTCHA or anti-bot challenge; automatic scraping stopped.'
      );
    }

    if (scrapeResult && scrapeResult.candidates.length === 0) {
      throw new Error(
        scrapeResult.error || `No playable video or iframe stream found at "${targetUrl}".`
      );
    }

    throw lastErr ?? new Error(`Could not extract playable media from "${targetUrl}".`);
  }

  async startStream(url: string, itemId?: string): Promise<WatchPartyStreamResult> {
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

    const plan: ResolvedStreamPlan =
      (itemId ? this.streamPlans.get(itemId) : undefined) ??
      this.streamPlans.get(safeUrl) ??
      (classifyMediaUrl(safeUrl)
        ? { mode: 'ffmpeg-direct', mediaUrl: safeUrl, headers: {} }
        : { mode: 'yt-dlp', mediaUrl: safeUrl, headers: {} });

    if (plan.mode === 'browser-window') {
      if (!this.watchBrowser) {
        return {
          ok: false,
          playId: this.playSeq,
          error: 'Watch Browser capture is not available.',
        };
      }
      this.stop();
      const playId = ++this.playSeq;
      const launchRes = await this.watchBrowser.open(plan.mediaUrl, plan.title, {
        isolatedProfile: plan.isolatedProfile,
      });
      if (!launchRes.ok || !launchRes.sourceId) {
        return {
          ok: false,
          playId,
          error: launchRes.error || 'Failed to launch Watch Browser window.',
        };
      }
      return {
        ok: true,
        playId,
        mode: 'browser-window',
        captureSourceId: launchRes.sourceId,
        captureSourceName: launchRes.sourceName,
        browserName: launchRes.browserName,
      };
    }

    const ffmpegPath = findBinary('ffmpeg');
    const ytDlpPath = plan.mode === 'yt-dlp' ? findBinary('yt-dlp') : 'unused';
    if (!ffmpegPath || !ytDlpPath) {
      const missing: string[] = [];
      if (!ytDlpPath) missing.push('yt-dlp');
      if (!ffmpegPath) missing.push('ffmpeg');
      return {
        ok: false,
        playId: this.playSeq,
        error: `Missing ${missing.join(' & ')}`,
      };
    }

    this.stop();
    const playId = ++this.playSeq;
    const port = await this.ensureServer();
    this.activeStream = { playId, url: safeUrl, plan };

    return {
      ok: true,
      playId,
      mode: 'mp4-stream',
      streamUrl: `http://127.0.0.1:${port}/${this.sessionToken}/stream/${playId}.mp4`,
    };
  }

  async fallbackToBrowser(
    url: string,
    itemId?: string,
    title?: string,
    isolatedProfile?: boolean
  ): Promise<WatchPartyStreamResult> {
    if (!this.watchBrowser) {
      return {
        ok: false,
        playId: this.playSeq,
        error: 'Watch Browser capture is not available.',
      };
    }

    const existingPlan =
      (itemId ? this.streamPlans.get(itemId) : undefined) ??
      this.streamPlans.get(url);
    let targetPageUrl: string;
    try {
      targetPageUrl = normalizeHttpUrl(existingPlan?.sourcePageUrl || url);
    } catch (err) {
      return {
        ok: false,
        playId: this.playSeq,
        error: err instanceof Error ? err.message : 'Invalid fallback URL',
      };
    }

    const resolvedTitle = title?.trim() || existingPlan?.title;
    this.stop();
    const playId = ++this.playSeq;
    const launchRes = await this.watchBrowser.open(targetPageUrl, resolvedTitle, {
      isolatedProfile: isolatedProfile ?? existingPlan?.isolatedProfile,
    });
    if (!launchRes.ok || !launchRes.sourceId) {
      return {
        ok: false,
        playId,
        error: launchRes.error || 'Failed to launch Watch Browser window.',
      };
    }

    return {
      ok: true,
      playId,
      mode: 'browser-window',
      captureSourceId: launchRes.sourceId,
      captureSourceName: launchRes.sourceName,
      browserName: launchRes.browserName,
    };
  }

  stop(): void {
    this.playSeq++;
    this.activeStream = null;
    this.killActiveProcesses();
    void this.watchBrowser?.close();
  }

  destroy(): void {
    this.stop();
    this.streamPlans.clear();
    this.previewPlans.clear();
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
