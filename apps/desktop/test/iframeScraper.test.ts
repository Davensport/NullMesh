import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFfmpegHeaderArgs,
  classifyMediaUrl,
  detectCaptchaHtml,
  extractIframeElements,
  extractUrlFromInput,
  sanitizePlaybackHeaders,
  scrapeIframeMedia,
  scrapeStaticIframes,
} from '../electron/iframeScraper.js';
import { WatchPartyBotManager } from '../electron/watchPartyBot.js';
import {
  buildBrowserLaunchArgs,
  findSystemChromiumBrowser,
  type WatchBrowserManagerLike,
} from '../electron/watchBrowserCapture.js';

interface TestServerHandle {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, baseUrl: string) => void
): Promise<TestServerHandle> {
  let baseUrl = '';
  const server = http.createServer((req, res) => {
    handler(req, res, baseUrl);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });

  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

describe('Custom Iframe Scraper & WatchPartyBotManager integration', () => {
  const servers: TestServerHandle[] = [];
  const managers: WatchPartyBotManager[] = [];

  afterEach(async () => {
    while (managers.length > 0) {
      managers.pop()?.destroy();
    }
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
  });

  it('extracts URLs from raw URLs and <iframe> snippets while rejecting unsafe schemes', () => {
    expect(extractUrlFromInput('https://example.com/watch?id=42')).toEqual({
      url: 'https://example.com/watch?id=42',
      fromIframeSnippet: false,
    });

    expect(
      extractUrlFromInput(
        '<iframe width="640" height="360" src="https://embed.example.com/v/abc?autoplay=1&amp;muted=0" allowfullscreen></iframe>'
      )
    ).toEqual({
      url: 'https://embed.example.com/v/abc?autoplay=1&muted=0',
      fromIframeSnippet: true,
    });

    expect(
      extractUrlFromInput('<iframe data-src="//cdn.example.com/player/123"></iframe>')
    ).toEqual({
      url: 'https://cdn.example.com/player/123',
      fromIframeSnippet: true,
    });

    expect(() => extractUrlFromInput('file:///C:/Windows/System32/calc.exe')).toThrow(
      /Unsupported URL scheme/i
    );
    expect(() =>
      extractUrlFromInput('<iframe src="javascript:alert(1)"></iframe>')
    ).toThrow(/Unsupported URL scheme/i);
    expect(() => extractUrlFromInput('<iframe title="empty"></iframe>')).toThrow(
      /Could not find a valid src/i
    );
  });

  it('crawls 3-level nested iframes, propagates Referer, filters ads, and unescapes HLS URLs', async () => {
    const receivedReferers: Record<string, string | undefined> = {};

    const srv = await startTestServer((req, res, baseUrl) => {
      const urlPath = req.url ?? '/';
      receivedReferers[urlPath] = req.headers.referer;

      if (urlPath === '/page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Match Replay</title></head>
            <body>
              <iframe src="https://googleads.g.doubleclick.net/pagead/ads"></iframe>
              <iframe id="player-frame" src="/embed-l1" allowfullscreen width="800" height="450"></iframe>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/embed-l1') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <body>
              <iframe src="${baseUrl}/embed-l2" allowfullscreen></iframe>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/embed-l2') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <body>
              <script>
                window.__PLAYER_CFG__ = {"file":"${baseUrl.replace(/\//g, '\\/')}\\/streams\\/master.m3u8?token=abc\\u0026hd=1"};
              </script>
            </body>
          </html>`);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });
    servers.push(srv);

    const result = await scrapeStaticIframes(`${srv.baseUrl}/page`, { maxDepth: 3 });

    expect(result.pageTitle).toBe('Match Replay');
    expect(result.iframesVisited).toEqual([
      `${srv.baseUrl}/embed-l1`,
      `${srv.baseUrl}/embed-l2`,
    ]);
    expect(receivedReferers['/embed-l1']).toBe(`${srv.baseUrl}/page`);
    expect(receivedReferers['/embed-l2']).toBe(`${srv.baseUrl}/embed-l1`);

    // Ad iframe filtered out
    expect(result.candidates.some((c) => c.url.includes('doubleclick.net'))).toBe(false);

    const top = result.candidates[0];
    expect(top).toBeDefined();
    expect(top?.kind).toBe('hls');
    expect(top?.url).toBe(`${srv.baseUrl}/streams/master.m3u8?token=abc&hd=1`);
    expect(top?.headers.Referer).toBe(`${srv.baseUrl}/embed-l1`);
  });

  it('extracts media from srcdoc + atob() and prioritizes custom iframeSelector', async () => {
    const srv = await startTestServer((req, res, baseUrl) => {
      if (req.url === '/multi') {
        const b64Mp4 = Buffer.from(`${baseUrl}/media/primary.mp4`).toString('base64');
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <iframe id="backup-player" src="/backup" allowfullscreen></iframe>
          <iframe id="main-player" src="/main" allowfullscreen></iframe>
          <iframe srcdoc="<script>const u = atob('${b64Mp4}');</script>"></iframe>
        `);
        return;
      }
      if (req.url === '/backup') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<video src="${baseUrl}/media/backup.mp4"></video>`);
        return;
      }
      if (req.url === '/main') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<video><source src="${baseUrl}/media/selected.mp4" type="video/mp4"></video>`);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv);

    const res = await scrapeStaticIframes(`${srv.baseUrl}/multi`, {
      iframeSelector: '#main-player',
    });

    const directVideos = res.candidates.filter((c) => c.kind === 'video');
    expect(directVideos.map((c) => c.url)).toContain(`${srv.baseUrl}/media/primary.mp4`);
    expect(directVideos[0]?.url).toBe(`${srv.baseUrl}/media/selected.mp4`);

    const parsedIframes = extractIframeElements(
      `<iframe id="a" src="/a.html"></iframe><iframe id="b" src="/b.html"></iframe>`,
      srv.baseUrl,
      '#b'
    );
    expect(parsedIframes[0]?.id).toBe('b');
    expect(parsedIframes[0]?.selectorMatched).toBe(true);
  });

  it('detects CAPTCHAs, classifies stream types, and sanitizes FFmpeg headers against CRLF injection', () => {
    expect(
      detectCaptchaHtml(
        '<div class="cf-turnstile" data-sitekey="xyz"></div>',
        'https://example.com'
      )
    ).toBe(true);
    expect(
      detectCaptchaHtml('<html><body>Normal video page</body></html>', 'https://example.com')
    ).toBe(false);

    expect(classifyMediaUrl('https://cdn.example.com/live/stream.m3u8?t=1')).toBe('hls');
    expect(classifyMediaUrl('https://cdn.example.com/live/manifest.mpd')).toBe('dash');
    expect(classifyMediaUrl('https://cdn.example.com/live/manifest?format=m3u8-aapl')).toBe('hls');
    expect(classifyMediaUrl('https://cdn.example.com/live/video.mpd/Manifest')).toBe('dash');
    expect(classifyMediaUrl('https://cdn.example.com/seg-001.ts')).toBeNull();
    expect(
      classifyMediaUrl('https://cdn.example.com/stream?id=99', 'application/vnd.apple.mpegurl')
    ).toBe('hls');

    const sanitized = sanitizePlaybackHeaders({
      'User-Agent': 'CustomAgent/1.0\r\nX-Injected: evil',
      Referer: 'https://parent.example.com/\r\nCookie: bad=1',
      Cookie: 'session=abc123',
      'X-Evil-Header': 'should-be-dropped',
    });
    expect(sanitized.userAgent).toBe('CustomAgent/1.0X-Injected: evil');
    expect(sanitized.headers).toEqual({
      Referer: 'https://parent.example.com/Cookie: bad=1',
      Cookie: 'session=abc123',
    });

    const ffmpegArgs = buildFfmpegHeaderArgs({
      'User-Agent': 'NullMeshTest/1.0',
      Referer: 'https://parent.example.com/',
      Origin: 'https://parent.example.com',
    });
    expect(ffmpegArgs).toEqual([
      '-user_agent',
      'NullMeshTest/1.0',
      '-headers',
      'Referer: https://parent.example.com/\r\nOrigin: https://parent.example.com\r\n',
    ]);
  });

  it('integrates scrapeCandidates, selectScrapedCandidate, browserSniffer fallback, and CAPTCHA stop in WatchPartyBotManager', async () => {
    const srv = await startTestServer((req, res) => {
      if (req.url === '/js-only') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Dynamic JS Stream</title></head><body><div id="app"></div></body></html>');
        return;
      }
      if (req.url === '/captcha-gate') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><div class="g-recaptcha"></div></body></html>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv);

    const bot = new WatchPartyBotManager({
      browserSniffer: async (pageUrl) => ({
        pageUrl,
        pageTitle: 'Dynamic JS Stream',
        iframesVisited: [`${srv.baseUrl}/dynamic-embed`],
        usedBrowser: true,
        candidates: [
          {
            id: 'cand-js-hls-1',
            url: `${srv.baseUrl}/edge/live.m3u8?hd=1`,
            kind: 'hls',
            score: 145,
            title: 'Dynamic JS Stream',
            headers: {
              Referer: `${srv.baseUrl}/dynamic-embed`,
              Origin: srv.baseUrl,
              Cookie: 'secret_session=should_stay_in_main',
              'User-Agent': 'NullMeshBrowser/1.0',
            },
            source: 'browser-network',
            iframeChain: [pageUrl, `${srv.baseUrl}/dynamic-embed`],
          },
        ],
      }),
    });
    managers.push(bot);

    // 1. Scan JS-only page -> falls back to browserSniffer & hides sensitive Cookie in preview
    const preview = await bot.scrapeCandidates(`${srv.baseUrl}/js-only`);
    expect(preview.usedBrowser).toBe(true);
    expect(preview.candidates.length).toBe(1);
    expect(preview.candidates[0]?.kind).toBe('hls');
    expect(JSON.stringify(preview)).not.toContain('should_stay_in_main');

    // 2. Select scraped candidate -> materializes WatchPartyMediaItem
    const selectedItem = await bot.selectScrapedCandidate('cand-js-hls-1', 'HostUser');
    expect(selectedItem.title).toBe('Dynamic JS Stream');
    expect(selectedItem.url).toBe(`${srv.baseUrl}/edge/live.m3u8?hd=1`);
    expect(selectedItem.sourceSite).toContain('HLS');

    // 3. Direct resolveMedia with forceScrape on raw <iframe> snippet
    const directItem = await bot.resolveMedia(
      `<iframe src="${srv.baseUrl}/js-only"></iframe>`,
      'HostUser',
      { forceScrape: true }
    );
    expect(directItem.url).toBe(`${srv.baseUrl}/edge/live.m3u8?hd=1`);

    // 4. CAPTCHA page aborts cleanly without bypassing
    await expect(
      bot.resolveMedia(`${srv.baseUrl}/captcha-gate`, 'HostUser', { forceScrape: true })
    ).rejects.toThrow(/CAPTCHA|anti-bot/i);

    // 5. Fallback scrapeIframeMedia direct call with mock sniffer
    const combined = await scrapeIframeMedia(
      `${srv.baseUrl}/js-only`,
      {},
      {
        browserSniffer: async (url) => ({
          pageUrl: url,
          pageTitle: 'Dynamic JS Stream',
          iframesVisited: [],
          usedBrowser: true,
          candidates: [],
        }),
      }
    );
    expect(combined.usedBrowser).toBe(true);

    bot.destroy();
    await expect(bot.selectScrapedCandidate('cand-js-hls-1', 'HostUser')).rejects.toThrow(
      /expired or not found/i
    );
  });

  it('automatically falls back to Watch Browser window capture for SPA/DRM/login pages', async () => {
    const srv = await startTestServer((req, res) => {
      if (req.url === '/fox-spa') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(
          '<html><head><title>Watch Live Chiefs at Bengals</title></head><body><div id="root"></div></body></html>'
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv);

    const detectedBrowser = findSystemChromiumBrowser();
    if (detectedBrowser) {
      expect(typeof detectedBrowser.name).toBe('string');
      expect(typeof detectedBrowser.executablePath).toBe('string');
    }

    const openedCalls: Array<{ url: string; title?: string }> = [];
    let closedCount = 0;
    const mockWatchBrowser: WatchBrowserManagerLike = {
      open: async (url, preferredTitle) => {
        openedCalls.push({ url, title: preferredTitle });
        return {
          ok: true,
          sourceId: 'window:998877:0',
          sourceName: 'Watch Live Chiefs at Bengals - Google Chrome',
          browserName: 'Google Chrome',
          pid: 4242,
        };
      },
      close: async () => {
        closedCount++;
      },
    };

    const bot = new WatchPartyBotManager({
      watchBrowser: mockWatchBrowser,
      browserSniffer: async (url) => ({
        pageUrl: url,
        pageTitle: 'Watch Live Chiefs at Bengals',
        iframesVisited: [],
        usedBrowser: true,
        candidates: [],
      }),
    });
    managers.push(bot);

    // 1. Auto-fallback when headless scraping finds no stream
    const autoItem = await bot.resolveMedia(`${srv.baseUrl}/fox-spa`, 'HostUser', {
      forceScrape: true,
    });
    expect(autoItem.title).toBe('Watch Live Chiefs at Bengals');
    expect(autoItem.sourceSite).toContain('Browser');
    expect(autoItem.isLive).toBe(true);

    const streamRes = await bot.startStream(autoItem.url, autoItem.id);
    expect(streamRes.ok).toBe(true);
    expect(streamRes.mode).toBe('browser-window');
    expect(streamRes.captureSourceId).toBe('window:998877:0');
    expect(streamRes.browserName).toBe('Google Chrome');
    expect(openedCalls[0]).toEqual({
      url: `${srv.baseUrl}/fox-spa`,
      title: 'Watch Live Chiefs at Bengals',
    });

    // 2. Explicit forceBrowser skips headless scrape and opens directly
    const forcedItem = await bot.resolveMedia(`${srv.baseUrl}/fox-spa`, 'HostUser', {
      forceBrowser: true,
    });
    const forcedStream = await bot.startStream(forcedItem.url, forcedItem.id);
    expect(forcedStream.ok).toBe(true);
    expect(forcedStream.mode).toBe('browser-window');

    bot.stop();
    bot.destroy();
    expect(closedCount).toBeGreaterThanOrEqual(2);
  });

  it('uses signed-in profile args by default and falls back to sourcePageUrl on decode error', async () => {
    const defaultArgs = buildBrowserLaunchArgs('https://www.fox.com/live', {});
    expect(defaultArgs).toContain('--app=https://www.fox.com/live');
    expect(defaultArgs).toContain('--new-window');
    expect(defaultArgs.some((a) => a.startsWith('--user-data-dir='))).toBe(false);
    expect(defaultArgs).not.toContain('--disable-gpu');

    const isolatedArgs = buildBrowserLaunchArgs('https://www.fox.com/live', {
      isolatedProfile: true,
      profileRoot: 'C:\\temp\\wb',
    });
    expect(isolatedArgs).toContain('--user-data-dir=C:\\temp\\wb');
    expect(isolatedArgs).toContain('--disable-gpu');
    expect(isolatedArgs).toContain('--app=https://www.fox.com/live');

    const srv = await startTestServer((req, res, baseUrl) => {
      if (req.url === '/embed-page') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(
          `<html><head><title>CDN 403 Page</title></head><body><video src="${baseUrl}/protected/live.m3u8"></video></body></html>`
        );
        return;
      }
      res.writeHead(403);
      res.end('Forbidden');
    });
    servers.push(srv);

    const openedInFallback: Array<{ url: string; title?: string; isolated?: boolean }> = [];
    const bot = new WatchPartyBotManager({
      watchBrowser: {
        open: async (url, preferredTitle, opts) => {
          openedInFallback.push({
            url,
            title: preferredTitle,
            isolated: opts?.isolatedProfile,
          });
          return {
            ok: true,
            sourceId: 'window:554433:0',
            sourceName: 'CDN 403 Page - Google Chrome',
            browserName: 'Google Chrome',
          };
        },
        close: async () => {},
      },
    });
    managers.push(bot);

    // Resolve extracts the protected .m3u8 URL, while preserving sourcePageUrl (/embed-page)
    const item = await bot.resolveMedia(`${srv.baseUrl}/embed-page`, 'HostUser', {
      forceScrape: true,
    });
    expect(item.url).toBe(`${srv.baseUrl}/protected/live.m3u8`);

    // When FFmpeg/video decoder fails with code 4 on the .m3u8 URL, fallbackToBrowser opens /embed-page
    const fbRes = await bot.fallbackToBrowser(item.url, item.id, item.title);
    expect(fbRes.ok).toBe(true);
    expect(fbRes.mode).toBe('browser-window');
    expect(fbRes.captureSourceId).toBe('window:554433:0');
    expect(openedInFallback[0]).toEqual({
      url: `${srv.baseUrl}/embed-page`,
      title: 'CDN 403 Page',
      isolated: undefined,
    });
  });
});
