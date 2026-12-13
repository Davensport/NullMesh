import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcess,
} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type * as Electron from 'electron';

export interface SystemBrowserInfo {
  name: string;
  executablePath: string;
}

export interface WatchBrowserLaunchResult {
  ok: boolean;
  sourceId?: string;
  sourceName?: string;
  browserName?: string;
  pid?: number;
  error?: string;
}

export interface WatchBrowserOpenOptions {
  isolatedProfile?: boolean;
}

export interface WatchBrowserManagerLike {
  open(
    url: string,
    preferredTitle?: string,
    options?: WatchBrowserOpenOptions
  ): Promise<WatchBrowserLaunchResult>;
  close(): Promise<void>;
}

export interface WatchBrowserManagerOptions {
  runtimeDir?: string;
  desktopCapturer?: typeof Electron.desktopCapturer;
  BrowserWindow?: typeof Electron.BrowserWindow;
  session?: typeof Electron.session;
}

function normalizeHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
  }
  return parsed.toString();
}

export function findSystemChromiumBrowser(
  platform: NodeJS.Platform = process.platform
): SystemBrowserInfo | null {
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

    const candidates: SystemBrowserInfo[] = [
      {
        name: 'Google Chrome',
        executablePath: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      },
      {
        name: 'Google Chrome',
        executablePath: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      },
      {
        name: 'Google Chrome',
        executablePath: path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      },
      {
        name: 'Microsoft Edge',
        executablePath: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      },
      {
        name: 'Microsoft Edge',
        executablePath: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      },
      {
        name: 'Brave',
        executablePath: path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      },
      {
        name: 'Brave',
        executablePath: path.join(
          localAppData,
          'BraveSoftware',
          'Brave-Browser',
          'Application',
          'brave.exe'
        ),
      },
    ];

    for (const c of candidates) {
      if (fs.existsSync(c.executablePath)) {
        return c;
      }
    }
    return null;
  }

  if (platform === 'linux') {
    const bins: Array<{ name: string; bin: string }> = [
      { name: 'Google Chrome', bin: 'google-chrome' },
      { name: 'Google Chrome', bin: 'google-chrome-stable' },
      { name: 'Chromium', bin: 'chromium' },
      { name: 'Chromium', bin: 'chromium-browser' },
      { name: 'Brave', bin: 'brave-browser' },
      { name: 'Microsoft Edge', bin: 'microsoft-edge' },
    ];
    for (const item of bins) {
      try {
        const out = execFileSync('which', [item.bin], {
          encoding: 'utf8',
          timeout: 1200,
        }).trim();
        const first = out.split(/\r?\n/).find((l) => l.trim().length > 0);
        if (first && fs.existsSync(first.trim())) {
          return { name: item.name, executablePath: first.trim() };
        }
      } catch {
        const fallback = path.join('/usr/bin', item.bin);
        if (fs.existsSync(fallback)) {
          return { name: item.name, executablePath: fallback };
        }
      }
    }
  }

  return null;
}

function isIgnoredWindowTitle(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return true;
  if (lower.includes('nullmesh')) return true;
  if (lower === 'msctfime ui' || lower === 'default ime' || lower === 'program manager') {
    return true;
  }
  return false;
}

function scoreNewWindowSource(
  sourceName: string,
  preferredTitle: string | undefined,
  hostname: string,
  browserName: string
): number {
  const lower = sourceName.toLowerCase();
  let score = 10;
  if (preferredTitle) {
    const cleanTitle = preferredTitle.trim().toLowerCase();
    const firstWords = cleanTitle.split(/\s+/).slice(0, 3).join(' ');
    if (cleanTitle && lower.includes(cleanTitle)) score += 100;
    else if (firstWords.length >= 4 && lower.includes(firstWords)) score += 60;
  }
  const bareHost = hostname.replace(/^www\./i, '').split('.')[0] ?? '';
  if (bareHost && lower.includes(bareHost.toLowerCase())) {
    score += 40;
  }
  const browserShort = browserName.toLowerCase().split(' ').pop() ?? '';
  if (browserShort && lower.includes(browserShort)) {
    score += 15;
  }
  return score;
}

