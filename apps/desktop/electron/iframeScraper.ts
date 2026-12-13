import crypto from 'node:crypto';
import type * as Electron from 'electron';

export interface IframeScrapeOptions {
  iframeSelector?: string;
  referer?: string;
  userAgent?: string;
  preferBrowser?: boolean;
  maxDepth?: number;
  timeoutMs?: number;
}

export type ScrapedMediaKind = 'hls' | 'dash' | 'video' | 'audio' | 'iframe-embed';

export interface ScrapedMediaCandidate {
  id: string;
  url: string;
  kind: ScrapedMediaKind;
  score: number;
  title?: string;
  contentType?: string;
  headers: Record<string, string>;
  source: 'static-html' | 'static-iframe' | 'browser-network' | 'browser-dom';
  iframeChain: string[];
  isLiveHint?: boolean;
}

export interface IframeScrapeResult {
  pageUrl: string;
  pageTitle: string;
  candidates: ScrapedMediaCandidate[];
  iframesVisited: string[];
  usedBrowser: boolean;
  captchaDetected?: boolean;
  error?: string;
}

export interface ElectronRuntimeLike {
  BrowserWindow: typeof Electron.BrowserWindow;
  session: typeof Electron.session;
}

export type BrowserSnifferFn = (
  pageUrl: string,
  options: IframeScrapeOptions
) => Promise<IframeScrapeResult>;

export const DEFAULT_SCRAPER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_STATIC_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DEFAULT_STATIC_TIMEOUT_MS = 8000;
const DEFAULT_BROWSER_TIMEOUT_MS = 14000;
const MAX_STATIC_IFRAMES_PER_LEVEL = 4;

const AD_OR_TRACKER_PATTERNS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googletagmanager.com',
  'google-analytics.com',
  'facebook.com/plugins',
  'connect.facebook.net',
  'platform.twitter.com',
  'disqus.com',
  'recaptcha',
  'hcaptcha.com',
  'challenges.cloudflare.com',
  'adnxs.com',
  'taboola.com',
  'outbrain.com',
  'popads.net',
  'exoclick.com',
  'mgid.com',
  'amazon-adsystem.com',
  'scorecardresearch.com',
  'criteo.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
];

const IGNORED_STATIC_EXTENSIONS = [
  '.js',
  '.mjs',
  '.css',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.vtt',
  '.srt',
  '.ass',
  '.json',
  '.xml',
];