export function buildBrowserLaunchArgs(
  url: string,
  opts: { isolatedProfile?: boolean; profileRoot?: string } = {}
): string[] {
  if (opts.isolatedProfile) {
    const args: string[] = [];
    if (opts.profileRoot) {
      args.push(`--user-data-dir=${opts.profileRoot}`);
    }
    args.push(
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=HardwareMediaKeyHandling,MediaSessionService',
      '--window-size=1280,720',
      `--app=${url}`
    );
    return args;
  }

  return [
    '--new-window',
    '--window-size=1280,720',
    '--autoplay-policy=no-user-gesture-required',
    `--app=${url}`,
  ];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WatchBrowserManager implements WatchBrowserManagerLike {
  private readonly runtimeDir?: string;
  private readonly desktopCapturer?: typeof Electron.desktopCapturer;
  private readonly BrowserWindowCtor?: typeof Electron.BrowserWindow;
  private readonly sessionNs?: typeof Electron.session;
  private childProc: ChildProcess | null = null;
  private childPid: number | null = null;
  private activeIsolated = false;
  private activeWindowHwnd: string | null = null;
  private fallbackWindow: Electron.BrowserWindow | null = null;

  constructor(options: WatchBrowserManagerOptions = {}) {
    this.runtimeDir = options.runtimeDir;
    this.desktopCapturer = options.desktopCapturer;
    this.BrowserWindowCtor = options.BrowserWindow;
    this.sessionNs = options.session;
  }

  async open(
    url: string,
    preferredTitle?: string,
    options: WatchBrowserOpenOptions = {}
  ): Promise<WatchBrowserLaunchResult> {
    let safeUrl: string;
    let hostname = '';
    try {
      safeUrl = normalizeHttpUrl(url);
      hostname = new URL(safeUrl).hostname;
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid URL',
      };
    }

    await this.close();

    const browser = findSystemChromiumBrowser();
    if (browser && this.desktopCapturer) {
      return this.openSystemBrowserWindow(
        browser,
        safeUrl,
        hostname,
        preferredTitle,
        Boolean(options.isolatedProfile)
      );
    }

    if (this.BrowserWindowCtor && this.sessionNs) {
      return this.openElectronFallbackWindow(safeUrl, preferredTitle || hostname);
    }

    return {
      ok: false,
      error:
        'No Chromium browser (Chrome/Edge/Brave) found for Watch Browser capture.',
    };
  }

  private async openSystemBrowserWindow(
    browser: SystemBrowserInfo,
    safeUrl: string,
    hostname: string,
    preferredTitle: string | undefined,
    isolatedProfile: boolean
  ): Promise<WatchBrowserLaunchResult> {
    const capturer = this.desktopCapturer!;
    const beforeSources = await capturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1, height: 1 },
    });
    const beforeIds = new Set(beforeSources.map((s) => s.id));

    let profileRoot: string | undefined;
    if (isolatedProfile) {
      profileRoot = this.runtimeDir
        ? path.join(this.runtimeDir, 'watch-browser')
        : path.join(os.tmpdir(), 'nullmesh-watch-browser');
      fs.mkdirSync(profileRoot, { recursive: true });
    }

    const args = buildBrowserLaunchArgs(safeUrl, { isolatedProfile, profileRoot });

    const child = spawn(browser.executablePath, args, {
      stdio: 'ignore',
      detached: !isolatedProfile,
      windowsHide: false,
    });
    if (!isolatedProfile) {
      child.unref();
    }
    this.activeIsolated = isolatedProfile;
    this.activeWindowHwnd = null;
    this.childProc = isolatedProfile ? child : null;
    this.childPid = isolatedProfile ? (child.pid ?? null) : null;

    let exitedEarly = false;
    child.once('exit', () => {
      if (isolatedProfile && this.childProc === child) {
        exitedEarly = true;
        this.childProc = null;
        this.childPid = null;
      }
    });

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      await delay(250);
      // In isolated mode, process exit means launch failed; in default profile mode,
      // Chrome's launcher stub exits right after forwarding --app=<url> to the main process.
      if (isolatedProfile && this.childProc !== child && exitedEarly) {
        break;
      }

      const currentSources = await capturer
        .getSources({
          types: ['window'],
          thumbnailSize: { width: 1, height: 1 },
        })
        .catch(() => []);

      const newWindows = currentSources.filter(
        (s) => !beforeIds.has(s.id) && !isIgnoredWindowTitle(s.name)
      );

      if (newWindows.length > 0) {
        newWindows.sort(
          (a, b) =>
            scoreNewWindowSource(b.name, preferredTitle, hostname, browser.name) -
            scoreNewWindowSource(a.name, preferredTitle, hostname, browser.name)
        );
        const chosen = newWindows[0]!;
        const hwndMatch = /^window:(\d+):/.exec(chosen.id);
        this.activeWindowHwnd = hwndMatch?.[1] ?? null;
        return {
          ok: true,
          sourceId: chosen.id,
          sourceName: chosen.name,
          browserName: browser.name,
          pid: isolatedProfile ? child.pid : undefined,
        };
      }
    }

    await this.close();
    return {
      ok: false,
      error: `Timed out waiting for ${browser.name} Watch Browser window to appear.`,
    };
  }

  private async openElectronFallbackWindow(
    safeUrl: string,
    titleHint: string
  ): Promise<WatchBrowserLaunchResult> {
    const BrowserWindow = this.BrowserWindowCtor!;
    const sessionNs = this.sessionNs!;
    const watchSession = sessionNs.fromPartition('ephemeral-nullmesh-watch-browser', {
      cache: false,
    });

    const win = new BrowserWindow({
      width: 1280,
      height: 720,
      autoHideMenuBar: true,
      backgroundColor: '#0e1015',
      title: `NullMesh Watch Browser — ${titleHint}`,
      webPreferences: {
        session: watchSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });

    win.setContentProtection(false);
    this.fallbackWindow = win;
    win.once('closed', () => {
      if (this.fallbackWindow === win) {
        this.fallbackWindow = null;
      }
      void watchSession.clearStorageData().catch(() => {});
      void watchSession.clearCache().catch(() => {});
    });

    await win.loadURL(safeUrl).catch(() => {});
    if (win.isDestroyed()) {
      return { ok: false, error: 'Watch Browser window was closed before loading.' };
    }

    const sourceId = win.getMediaSourceId();
    const sourceName = win.getTitle() || `NullMesh Watch Browser — ${titleHint}`;
    return {
      ok: true,
      sourceId,
      sourceName,
      browserName: 'NullMesh Browser',
    };
  }

  async close(): Promise<void> {
    const proc = this.childProc;
    const pid = this.childPid;
    const wasIsolated = this.activeIsolated;
    const hwnd = this.activeWindowHwnd;
    this.childProc = null;
    this.childPid = null;
    this.activeIsolated = false;
    this.activeWindowHwnd = null;

    if (wasIsolated && pid) {
      if (process.platform === 'win32') {
        await new Promise<void>((resolve) => {
          execFile(
            'taskkill',
            ['/PID', String(pid), '/T', '/F'],
            { timeout: 1500, windowsHide: true },
            () => resolve()
          );
        });
      } else if (proc) {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
        await delay(250);
      }
    } else if (!wasIsolated && hwnd && /^\d+$/.test(hwnd) && process.platform === 'win32') {
      // Close only the specific Watch Browser HWND (WM_CLOSE) without touching the user's normal Chrome tabs
      const psScript =
        `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class NMWin{[DllImport("user32.dll")]public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);}';` +
        `[NMWin]::PostMessage([IntPtr]${hwnd}, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null`;
      await new Promise<void>((resolve) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
          { timeout: 1500, windowsHide: true },
          () => resolve()
        );
      });
    } else if (wasIsolated && proc) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }

    if (this.fallbackWindow && !this.fallbackWindow.isDestroyed()) {
      try {
        this.fallbackWindow.destroy();
      } catch {
        // ignore
      }
      this.fallbackWindow = null;
    }
  }
}