const CAPTCHA_HTML_PATTERNS = [
  /challenges\.cloudflare\.com\/turnstile/i,
  /\bcf-turnstile\b/i,
  /cf-challenge/i,
  /__cf_chl_/i,
  /cdn-cgi\/challenge-platform/i,
  /g-recaptcha/i,
  /google\.com\/recaptcha/i,
  /hcaptcha\.com\/1\/api\.js/i,
  /class=["'][^"']*h-captcha/i,
  /just a moment\.\.\./i,
];

const PLAYBACK_HEADER_ALLOWLIST = new Map<string, string>([
  ['referer', 'Referer'],
  ['origin', 'Origin'],
  ['cookie', 'Cookie'],
  ['accept', 'Accept'],
  ['accept-language', 'Accept-Language'],
]);

function makeCandidateId(url: string, kind: ScrapedMediaKind): string {
  return `cand-${crypto.createHash('sha1').update(`${kind}:${url}`).digest('hex').slice(0, 12)}`;
}

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function unescapeInlineUrl(raw: string): string {
  return decodeBasicEntities(
    raw
      .trim()
      .replace(/\\\//g, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/\\u003d/gi, '=')
      .replace(/\\u002f/gi, '/')
      .replace(/\\x26/gi, '&')
      .replace(/\\x3d/gi, '=')
  );
}

function normalizeResolvedUrl(raw: string, baseUrl?: string): string | null {
  const cleaned = unescapeInlineUrl(raw).replace(/^['"]|['"]$/g, '').trim();
  if (!cleaned || cleaned.startsWith('#')) return null;

  const lower = cleaned.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('about:') ||
    lower.startsWith('file:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('chrome:') ||
    lower.startsWith('vbscript:')
  ) {
    return null;
  }

  let candidate = cleaned;
  if (candidate.startsWith('//')) {
    const baseProto = (() => {
      if (!baseUrl) return 'https:';
      try {
        return new URL(baseUrl).protocol;
      } catch {
        return 'https:';
      }
    })();
    candidate = `${baseProto}${candidate}`;
  }

  try {
    const parsed = baseUrl ? new URL(candidate, baseUrl) : new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function getOriginSafe(urlStr: string): string | null {
  try {
    return new URL(urlStr).origin;
  } catch {
    return null;
  }
}

export function isAdOrTrackerUrl(urlStr: string): boolean {
  const lower = urlStr.toLowerCase();
  return AD_OR_TRACKER_PATTERNS.some((pattern) => lower.includes(pattern));
}

export function extractUrlFromInput(rawInput: string): {
  url: string;
  fromIframeSnippet: boolean;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Please paste a URL or <iframe> snippet.');
  }

  const hasIframeTag = /<iframe\b/i.test(trimmed);
  if (hasIframeTag) {
    const srcMatch =
      trimmed.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) ??
      trimmed.match(/\bdata-src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const extracted = srcMatch ? (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim() : '';
    if (!extracted) {
      throw new Error('Could not find a valid src URL inside the <iframe> snippet.');
    }
    const decoded = decodeBasicEntities(extracted);
    const withScheme = decoded.startsWith('//') ? `https:${decoded}` : decoded;
    let parsed: URL;
    try {
      parsed = new URL(withScheme);
    } catch {
      throw new Error('Invalid iframe src URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
    }
    return { url: parsed.toString(), fromIframeSnippet: true };
  }

  const withScheme = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('Invalid HTTP/HTTPS URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
  }
  return { url: parsed.toString(), fromIframeSnippet: false };
}

export function extractPageTitle(html: string): string | null {
  const ogMatch =
    html.match(/<meta\b[^>]*property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']+)["']/i) ??
    html.match(/<meta\b[^>]*content\s*=\s*["']([^"']+)["'][^>]*property\s*=\s*["']og:title["']/i);
  if (ogMatch?.[1]) {
    const clean = decodeBasicEntities(ogMatch[1]).replace(/\s+/g, ' ').trim();
    if (clean) return clean.slice(0, 160);
  }

  const twMatch =
    html.match(/<meta\b[^>]*name\s*=\s*["']twitter:title["'][^>]*content\s*=\s*["']([^"']+)["']/i) ??
    html.match(/<meta\b[^>]*content\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["']twitter:title["']/i);
  if (twMatch?.[1]) {
    const clean = decodeBasicEntities(twMatch[1]).replace(/\s+/g, ' ').trim();
    if (clean) return clean.slice(0, 160);
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch?.[1]) {
    const clean = decodeBasicEntities(titleMatch[1]).replace(/\s+/g, ' ').trim();
    if (clean) return clean.slice(0, 160);
  }

  return null;
}

export function detectCaptchaHtml(html: string, url: string): boolean {
  const lowerUrl = url.toLowerCase();
  if (
    lowerUrl.includes('challenges.cloudflare.com') ||
    lowerUrl.includes('/cdn-cgi/challenge-platform') ||
    lowerUrl.includes('google.com/recaptcha') ||
    lowerUrl.includes('hcaptcha.com')
  ) {
    return true;
  }
  return CAPTCHA_HTML_PATTERNS.some((re) => re.test(html));
}

export function classifyMediaUrl(url: string, contentType?: string): ScrapedMediaKind | null {
  let pathname = '';
  let search = '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    pathname = parsed.pathname.toLowerCase();
    search = parsed.search.toLowerCase();
  } catch {
    return null;
  }

  const ct = (contentType ?? '').toLowerCase().split(';')[0]?.trim() ?? '';

  if (
    ct === 'application/vnd.apple.mpegurl' ||
    ct === 'application/x-mpegurl' ||
    ct === 'audio/mpegurl' ||
    ct === 'audio/x-mpegurl'
  ) {
    return 'hls';
  }
  if (ct === 'application/dash+xml') {
    return 'dash';
  }
  if (ct.startsWith('video/') && ct !== 'video/mp2t') {
    return 'video';
  }
  if (ct.startsWith('audio/')) {
    return 'audio';
  }

  // Explicitly skip segment files and static web assets
  if (pathname.endsWith('.ts') || pathname.endsWith('.m4s')) {
    return null;
  }
  if (IGNORED_STATIC_EXTENSIONS.some((ext) => pathname.endsWith(ext))) {
    return null;
  }

  if (
    pathname.endsWith('.m3u8') ||
    pathname.includes('.m3u8') ||
    /[?&](?:file|url|src|stream)=[^&]*\.m3u8(?:&|$)/i.test(search) ||
    /format=m3u8/i.test(url)
  ) {
    return 'hls';
  }
  if (
    pathname.endsWith('.mpd') ||
    pathname.includes('.mpd') ||
    /[?&](?:file|url|src|stream)=[^&]*\.mpd(?:&|$)/i.test(search) ||
    /format=mpd/i.test(url)
  ) {
    return 'dash';
  }

  if (/\.(mp4|webm|mov|m4v|mkv)$/i.test(pathname)) {
    return 'video';
  }
  if (/\.(mp3|aac|ogg|opus|m4a|flac|wav)$/i.test(pathname)) {
    return 'audio';
  }

  return null;
}

export interface ParsedIframeElement {
  url: string | null;
  srcdoc: string | null;
  id: string;
  className: string;
  name: string;
  title: string;
  score: number;
  selectorMatched: boolean;
}

function parseAttributes(tagOpen: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(tagOpen)) !== null) {
    const key = (match[1] ?? '').toLowerCase();
    if (!key || key === 'iframe' || key === 'video' || key === 'source') continue;
    const val = match[2] ?? match[3] ?? match[4] ?? 'true';
    attrs[key] = decodeBasicEntities(val);
  }
  return attrs;
}

function matchesSelectorHint(
  hint: string | undefined,
  attrs: { id: string; className: string; name: string; title: string; url: string }
): boolean {
  const clean = hint?.trim();
  if (!clean) return false;
  const lowerHint = clean.toLowerCase();
  if (lowerHint.startsWith('#')) {
    const targetId = lowerHint.slice(1);
    return attrs.id.toLowerCase() === targetId;
  }
  if (lowerHint.startsWith('.')) {
    const targetClass = lowerHint.slice(1);
    return attrs.className
      .toLowerCase()
      .split(/\s+/)
      .some((c) => c === targetClass);
  }
  return (
    attrs.id.toLowerCase().includes(lowerHint) ||
    attrs.className.toLowerCase().includes(lowerHint) ||
    attrs.name.toLowerCase().includes(lowerHint) ||
    attrs.title.toLowerCase().includes(lowerHint) ||
    attrs.url.toLowerCase().includes(lowerHint)
  );
}

export function extractIframeElements(
  html: string,
  baseUrl: string,
  selectorHint?: string
): ParsedIframeElement[] {
  const results: ParsedIframeElement[] = [];
  const iframeRe = /<iframe\b([^>]*)>/gi;
  let match: RegExpExecArray | null;

  while ((match = iframeRe.exec(html)) !== null) {
    const attrs = parseAttributes(match[1] ?? '');
    const rawSrc =
      attrs.src ??
      attrs['data-src'] ??
      attrs['data-lazy-src'] ??
      attrs['data-embed'] ??
      attrs['data-url'] ??
      '';
    const srcdoc = attrs.srcdoc ?? null;
    const resolvedUrl = rawSrc ? normalizeResolvedUrl(rawSrc, baseUrl) : null;

    if (!resolvedUrl && !srcdoc) continue;
    if (resolvedUrl && isAdOrTrackerUrl(resolvedUrl)) continue;

    const id = attrs.id ?? '';
    const className = attrs.class ?? '';
    const name = attrs.name ?? '';
    const title = attrs.title ?? '';

    const selectorMatched = matchesSelectorHint(selectorHint, {
      id,
      className,
      name,
      title,
      url: resolvedUrl ?? '',
    });

    let score = 20;
    if (selectorMatched) score += 120;
    if ('allowfullscreen' in attrs || 'webkitallowfullscreen' in attrs) score += 20;

    const width = Number.parseInt(attrs.width ?? '', 10);
    const height = Number.parseInt(attrs.height ?? '', 10);
    if (Number.isFinite(width) && Number.isFinite(height)) {
      if (width <= 5 && height <= 5) {
        score -= 50;
      } else if (width >= 300 && height >= 180) {
        score += 18;
      }
    }

    const combinedText = `${resolvedUrl ?? ''} ${id} ${className} ${name} ${title}`.toLowerCase();
    for (const kw of [
      'embed',
      'player',
      'stream',
      'video',
      'watch',
      'hls',
      'iframe',
      'cdn',
      'play',
      'vid',
    ]) {
      if (combinedText.includes(kw)) score += 8;
    }

    if (resolvedUrl) {
      const originBase = getOriginSafe(baseUrl);
      const originIframe = getOriginSafe(resolvedUrl);
      if (originBase && originIframe && originBase !== originIframe) {
        score += 6;
      }
    }

    results.push({
      url: resolvedUrl,
      srcdoc,
      id,
      className,
      name,
      title,
      score,
      selectorMatched,
    });
  }

  return results.sort((a, b) => b.score - a.score);
}

function scoreMediaCandidate(
  url: string,
  kind: ScrapedMediaKind,
  opts: {
    baseScore: number;
    selectorMatched?: boolean;
    fromDirectTag?: boolean;
    contentType?: string;
  }
): number {
  let score = opts.baseScore;
  const lower = url.toLowerCase();

  switch (kind) {
    case 'hls':
      score += 100;
      if (lower.includes('master') || lower.includes('playlist') || lower.includes('index')) {
        score += 15;
      }
      break;
    case 'dash':
      score += 90;
      break;
    case 'video':
      score += 75;
      break;
    case 'audio':
      score += 60;
      break;
    case 'iframe-embed':
      score += 35;
      break;
  }

  if (opts.fromDirectTag) score += 10;
  if (opts.selectorMatched) score += 35;
  if (opts.contentType && opts.contentType.toLowerCase().includes('mpegurl')) score += 10;

  if (/(?:preview|trailer|teaser|sample|thumb|promo|bumper|preroll|vast|adserv)/i.test(lower)) {
    score -= 45;
  }

  return score;
}

export function extractMediaUrlsFromHtml(
  html: string,
  baseUrl: string
): Array<{ url: string; kind: ScrapedMediaKind; fromDirectTag: boolean }> {
  const found = new Map<string, { url: string; kind: ScrapedMediaKind; fromDirectTag: boolean }>();

  const record = (raw: string, fromDirectTag: boolean) => {
    const resolved = normalizeResolvedUrl(raw, baseUrl);
    if (!resolved || isAdOrTrackerUrl(resolved)) return;
    const kind = classifyMediaUrl(resolved);
    if (!kind) return;
    const existing = found.get(resolved);
    if (!existing || (fromDirectTag && !existing.fromDirectTag)) {
      found.set(resolved, { url: resolved, kind, fromDirectTag });
    }
  };

  // 1. <video src="..."> and <source src="...">
  const tagRe = /<(?:video|source)\b([^>]*)>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRe.exec(html)) !== null) {
    const attrs = parseAttributes(tagMatch[1] ?? '');
    for (const key of ['src', 'data-src', 'data-url', 'data-file']) {
      if (attrs[key]) {
        record(attrs[key], true);
      }
    }
  }

  // 2. Inline script / JSON media URLs (including escaped slashes and \u0026)
  const urlPatterns = [
    /(?:https?:\\?\/\\?\/|\/\/)[a-zA-Z0-9.-]+(?:[^\s"'<>\\)]|\\\/|\\u0026|\\u003d|\\u002f)*?\.(?:m3u8|mpd|mp4|webm|mov|m4v|mkv)(?:\?(?:[^\s"'<>\\)]|\\u0026|\\u003d|\\u002f|\\x26|\\x3d)*)?/gi,
    /["']([^"'\s<>]+\.(?:m3u8|mpd|mp4|webm|mov|m4v|mkv)(?:\?[^"'\s<>]*)?)["']/gi,
  ];
  for (const re of urlPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const raw = m[1] ?? m[0];
      if (raw) {
        record(raw, false);
      }
    }
  }

  // 3. Base64-encoded URLs inside atob("...")
  const atobRe = /\batob\s*\(\s*["']([A-Za-z0-9+/=]{16,2048})["']\s*\)/g;
  let atobMatch: RegExpExecArray | null;
  while ((atobMatch = atobRe.exec(html)) !== null) {
    const b64 = atobMatch[1];
    if (!b64) continue;
    try {
      const decoded = Buffer.from(b64, 'base64').toString('utf8').trim();
      if (/^https?:\/\//i.test(decoded)) {
        record(decoded, false);
      }
    } catch {
      // Ignore malformed base64
    }
  }

  return [...found.values()];
}

export function sanitizePlaybackHeaders(headers: Record<string, string>): {
  userAgent?: string;
  headers: Record<string, string>;
} {
  let userAgent: string | undefined;
  const clean: Record<string, string> = {};

  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.replace(/[\r\n]/g, '').trim();
    const val = String(rawVal ?? '').replace(/[\r\n]/g, '').trim();
    if (!key || !val) continue;

    const lower = key.toLowerCase();
    if (lower === 'user-agent') {
      userAgent = val.slice(0, 512);
      continue;
    }

    const canonical = PLAYBACK_HEADER_ALLOWLIST.get(lower);
    if (canonical) {
      clean[canonical] = val.slice(0, 4096);
    }
  }

  return { userAgent, headers: clean };
}

export function buildFfmpegHeaderArgs(headers: Record<string, string>): string[] {
  const sanitized = sanitizePlaybackHeaders(headers);
  const args: string[] = [];
  if (sanitized.userAgent) {
    args.push('-user_agent', sanitized.userAgent);
  }
  const entries = Object.entries(sanitized.headers);
  if (entries.length > 0) {
    const headerBlock = entries.map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n';
    args.push('-headers', headerBlock);
  }
  return args;
}

function buildHeadersForPage(
  pageUrl: string,
  referer?: string,
  userAgent?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': userAgent?.trim() || DEFAULT_SCRAPER_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  if (referer) {
    headers.Referer = referer;
    const origin = getOriginSafe(referer);
    if (origin) headers.Origin = origin;
  } else {
    const selfOrigin = getOriginSafe(pageUrl);
    if (selfOrigin) headers.Origin = selfOrigin;
  }
  return headers;
}

async function fetchPageWithRedirects(
  startUrl: string,
  referer: string | undefined,
  userAgent: string,
  timeoutMs: number
): Promise<{
  finalUrl: string;
  status: number;
  contentType: string;
  bodyText: string;
  directMediaKind: ScrapedMediaKind | null;
}> {
  let currentUrl = startUrl;
  let currentReferer = referer;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const reqHeaders: Record<string, string> = {
        'User-Agent': userAgent,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      };
      if (currentReferer) {
        reqHeaders.Referer = currentReferer;
      }

      const res = await fetch(currentUrl, {
        method: 'GET',
        headers: reqHeaders,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!loc) {
          throw new Error(`Redirect (${res.status}) without location header`);
        }
        const nextUrl = normalizeResolvedUrl(loc, currentUrl);
        if (!nextUrl) {
          throw new Error(`Unsafe redirect target: ${loc}`);
        }
        currentReferer = currentUrl;
        currentUrl = nextUrl;
        continue;
      }

      const contentType = res.headers.get('content-type') ?? '';
      const directKind = classifyMediaUrl(currentUrl, contentType);
      if (directKind) {
        await res.body?.cancel().catch(() => {});
        return {
          finalUrl: currentUrl,
          status: res.status,
          contentType,
          bodyText: '',
          directMediaKind: directKind,
        };
      }

      if (!res.body) {
        return {
          finalUrl: currentUrl,
          status: res.status,
          contentType,
          bodyText: '',
          directMediaKind: null,
        };
      }

      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const remaining = MAX_STATIC_BODY_BYTES - total;
          if (remaining <= 0) {
            await reader.cancel().catch(() => {});
            break;
          }
          const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
          chunks.push(slice);
          total += slice.byteLength;
          if (total >= MAX_STATIC_BODY_BYTES) {
            await reader.cancel().catch(() => {});
            break;
          }
        }
      }

      const buf = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
      return {
        finalUrl: currentUrl,
        status: res.status,
        contentType,
        bodyText: buf.toString('utf8'),
        directMediaKind: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Exceeded maximum HTTP redirects');
}

function dedupeAndSortCandidates(
  candidates: ScrapedMediaCandidate[]
): ScrapedMediaCandidate[] {
  const byUrl = new Map<string, ScrapedMediaCandidate>();
  for (const cand of candidates) {
    const existing = byUrl.get(cand.url);
    if (!existing || cand.score > existing.score) {
      byUrl.set(cand.url, cand);
    }
  }
  return [...byUrl.values()].sort((a, b) => b.score - a.score);
}

export async function scrapeStaticIframes(
  rawInput: string,
  options: IframeScrapeOptions = {}
): Promise<IframeScrapeResult> {
  const { url: rootUrl } = extractUrlFromInput(rawInput);
  const maxDepth = Math.max(1, Math.min(4, Math.round(options.maxDepth ?? 3)));
  const timeoutMs = Math.max(1500, Math.min(25000, options.timeoutMs ?? DEFAULT_STATIC_TIMEOUT_MS));
  const userAgent = options.userAgent?.trim() || DEFAULT_SCRAPER_USER_AGENT;

  const visited = new Set<string>();
  const iframesVisited: string[] = [];
  const collected: ScrapedMediaCandidate[] = [];
  let pageTitle = '';
  let captchaDetected = false;
  let lastError: string | undefined;

  const inspectHtmlContent = async (
    html: string,
    currentUrl: string,
    parentReferer: string | undefined,
    depth: number,
    chain: string[],
    sourceKind: 'static-html' | 'static-iframe',
    selectorBoost: boolean
  ) => {
    if (!pageTitle) {
      pageTitle = extractPageTitle(html) ?? '';
    }
    if (detectCaptchaHtml(html, currentUrl)) {
      captchaDetected = true;
      return;
    }

    const playbackHeaders = buildHeadersForPage(currentUrl, parentReferer ?? currentUrl, userAgent);

    // Extract direct media URLs on this page/frame
    const mediaMatches = extractMediaUrlsFromHtml(html, currentUrl);
    for (const m of mediaMatches) {
      collected.push({
        id: makeCandidateId(m.url, m.kind),
        url: m.url,
        kind: m.kind,
        score: scoreMediaCandidate(m.url, m.kind, {
          baseScore: sourceKind === 'static-iframe' ? 20 : 10,
          fromDirectTag: m.fromDirectTag,
          selectorMatched: selectorBoost,
        }),
        title: pageTitle || undefined,
        headers: playbackHeaders,
        source: sourceKind,
        iframeChain: [...chain],
      });
    }

    // Parse iframe elements
    const iframes = extractIframeElements(html, currentUrl, options.iframeSelector);

    // Inspect inline srcdoc iframes immediately without network fetch
    for (const frame of iframes) {
      if (frame.srcdoc) {
        const srcdocMedia = extractMediaUrlsFromHtml(frame.srcdoc, currentUrl);
        for (const m of srcdocMedia) {
          collected.push({
            id: makeCandidateId(m.url, m.kind),
            url: m.url,
            kind: m.kind,
            score: scoreMediaCandidate(m.url, m.kind, {
              baseScore: 22,
              fromDirectTag: m.fromDirectTag,
              selectorMatched: selectorBoost || frame.selectorMatched,
            }),
            title: frame.title || pageTitle || undefined,
            headers: playbackHeaders,
            source: 'static-iframe',
            iframeChain: [...chain, `${currentUrl}#srcdoc`],
          });
        }
        if (depth < maxDepth) {
          const nestedInSrcdoc = extractIframeElements(frame.srcdoc, currentUrl, options.iframeSelector);
          for (const nf of nestedInSrcdoc.slice(0, MAX_STATIC_IFRAMES_PER_LEVEL)) {
            if (nf.url && !visited.has(nf.url)) {
              await crawlUrl(nf.url, currentUrl, depth + 1, [...chain, nf.url], selectorBoost || frame.selectorMatched || nf.selectorMatched);
            }
          }
        }
      }
    }

    const urlIframes = iframes.filter((f): f is ParsedIframeElement & { url: string } => Boolean(f.url));
    for (const frame of urlIframes) {
      collected.push({
        id: makeCandidateId(frame.url, 'iframe-embed'),
        url: frame.url,
        kind: 'iframe-embed',
        score: scoreMediaCandidate(frame.url, 'iframe-embed', {
          baseScore: Math.min(40, Math.max(0, Math.round(frame.score / 3))),
          selectorMatched: selectorBoost || frame.selectorMatched,
        }),
        title: frame.title || pageTitle || undefined,
        headers: buildHeadersForPage(frame.url, currentUrl, userAgent),
        source: sourceKind,
        iframeChain: [...chain, frame.url],
      });
    }

    if (depth >= maxDepth) return;

    for (const frame of urlIframes.slice(0, MAX_STATIC_IFRAMES_PER_LEVEL)) {
      if (!visited.has(frame.url)) {
        await crawlUrl(
          frame.url,
          currentUrl,
          depth + 1,
          [...chain, frame.url],
          selectorBoost || frame.selectorMatched
        );
      }
    }
  };

  const crawlUrl = async (
    targetUrl: string,
    referer: string | undefined,
    depth: number,
    chain: string[],
    selectorBoost: boolean
  ) => {
    if (visited.has(targetUrl)) return;
    visited.add(targetUrl);
    if (depth > 0) {
      iframesVisited.push(targetUrl);
    }

    try {
      const fetched = await fetchPageWithRedirects(targetUrl, referer, userAgent, timeoutMs);
      if (fetched.finalUrl !== targetUrl) {
        visited.add(fetched.finalUrl);
      }

      if (fetched.directMediaKind) {
        collected.push({
          id: makeCandidateId(fetched.finalUrl, fetched.directMediaKind),
          url: fetched.finalUrl,
          kind: fetched.directMediaKind,
          score: scoreMediaCandidate(fetched.finalUrl, fetched.directMediaKind, {
            baseScore: depth > 0 ? 30 : 20,
            selectorMatched: selectorBoost,
            contentType: fetched.contentType,
          }),
          title: pageTitle || undefined,
          contentType: fetched.contentType || undefined,
          headers: buildHeadersForPage(fetched.finalUrl, referer ?? targetUrl, userAgent),
          source: depth > 0 ? 'static-iframe' : 'static-html',
          iframeChain: [...chain],
        });
        return;
      }

      if (fetched.status >= 400 && !fetched.bodyText) {
        lastError = `HTTP ${fetched.status} while loading ${fetched.finalUrl}`;
        return;
      }

      await inspectHtmlContent(
        fetched.bodyText,
        fetched.finalUrl,
        referer,
        depth,
        chain,
        depth > 0 ? 'static-iframe' : 'static-html',
        selectorBoost
      );
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  };

  await crawlUrl(rootUrl, options.referer, 0, [rootUrl], false);

  const candidates = dedupeAndSortCandidates(collected);
  return {
    pageUrl: rootUrl,
    pageTitle: pageTitle || (() => {
      try {
        return new URL(rootUrl).hostname.replace(/^www\./i, '');
      } catch {
        return 'Scraped Media';
      }
    })(),
    candidates,
    iframesVisited,
    usedBrowser: false,
    captchaDetected: captchaDetected || undefined,
    error: candidates.length === 0 ? lastError : undefined,
  };
}

let browserScrapeMutex: Promise<void> = Promise.resolve();

function withBrowserScrapeLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = browserScrapeMutex.then(fn, fn);
  browserScrapeMutex = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function scrapeWithElectronBrowser(
  rawInput: string,
  options: IframeScrapeOptions,
  electronRuntime: ElectronRuntimeLike
): Promise<IframeScrapeResult> {
  const { url: rootUrl } = extractUrlFromInput(rawInput);
  const timeoutMs = Math.max(3000, Math.min(30000, options.timeoutMs ?? DEFAULT_BROWSER_TIMEOUT_MS));
  const userAgent = options.userAgent?.trim() || DEFAULT_SCRAPER_USER_AGENT;

  return withBrowserScrapeLock(async () => {
    // Ephemeral in-memory session (no `persist:` prefix, cache disabled)
    const scraperSession = electronRuntime.session.fromPartition('ephemeral-nullmesh-scraper', {
      cache: false,
    });

    const collected = new Map<string, ScrapedMediaCandidate>();
    const requestHeaderMap = new Map<number, Record<string, string>>();
    const iframesVisited = new Set<string>();
    let pageTitle = '';
    let captchaDetected = false;
    let settled = false;
    let resolveDone: (() => void) | null = null;
    let earlySettleTimer: NodeJS.Timeout | null = null;

    const triggerEarlySettleIfReady = () => {
      if (settled || earlySettleTimer) return;
      let hasHighConfidence = false;
      for (const c of collected.values()) {
        if (c.kind !== 'iframe-embed' && c.score >= 90) {
          hasHighConfidence = true;
          break;
        }
      }
      if (hasHighConfidence) {
        earlySettleTimer = setTimeout(() => {
          resolveDone?.();
        }, 1200);
      }
    };

    const addCandidate = (cand: ScrapedMediaCandidate) => {
      const prev = collected.get(cand.url);
      if (!prev || cand.score > prev.score) {
        collected.set(cand.url, cand);
      }
      triggerEarlySettleIfReady();
    };

    let win: Electron.BrowserWindow | null = null;

    try {
      win = new electronRuntime.BrowserWindow({
        show: false,
        width: 1280,
        height: 720,
        webPreferences: {
          session: scraperSession,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          backgroundThrottling: false,
          autoplayPolicy: 'no-user-gesture-required',
        },
      });

      const wc = win.webContents;
      const wcId = wc.id;
      wc.setAudioMuted(true);
      wc.setUserAgent(userAgent);
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));

      scraperSession.webRequest.onBeforeRequest((details, callback) => {
        if (details.webContentsId !== wcId) {
          callback({});
          return;
        }
        if (isAdOrTrackerUrl(details.url)) {
          callback({ cancel: true });
          return;
        }
        if (details.resourceType === 'subFrame') {
          iframesVisited.add(details.url);
        }
        callback({});
      });

      scraperSession.webRequest.onBeforeSendHeaders((details, callback) => {
        if (details.webContentsId !== wcId) {
          callback({ requestHeaders: details.requestHeaders });
          return;
        }

        const reqHeaders = { ...details.requestHeaders };
        if (details.resourceType === 'mainFrame' && options.referer) {
          reqHeaders.Referer = options.referer;
        }

        const sanitized = sanitizePlaybackHeaders(reqHeaders);
        const stored: Record<string, string> = {
          ...sanitized.headers,
          'User-Agent': sanitized.userAgent || userAgent,
        };
        if (!stored.Referer) {
          stored.Referer = details.referrer || rootUrl;
        }
        if (requestHeaderMap.size > 400) {
          requestHeaderMap.clear();
        }
        requestHeaderMap.set(details.id, stored);

        const urlKind = classifyMediaUrl(details.url);
        if (urlKind) {
          addCandidate({
            id: makeCandidateId(details.url, urlKind),
            url: details.url,
            kind: urlKind,
            score: scoreMediaCandidate(details.url, urlKind, {
              baseScore: 30,
              fromDirectTag: details.resourceType === 'media',
            }),
            title: pageTitle || undefined,
            headers: stored,
            source: 'browser-network',
            iframeChain: [rootUrl, ...iframesVisited],
          });
        }

        callback({ requestHeaders: reqHeaders });
      });

      scraperSession.webRequest.onHeadersReceived((details, callback) => {
        if (details.webContentsId === wcId && details.statusCode >= 200 && details.statusCode < 300) {
          const ctHeader =
            details.responseHeaders?.['content-type']?.[0] ??
            details.responseHeaders?.['Content-Type']?.[0] ??
            '';
          const kind = classifyMediaUrl(details.url, ctHeader);
          if (kind) {
            const reqHeaders = requestHeaderMap.get(details.id) ?? {
              Referer: details.referrer || rootUrl,
              'User-Agent': userAgent,
            };
            addCandidate({
              id: makeCandidateId(details.url, kind),
              url: details.url,
              kind,
              score: scoreMediaCandidate(details.url, kind, {
                baseScore: 35,
                fromDirectTag: details.resourceType === 'media',
                contentType: ctHeader,
              }),
              title: pageTitle || undefined,
              contentType: ctHeader || undefined,
              headers: reqHeaders,
              source: 'browser-network',
              iframeChain: [rootUrl, ...iframesVisited],
            });
          }
        }
        callback({});
      });

      const inspectFrames = async (triggerPlayClick: boolean) => {
        if (!win || win.isDestroyed()) return;
        let frames: Electron.WebFrameMain[] = [];
        try {
          frames = wc.mainFrame.framesInSubtree;
        } catch {
          return;
        }

        for (const frame of frames) {
          const fUrl = frame.url || rootUrl;
          if (fUrl && fUrl !== rootUrl && fUrl !== 'about:blank') {
            iframesVisited.add(fUrl);
          }

          try {
            const snapshot = (await frame.executeJavaScript(
              `(() => {
                const title = document.title || '';
                const htmlHint = document.documentElement ? document.documentElement.innerHTML.slice(0, 12000) : '';
                const hasTurnstile = Boolean(document.querySelector('iframe[src*="challenges.cloudflare.com"], .cf-turnstile, #challenge-form'));
                const hasRecaptcha = Boolean(document.querySelector('iframe[src*="recaptcha"], .g-recaptcha'));
                const hasHcaptcha = Boolean(document.querySelector('iframe[src*="hcaptcha"], .h-captcha'));
                const mediaUrls = [];
                for (const v of document.querySelectorAll('video, source')) {
                  const s = v.getAttribute('src') || v.currentSrc || '';
                  if (s && !s.startsWith('blob:')) mediaUrls.push(s);
                }
                const iframeUrls = [];
                for (const ifr of document.querySelectorAll('iframe')) {
                  const s = ifr.getAttribute('src') || ifr.getAttribute('data-src') || '';
                  if (s) iframeUrls.push({ src: s, title: ifr.getAttribute('title') || '' });
                }
                return { title, htmlHint, hasCaptcha: hasTurnstile || hasRecaptcha || hasHcaptcha, mediaUrls, iframeUrls };
              })()`,
              false
            )) as {
              title?: string;
              htmlHint?: string;
              hasCaptcha?: boolean;
              mediaUrls?: string[];
              iframeUrls?: Array<{ src: string; title: string }>;
            };

            if (snapshot?.title && !pageTitle) {
              pageTitle = snapshot.title.trim().slice(0, 160);
            }
            if (snapshot?.hasCaptcha || (snapshot?.htmlHint && detectCaptchaHtml(snapshot.htmlHint, fUrl))) {
              captchaDetected = true;
              resolveDone?.();
              return;
            }
            for (const rawMedia of snapshot?.mediaUrls ?? []) {
              const resolved = normalizeResolvedUrl(rawMedia, fUrl);
              if (!resolved || isAdOrTrackerUrl(resolved)) continue;
              const kind = classifyMediaUrl(resolved) ?? 'video';
              addCandidate({
                id: makeCandidateId(resolved, kind),
                url: resolved,
                kind,
                score: scoreMediaCandidate(resolved, kind, {
                  baseScore: 25,
                  fromDirectTag: true,
                }),
                title: pageTitle || undefined,
                headers: buildHeadersForPage(resolved, fUrl, userAgent),
                source: 'browser-dom',
                iframeChain: [rootUrl, ...iframesVisited],
              });
            }
            for (const ifr of snapshot?.iframeUrls ?? []) {
              const resolved = normalizeResolvedUrl(ifr.src, fUrl);
              if (!resolved || isAdOrTrackerUrl(resolved)) continue;
              iframesVisited.add(resolved);
              addCandidate({
                id: makeCandidateId(resolved, 'iframe-embed'),
                url: resolved,
                kind: 'iframe-embed',
                score: scoreMediaCandidate(resolved, 'iframe-embed', { baseScore: 20 }),
                title: ifr.title || pageTitle || undefined,
                headers: buildHeadersForPage(resolved, fUrl, userAgent),
                source: 'browser-dom',
                iframeChain: [rootUrl, ...iframesVisited],
              });
            }

            if (triggerPlayClick && !captchaDetected) {
              const selectorArg = JSON.stringify(options.iframeSelector?.trim() || '');
              await frame
                .executeJavaScript(
                  `(() => {
                    const sel = ${selectorArg};
                    if (sel && (sel.startsWith('#') || sel.startsWith('.'))) {
                      const target = document.querySelector(sel);
                      if (target && typeof target.click === 'function') target.click();
                    }
                    const vid = document.querySelector('video');
                    if (vid) {
                      vid.muted = true;
                      if (typeof vid.play === 'function') vid.play().catch(() => {});
                    }
                    const playBtn = document.querySelector(
                      'button[aria-label*="play" i], .vjs-big-play-button, .jw-icon-display, .plyr__control--overlaid, [class*="play-btn" i], [class*="playButton" i]'
                    );
                    if (playBtn && typeof playBtn.click === 'function') {
                      playBtn.click();
                    }
                  })()`,
                  true
                )
                .catch(() => {});
            }
          } catch {
            // Frame may have navigated or detached mid-inspection
          }
        }
      };

      const donePromise = new Promise<void>((resolve) => {
        resolveDone = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
      });

      const hardTimeout = setTimeout(() => {
        resolveDone?.();
      }, timeoutMs);

      wc.once('did-finish-load', () => {
        void (async () => {
          await inspectFrames(false);
          if (captchaDetected) return;
          // Give JS players ~2.2s to auto-boot; if no stream captured yet, try one standard play click
          setTimeout(() => {
            if (settled || captchaDetected) return;
            const hasDirect = [...collected.values()].some((c) => c.kind !== 'iframe-embed');
            if (!hasDirect) {
              void inspectFrames(true);
            }
          }, 2200);
        })();
      });

      wc.on('did-fail-load', (_ev, errorCode, errorDescription, _validatedURL, isMainFrame) => {
        // Only abort on main-frame failures; ignore subframe/ad-block aborts (-3, -20)
        if (!isMainFrame) return;
        if (errorCode !== -3 && collected.size === 0) {
          lastFailError = errorDescription || `Load failed (${errorCode})`;
          resolveDone?.();
        }
      });

      let lastFailError: string | undefined;
      await wc.loadURL(rootUrl, {
        httpReferrer: options.referer,
        userAgent,
      }).catch((err) => {
        lastFailError = err instanceof Error ? err.message : String(err);
      });

      await donePromise;
      clearTimeout(hardTimeout);
      if (earlySettleTimer) clearTimeout(earlySettleTimer);

      const candidates = dedupeAndSortCandidates([...collected.values()]);
      return {
        pageUrl: rootUrl,
        pageTitle: pageTitle || (() => {
          try {
            return new URL(rootUrl).hostname.replace(/^www\./i, '');
          } catch {
            return 'Scraped Media';
          }
        })(),
        candidates,
        iframesVisited: [...iframesVisited],
        usedBrowser: true,
        captchaDetected: captchaDetected || undefined,
        error: candidates.length === 0 ? lastFailError : undefined,
      };
    } finally {
      if (earlySettleTimer) {
        clearTimeout(earlySettleTimer);
      }
      try {
        scraperSession.webRequest.onBeforeRequest(null);
        scraperSession.webRequest.onBeforeSendHeaders(null);
        scraperSession.webRequest.onHeadersReceived(null);
      } catch {
        // ignore
      }
      if (win && !win.isDestroyed()) {
        try {
          win.destroy();
        } catch {
          // ignore
        }
      }
      await scraperSession.clearStorageData().catch(() => {});
      await scraperSession.clearCache().catch(() => {});
    }
  });
}

export async function scrapeIframeMedia(
  rawInput: string,
  options: IframeScrapeOptions = {},
  deps: {
    electron?: ElectronRuntimeLike;
    browserSniffer?: BrowserSnifferFn;
  } = {}
): Promise<IframeScrapeResult> {
  const { url: rootUrl } = extractUrlFromInput(rawInput);

  const staticResult = await scrapeStaticIframes(rootUrl, options);
  const bestStaticDirect = staticResult.candidates.find((c) => c.kind !== 'iframe-embed');

  const needsBrowser =
    !staticResult.captchaDetected &&
    (Boolean(options.preferBrowser) || !bestStaticDirect || bestStaticDirect.score < 70);

  if (!needsBrowser || (!deps.browserSniffer && !deps.electron)) {
    return staticResult;
  }

  // If Tier 1 uncovered a high-scoring player iframe embed, sniff that target first when appropriate,
  // otherwise sniff the root page so all parent-page scripts/headers/cookies are intact.
  const browserResult = deps.browserSniffer
    ? await deps.browserSniffer(rootUrl, options)
    : await scrapeWithElectronBrowser(rootUrl, options, deps.electron!);

  const mergedCandidates = dedupeAndSortCandidates([
    ...browserResult.candidates,
    ...staticResult.candidates,
  ]);

  const mergedIframes = Array.from(
    new Set([...staticResult.iframesVisited, ...browserResult.iframesVisited])
  );

  return {
    pageUrl: rootUrl,
    pageTitle: browserResult.pageTitle || staticResult.pageTitle,
    candidates: mergedCandidates,
    iframesVisited: mergedIframes,
    usedBrowser: true,
    captchaDetected: browserResult.captchaDetected || staticResult.captchaDetected || undefined,
    error: mergedCandidates.length === 0 ? browserResult.error ?? staticResult.error : undefined,
  };
}
