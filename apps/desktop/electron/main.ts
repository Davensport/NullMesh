import nodeCrypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  safeStorage,
  screen,
  session,
} from 'electron';
import {
  createSignalingServer,
  type NullMeshSignalingServer,
} from '@nullmesh/signaling';
import desktopPkg from '../package.json';
import {
  createEphemeralRuntimeDir,
  getZeroTraceChromiumSwitches,
  scrubAndRemoveDirSync,
} from './zeroTraceRuntime.js';
import {
  listDesktopCaptureSources,
  probePlatformMediaCapabilities,
  registerUnrestrictedDisplayMediaHandler,
} from './platformCapture.js';
import {
  NativeAudioLoopbackManager,
  type LoopbackStartOptions,
} from './nativeAudioLoopback.js';
import { PublicTunnelManager } from './publicTunnel.js';
import { MusicBotManager } from './musicBot.js';
import {
  loadLocalPreferences,
  loadSoundboardClips,
  saveLocalPreferences,
  saveSoundboardClips,
  scrubAndDeleteLocalPreferences,
  scrubAndDeleteSoundboardClips,
  type LocalPreferences,
  type SavedSoundboardClip,
} from './localPreferences.js';
import {
  createPlatformVaultAdapter,
  loadRoomVault,
  saveRoomVault,
  scrubAndDeleteRoomVault,
  type SavedPermanentRoom,
} from './roomVault.js';
import type { VoiceHudAction, VoiceHudStatePayload } from './voiceHudTypes.js';
import {
  fetchLiveSportsSnapshot,
  recognizeParlayImage,
  shutdownParlayOcrWorker,
} from './parlayTracker.js';
import { KeyHoldMonitor } from './keyHoldMonitor.js';
import {
  SupernodeSfu,
  type SupernodeSignalMessage,
  type SupernodeStatsSnapshot,
} from './supernodeSfu.js';
import type { ParlaySport } from '@nullmesh/core';

// Consume any in-memory auto-rejoin room payload handed over across an update relaunch.
let pendingResumeRoomJson: string | null = null;
if (typeof process.env.NULLMESH_RESUME_ROOM === 'string' && process.env.NULLMESH_RESUME_ROOM.length > 0) {
  try {
    pendingResumeRoomJson = Buffer.from(process.env.NULLMESH_RESUME_ROOM, 'base64url').toString('utf8');
  } catch {
    pendingResumeRoomJson = null;
  }
  delete process.env.NULLMESH_RESUME_ROOM;
}

// 1. Configure zero-trace ephemeral paths & Chromium switches BEFORE app.whenReady()
const runtimeDir = createEphemeralRuntimeDir(process.platform, process.env);
if (process.platform === 'win32') {
  app.setAppUserModelId('com.nullmesh.desktop');
}
app.setPath('userData', path.join(runtimeDir.dir, 'u'));
app.setPath('sessionData', path.join(runtimeDir.dir, 's'));
app.setPath('cache', path.join(runtimeDir.dir, 'c'));
app.setPath('crashDumps', path.join(runtimeDir.dir, 'd'));
app.setPath('logs', path.join(runtimeDir.dir, 'l'));

for (const sw of getZeroTraceChromiumSwitches(process.platform, process.env)) {
  if (sw.value !== undefined) {
    app.commandLine.appendSwitch(sw.flag, sw.value);
  } else {
    app.commandLine.appendSwitch(sw.flag);
  }
}

let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let hudClickThrough = false;
let lastHudBounds: { x: number; y: number } | null = null;
let lastHudState: VoiceHudStatePayload | null = null;
const popoutWindows = new Map<string, BrowserWindow>();
let ephemeralSession: Electron.Session | null = null;
let pendingDisplaySourceId: string | null = null;
let embeddedSignaling: NullMeshSignalingServer | null = null;
let activeSupernode: SupernodeSfu | null = null;
let registeredPttAccelerator: string | null = null;
let registeredMuteAccelerator: string | null = null;
let registeredDeafenAccelerator: string | null = null;
let registeredDebugLogAccelerator: string | null = null;
let pttReleaseTimer: NodeJS.Timeout | null = null;
let scrubbedOnExit = false;
const nativeLoopbacks = new Map<string, NativeAudioLoopbackManager>();
const publicTunnel = new PublicTunnelManager();
const musicBot = new MusicBotManager();
const ptmMonitor = new KeyHoldMonitor((pressed) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('nullmesh:ptm-event', pressed);
  }
});

const activeFileReceiveStreams = new Map<
  string,
  { fd: number; filePath: string; hash: nodeCrypto.Hash; bytesWritten: number }
>();

function sanitizeSuggestedFilename(name: string): string {
  const base = path.basename(String(name || 'received-file').trim());
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.\.+/g, '.')
    .trim();
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned.slice(0, 200) : 'received-file';
}

function abortFileReceiveStreamById(streamId: string): void {
  const entry = activeFileReceiveStreams.get(streamId);
  if (!entry) return;
  activeFileReceiveStreams.delete(streamId);
  try {
    fs.closeSync(entry.fd);
  } catch {
    // ignore
  }
  try {
    if (fs.existsSync(entry.filePath)) {
      fs.unlinkSync(entry.filePath);
    }
  } catch {
    // ignore
  }
}

function abortAllActiveFileReceiveStreams(): void {
  for (const streamId of Array.from(activeFileReceiveStreams.keys())) {
    abortFileReceiveStreamById(streamId);
  }
}

function stopNativeLoopback(streamKey?: string): void {
  if (streamKey !== undefined) {
    const existing = nativeLoopbacks.get(streamKey);
    if (existing) {
      existing.stop();
      nativeLoopbacks.delete(streamKey);
    }
    return;
  }
  for (const mgr of nativeLoopbacks.values()) {
    mgr.stop();
  }
  nativeLoopbacks.clear();
}

function performFinalScrubSync(): { scrubbedFiles: number; scrubbedBytes: number } {
  if (scrubbedOnExit) {
    return { scrubbedFiles: 0, scrubbedBytes: 0 };
  }
  scrubbedOnExit = true;
  ptmMonitor.stop();
  stopNativeLoopback();
  musicBot.stop();
  publicTunnel.stop();
  globalShortcut.unregisterAll();
  const res = scrubAndRemoveDirSync(runtimeDir.dir);
  return {
    scrubbedFiles: res.filesScrubbed,
    scrubbedBytes: res.bytesScrubbed,
  };
}

function closeVoiceHudWindow(notifyMain = false): void {
  const win = hudWindow;
  hudWindow = null;
  hudClickThrough = false;
  if (win && !win.isDestroyed()) {
    win.destroy();
  }
  if (notifyMain && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('nullmesh:voice-hud-action', {
      type: 'closed',
    } satisfies VoiceHudAction);
  }
}

function applyHudClickThrough(enabled: boolean): void {
  hudClickThrough = enabled;
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.setIgnoreMouseEvents(enabled, { forward: true });
    try {
      hudWindow.setFocusable(!enabled);
    } catch {
      // Ignore platforms/WMs that disallow toggling focusability dynamically
    }
  }
  if (lastHudState) {
    lastHudState = { ...lastHudState, clickThrough: enabled };
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.webContents.send('nullmesh:voice-hud-state', lastHudState);
    }
  }
}

async function openVoiceHudWindow(): Promise<{ open: boolean; clickThrough: boolean }> {
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.showInactive();
    return { open: true, clickThrough: hudClickThrough };
  }

  let posX = 20;
  let posY = 20;
  try {
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay();
    const validLast =
      lastHudBounds &&
      displays.some((d) => {
        const wa = d.workArea;
        return (
          lastHudBounds!.x >= wa.x - 120 &&
          lastHudBounds!.x <= wa.x + wa.width - 40 &&
          lastHudBounds!.y >= wa.y - 40 &&
          lastHudBounds!.y <= wa.y + wa.height - 40
        );
      });
    if (validLast && lastHudBounds) {
      posX = lastHudBounds.x;
      posY = lastHudBounds.y;
    } else if (primary?.workArea) {
      posX = primary.workArea.x + 20;
      posY = primary.workArea.y + 20;
    }
  } catch {
    // Fall back to default coordinates
  }

  hudClickThrough = false;
  const created = new BrowserWindow({
    width: 248,
    height: 140,
    x: posX,
    y: posY,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    icon: resolveAppIconPath(),
    title: 'NullMesh Voice HUD',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      session: ephemeralSession ?? undefined,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: process.env.NODE_ENV === 'development',
    },
  });

  hudWindow = created;
  created.setContentProtection(false);
  try {
    created.setAlwaysOnTop(true, process.platform === 'win32' ? 'screen-saver' : 'floating');
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    created.setAlwaysOnTop(true);
  }

  created.on('moved', () => {
    if (created.isDestroyed()) return;
    const b = created.getBounds();
    lastHudBounds = { x: b.x, y: b.y };
  });

  created.on('closed', () => {
    if (hudWindow !== created) return;
    hudWindow = null;
    hudClickThrough = false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nullmesh:voice-hud-action', {
        type: 'closed',
      } satisfies VoiceHudAction);
    }
  });

  created.once('ready-to-show', () => {
    if (!created.isDestroyed()) {
      created.showInactive();
    }
  });

  const devUrl = process.env.NULLMESH_DEV_URL;
  if (devUrl) {
    const sep = devUrl.includes('?') ? '&' : '?';
    await created.loadURL(`${devUrl}${sep}view=hud`);
  } else {
    const indexHtml = path.join(__dirname, '../dist/index.html');
    await created.loadFile(indexHtml, { query: { view: 'hud' } });
  }

  if (!created.isDestroyed() && lastHudState) {
    created.webContents.send('nullmesh:voice-hud-state', {
      ...lastHudState,
      clickThrough: hudClickThrough,
    });
  }

  return {
    open: Boolean(hudWindow && !hudWindow.isDestroyed()),
    clickThrough: hudClickThrough,
  };
}

function resolveAppIconPath(): string | undefined {
  const file = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidate = path.join(__dirname, '../assets', file);
  return fs.existsSync(candidate) ? candidate : undefined;
}

async function createMainWindow(): Promise<void> {
  // Non-persistent in-memory partition: cache disabled, zero disk cookies/storage
  ephemeralSession = session.fromPartition('ephemeral-nullmesh', { cache: false });

  // Grant mic/cam/display permissions seamlessly without persisting permission DB
  ephemeralSession.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed =
      permission === 'media' ||
      permission === 'display-capture' ||
      permission === 'speaker-selection' ||
      permission === 'fullscreen' ||
      permission === 'mediaKeySystem' ||
      permission === 'clipboard-sanitized-write';
    callback(allowed);
  });

  registerUnrestrictedDisplayMediaHandler(
    ephemeralSession,
    () => pendingDisplaySourceId,
    () => {
      pendingDisplaySourceId = null;
    }
  );

  const appIcon = resolveAppIconPath();

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0e1015',
    fullscreenable: true,
    icon: appIcon,
    title: `NullMesh v${desktopPkg.version} — Ephemeral P2P Encrypted Voice & Stage`,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      session: ephemeralSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: process.env.NODE_ENV === 'development',
    },
  });

  // Explicitly ensure zero capture-blocking / DRM blackout
  mainWindow.setContentProtection(false);
  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.flashFrame(false);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ frameName }) => {
    if (frameName.startsWith('nullmesh-popout-')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 960,
          height: 540,
          minWidth: 360,
          minHeight: 220,
          alwaysOnTop: true,
          autoHideMenuBar: true,
          backgroundColor: '#0b0d12',
          fullscreenable: true,
          icon: appIcon,
          title: 'NullMesh Stream Pop-Out',
          webPreferences: {
            session: ephemeralSession ?? undefined,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
          },
        },
      };
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-create-window', (childWin, details) => {
    childWin.setContentProtection(false);
    const key = details.frameName || `popout-${Date.now()}`;
    const existing = popoutWindows.get(key);
    if (existing && !existing.isDestroyed()) {
      existing.destroy();
    }
    popoutWindows.set(key, childWin);
    childWin.on('closed', () => {
      if (popoutWindows.get(key) === childWin) {
        popoutWindows.delete(key);
      }
    });
  });

  const devUrl = process.env.NULLMESH_DEV_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    const indexHtml = path.join(__dirname, '../dist/index.html');
    await mainWindow.loadFile(indexHtml);
  }

  mainWindow.on('closed', () => {
    closeVoiceHudWindow(false);
    for (const child of popoutWindows.values()) {
      if (!child.isDestroyed()) child.destroy();
    }
    popoutWindows.clear();
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('nullmesh:platform-info', async () => {
    return probePlatformMediaCapabilities(runtimeDir.isRamBacked);
  });

  ipcMain.handle('nullmesh:list-sources', async () => {
    return listDesktopCaptureSources();
  });

  ipcMain.handle('nullmesh:select-source', (_event, sourceId: string | null) => {
    pendingDisplaySourceId = sourceId;
  });

  ipcMain.handle('nullmesh:set-ptt-hotkey', (_event, accelerator: string | null) => {
    if (registeredPttAccelerator) {
      globalShortcut.unregister(registeredPttAccelerator);
      registeredPttAccelerator = null;
    }
    if (!accelerator) return true;

    try {
      const ok = globalShortcut.register(accelerator, () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send('nullmesh:ptt-event', true);
        if (pttReleaseTimer) clearTimeout(pttReleaseTimer);
        // Electron globalShortcut fires on keydown; hold gate open for 260ms repeat window
        pttReleaseTimer = setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('nullmesh:ptt-event', false);
          }
        }, 260);
      });
      if (ok) {
        registeredPttAccelerator = accelerator;
      }
      return ok;
    } catch {
      return false;
    }
  });

  ipcMain.handle('nullmesh:set-ptm-hotkey', (_event, accelerator: string | null) => {
    return ptmMonitor.setBinding(accelerator);
  });

  const bindToggleHotkey = (
    current: string | null,
    accelerator: string | null,
    action: 'toggle-mute' | 'toggle-deafen' | 'export-debug-log'
  ): { ok: boolean; bound: string | null } => {
    if (current) {
      globalShortcut.unregister(current);
    }
    const clean = accelerator?.trim() ?? '';
    if (!clean) {
      return { ok: true, bound: null };
    }
    try {
      const ok = globalShortcut.register(clean, () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send('nullmesh:hotkey-action', action);
      });
      return { ok, bound: ok ? clean : null };
    } catch {
      return { ok: false, bound: null };
    }
  };

  ipcMain.handle('nullmesh:set-mute-hotkey', (_event, accelerator: string | null) => {
    const res = bindToggleHotkey(registeredMuteAccelerator, accelerator, 'toggle-mute');
    registeredMuteAccelerator = res.bound;
    return res.ok;
  });

  ipcMain.handle('nullmesh:set-deafen-hotkey', (_event, accelerator: string | null) => {
    const res = bindToggleHotkey(registeredDeafenAccelerator, accelerator, 'toggle-deafen');
    registeredDeafenAccelerator = res.bound;
    return res.ok;
  });

  ipcMain.handle('nullmesh:set-debug-log-hotkey', (_event, accelerator: string | null) => {
    const res = bindToggleHotkey(
      registeredDebugLogAccelerator,
      accelerator,
      'export-debug-log'
    );
    registeredDebugLogAccelerator = res.bound;
    return res.ok;
  });

  ipcMain.handle(
    'nullmesh:save-debug-log',
    (_event, payload: { filename: string; content: string }) => {
      const downloadsDir = app.getPath('downloads');
      const cleanName = path
        .basename(payload.filename || 'nullmesh-debug.txt')
        .replace(/[<>:"/\\|?*]+/g, '-');
      const finalName = cleanName.endsWith('.txt') ? cleanName : `${cleanName}.txt`;
      const fullPath = path.join(downloadsDir, finalName);
      fs.mkdirSync(downloadsDir, { recursive: true });
      fs.writeFileSync(fullPath, payload.content, { encoding: 'utf8', mode: 0o600 });
      return { saved: true, filename: finalName, filePath: fullPath };
    }
  );

  const fetchPackageJsonVersion = (
    url: string,
    headers: Record<string, string>
  ): Promise<string | null> =>
    new Promise((resolve) => {
      const req = https.get(url, { timeout: 4500, headers }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 32_768) body += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body) as { version?: unknown };
            resolve(typeof parsed.version === 'string' ? parsed.version.trim() : null);
          } catch {
            resolve(null);
          }
        });
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => resolve(null));
    });

  const resolveRepoRootAndScript = (): { repoRoot: string; scriptPath: string } => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const scriptName =
      process.platform === 'win32'
        ? 'update-and-launch-windows.cmd'
        : 'update-and-launch-linux.sh';
    return {
      repoRoot,
      scriptPath: path.join(repoRoot, 'scripts', scriptName),
    };
  };

  ipcMain.handle('nullmesh:check-update', async () => {
    const currentVersion = desktopPkg.version;
    const isNewer = (latest: string, current: string): boolean => {
      const a = latest.split('.').map((n) => Number.parseInt(n, 10) || 0);
      const b = current.split('.').map((n) => Number.parseInt(n, 10) || 0);
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const av = a[i] ?? 0;
        const bv = b[i] ?? 0;
        if (av !== bv) return av > bv;
      }
      return false;
    };

    // Query GitHub Contents API first (bypasses CDN edge caching), then raw.githubusercontent.com fallback
    let latestVersion = await fetchPackageJsonVersion(
      'https://api.github.com/repos/Davensport/NullMesh/contents/package.json?ref=main',
      {
        Accept: 'application/vnd.github.raw+json',
        'User-Agent': 'NullMesh-Desktop',
        'Cache-Control': 'no-cache',
      }
    );
    if (!latestVersion) {
      latestVersion = await fetchPackageJsonVersion(
        `https://raw.githubusercontent.com/Davensport/NullMesh/main/package.json?t=${Date.now()}`,
        { 'Cache-Control': 'no-store' }
      );
    }

    const { scriptPath } = resolveRepoRootAndScript();
    return {
      updateAvailable: Boolean(latestVersion && isNewer(latestVersion, currentVersion)),
      currentVersion,
      latestVersion,
      canSelfUpdate: fs.existsSync(scriptPath),
    };
  });

  ipcMain.handle('nullmesh:consume-resume-room', () => {
    const out = pendingResumeRoomJson;
    pendingResumeRoomJson = null;
    return out;
  });

  ipcMain.handle(
    'nullmesh:install-update-and-relaunch',
    async (_event, resumeRoomJson?: string | null) => {
      const { repoRoot, scriptPath } = resolveRepoRootAndScript();
      if (!fs.existsSync(scriptPath)) {
        return { ok: false, error: 'Updater script not found in this installation.' };
      }
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        NULLMESH_AUTO_RELAUNCH: '1',
        NULLMESH_PARENT_PID: String(process.pid),
      };
      if (
        typeof resumeRoomJson === 'string' &&
        resumeRoomJson.length > 0 &&
        resumeRoomJson.length <= 32_768
      ) {
        childEnv.NULLMESH_RESUME_ROOM = Buffer.from(resumeRoomJson, 'utf8').toString('base64url');
      }

      try {
        const child =
          process.platform === 'win32'
            ? spawn(
                'cmd.exe',
                ['/d', '/c', 'start "NullMesh Updater" cmd.exe /d /c "%NULLMESH_UPDATER_SCRIPT%"'],
                {
                  cwd: repoRoot,
                  env: {
                    ...childEnv,
                    NULLMESH_UPDATER_SCRIPT: scriptPath,
                  },
                  detached: true,
                  stdio: 'ignore',
                  windowsHide: true,
                  windowsVerbatimArguments: true,
                }
              )
            : spawn('bash', [scriptPath], {
                cwd: repoRoot,
                env: childEnv,
                detached: true,
                stdio: 'ignore',
              });
        child.unref();
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to launch updater script.',
        };
      }

      setTimeout(() => {
        app.quit();
      }, 150);
      return { ok: true };
    }
  );

  ipcMain.handle(
    'nullmesh:start-embedded-signaling',
    async (_event, host = '127.0.0.1', port = 8443) => {
      if (!embeddedSignaling) {
        try {
          embeddedSignaling = await createSignalingServer({ host, port });
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === 'EADDRINUSE' && port !== 0) {
            embeddedSignaling = await createSignalingServer({ host, port: 0 });
          } else {
            throw err;
          }
        }
      }
      const metrics = embeddedSignaling.getMetrics();
      return {
        running: true,
        url: embeddedSignaling.url,
        port: embeddedSignaling.port,
        activeRooms: metrics.activeRooms,
        activePeers: metrics.activePeers,
      };
    }
  );

  ipcMain.handle('nullmesh:stop-embedded-signaling', async () => {
    if (embeddedSignaling) {
      await embeddedSignaling.destroy();
      embeddedSignaling = null;
    }
  });

  ipcMain.handle('nullmesh:read-clipboard', () => {
    try {
      return clipboard.readText();
    } catch {
      return '';
    }
  });

  ipcMain.handle('nullmesh:write-clipboard', (_event, text: string) => {
    try {
      clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle(
    'nullmesh:start-native-audio-loopback',
    async (_event, options?: LoopbackStartOptions) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { active: false, backend: 'none', error: 'No active window' };
      }
      const key = options?.streamKey || '';
      stopNativeLoopback(key);
      const mgr = new NativeAudioLoopbackManager(options?.streamKey);
      nativeLoopbacks.set(key, mgr);
      return mgr.start(
        mainWindow.webContents,
        () => new Set([process.pid, ...app.getAppMetrics().map((m) => m.pid)]),
        options
      );
    }
  );

  ipcMain.handle('nullmesh:list-audio-apps', async () => {
    const helper = new NativeAudioLoopbackManager();
    return helper.listLinuxAudioApps(
      () => new Set([process.pid, ...app.getAppMetrics().map((m) => m.pid)])
    );
  });

  ipcMain.handle('nullmesh:stop-native-audio-loopback', (_event, streamKey?: string) => {
    stopNativeLoopback(streamKey);
  });

  ipcMain.handle('nullmesh:flash-attention', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
      mainWindow.flashFrame(true);
      return true;
    }
    return false;
  });

  ipcMain.handle('nullmesh:music-check-deps', () => {
    return musicBot.checkDependencies();
  });

  ipcMain.handle('nullmesh:music-install-deps', async () => {
    return musicBot.installDependenciesWindows();
  });

  ipcMain.handle('nullmesh:music-resolve', async (_event, query: string, requestedBy: string) => {
    return musicBot.resolveTrack(query, requestedBy);
  });

  ipcMain.handle('nullmesh:music-play', async (_event, url: string) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, playId: 0, error: 'No active window' };
    }
    return musicBot.playTrack(url, mainWindow.webContents);
  });

  ipcMain.handle('nullmesh:music-pause', (_event, paused: boolean) => {
    musicBot.setPaused(paused, mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : undefined);
  });

  ipcMain.handle('nullmesh:music-stop', () => {
    musicBot.stop(mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : undefined);
  });

  ipcMain.handle('nullmesh:start-public-tunnel', async (_event, port = 8443) => {
    return publicTunnel.start(port);
  });

  ipcMain.handle('nullmesh:stop-public-tunnel', () => {
    publicTunnel.stop();
  });

  ipcMain.handle('nullmesh:set-popout-pin', (_event, frameName: string, alwaysOnTop: boolean) => {
    const child = popoutWindows.get(frameName);
    if (!child || child.isDestroyed()) return false;
    child.setAlwaysOnTop(Boolean(alwaysOnTop));
    return true;
  });

  ipcMain.handle('nullmesh:voice-hud-set-open', async (_event, open: boolean) => {
    if (open) {
      return openVoiceHudWindow();
    }
    closeVoiceHudWindow(false);
    return { open: false, clickThrough: false };
  });

  ipcMain.handle('nullmesh:voice-hud-set-click-through', (_event, enabled: boolean) => {
    applyHudClickThrough(Boolean(enabled));
    return hudClickThrough;
  });

  ipcMain.on('nullmesh:voice-hud-update', (_event, payload: VoiceHudStatePayload) => {
    lastHudState = { ...payload, clickThrough: hudClickThrough };
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.webContents.send('nullmesh:voice-hud-state', lastHudState);
    }
  });

  ipcMain.on('nullmesh:voice-hud-resize', (_event, rawHeight: number) => {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    const clamped = Number.isFinite(rawHeight)
      ? Math.max(64, Math.min(460, Math.round(rawHeight)))
      : 120;
    const [w = 248, curH = 0] = hudWindow.getSize();
    if (Math.abs(curH - clamped) >= 2) {
      hudWindow.setContentSize(w, clamped);
    }
  });

  ipcMain.on('nullmesh:voice-hud-action', (_event, action: VoiceHudAction) => {
    if (!action || typeof action.type !== 'string') return;
    if (action.type === 'close') {
      closeVoiceHudWindow(true);
      return;
    }
    if (action.type === 'toggle-click-through') {
      applyHudClickThrough(!hudClickThrough);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nullmesh:voice-hud-action', action);
    }
  });

  ipcMain.handle('nullmesh:load-local-prefs', () => {
    return loadLocalPreferences();
  });

  ipcMain.handle('nullmesh:save-local-prefs', (_event, prefs: LocalPreferences) => {
    return saveLocalPreferences(prefs);
  });

  ipcMain.handle('nullmesh:clear-local-prefs', () => {
    return scrubAndDeleteLocalPreferences();
  });

  ipcMain.handle('nullmesh:load-soundboard', () => {
    return loadSoundboardClips();
  });

  ipcMain.handle('nullmesh:save-soundboard', (_event, clips: SavedSoundboardClip[]) => {
    return saveSoundboardClips(clips);
  });

  ipcMain.handle('nullmesh:clear-soundboard', () => {
    return scrubAndDeleteSoundboardClips();
  });

  const vaultStorage = createPlatformVaultAdapter(safeStorage);

  ipcMain.handle('nullmesh:load-room-vault', () => {
    return loadRoomVault(vaultStorage);
  });

  ipcMain.handle('nullmesh:save-room-vault', (_event, rooms: SavedPermanentRoom[]) => {
    return saveRoomVault(rooms, vaultStorage);
  });

  ipcMain.handle('nullmesh:clear-room-vault', () => {
    return scrubAndDeleteRoomVault();
  });

  ipcMain.handle(
    'nullmesh:one-off-export',
    async (
      _event,
      payload: { suggestedFilename: string; content: string; format: 'txt' | 'json' }
    ) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { saved: false, cancelled: true };
      }
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'One-Off Ephemeral Transcript Export',
        defaultPath: payload.suggestedFilename,
        filters: [
          payload.format === 'json'
            ? { name: 'JSON Transcript', extensions: ['json'] }
            : { name: 'Text Transcript', extensions: ['txt'] },
        ],
      });
      if (result.canceled || !result.filePath) {
        return { saved: false, cancelled: true };
      }
      // Single explicit user-initiated write; path is immediately discarded
      fs.writeFileSync(result.filePath, payload.content, { encoding: 'utf8', mode: 0o600 });
      return { saved: true, cancelled: false };
    }
  );

  ipcMain.handle(
    'nullmesh:file-receive-open',
    async (_event, payload: { suggestedFilename: string; fileSize: number }) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { accepted: false, cancelled: true };
      }
      const safeName = sanitizeSuggestedFilename(payload.suggestedFilename);
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save P2P File Directly (Zero Temp Files)',
        defaultPath: safeName,
      });
      if (result.canceled || !result.filePath) {
        return { accepted: false, cancelled: true };
      }
      try {
        const fd = fs.openSync(result.filePath, 'w', 0o600);
        const streamId = nodeCrypto.randomBytes(16).toString('hex');
        activeFileReceiveStreams.set(streamId, {
          fd,
          filePath: result.filePath,
          hash: nodeCrypto.createHash('sha256'),
          bytesWritten: 0,
        });
        return {
          accepted: true,
          cancelled: false,
          streamId,
          savedName: path.basename(result.filePath),
        };
      } catch (err) {
        return {
          accepted: false,
          cancelled: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  );

  ipcMain.handle(
    'nullmesh:file-receive-chunk',
    (_event, payload: { streamId: string; chunk: Uint8Array }) => {
      const entry = activeFileReceiveStreams.get(payload.streamId);
      if (!entry) {
        return { ok: false, error: 'Receive stream closed or not found' };
      }
      try {
        const buf = Buffer.from(payload.chunk.buffer, payload.chunk.byteOffset, payload.chunk.byteLength);
        if (buf.byteLength > 0) {
          fs.writeSync(entry.fd, buf);
          entry.hash.update(buf);
          entry.bytesWritten += buf.byteLength;
        }
        return { ok: true };
      } catch (err) {
        abortFileReceiveStreamById(payload.streamId);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle('nullmesh:file-receive-finish', (_event, streamId: string) => {
    const entry = activeFileReceiveStreams.get(streamId);
    if (!entry) {
      return { ok: false, error: 'Receive stream closed or not found' };
    }
    activeFileReceiveStreams.delete(streamId);
    try {
      fs.closeSync(entry.fd);
      const sha256 = entry.hash.digest('hex');
      return { ok: true, sha256, bytesWritten: entry.bytesWritten };
    } catch (err) {
      try {
        if (fs.existsSync(entry.filePath)) {
          fs.unlinkSync(entry.filePath);
        }
      } catch {
        // ignore
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('nullmesh:file-receive-abort', (_event, streamId: string) => {
    abortFileReceiveStreamById(streamId);
  });

  ipcMain.handle(
    'nullmesh:save-binary-file',
    async (_event, payload: { suggestedFilename: string; bytes: Uint8Array }) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { saved: false, cancelled: true };
      }
      const safeName = sanitizeSuggestedFilename(payload.suggestedFilename);
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save Ephemeral P2P File (Zero-Trace Export)',
        defaultPath: safeName,
      });
      if (result.canceled || !result.filePath) {
        return { saved: false, cancelled: true };
      }
      try {
        const buf = Buffer.from(payload.bytes.buffer, payload.bytes.byteOffset, payload.bytes.byteLength);
        fs.writeFileSync(result.filePath, buf, { mode: 0o600 });
        return { saved: true, cancelled: false };
      } catch (err) {
        return {
          saved: false,
          cancelled: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  );

  ipcMain.handle('nullmesh:parlay-ocr', async (_event, pngBytes: Uint8Array) => {
    return recognizeParlayImage(pngBytes);
  });

  ipcMain.handle('nullmesh:parlay-fetch-sports', async (_event, sports: ParlaySport[]) => {
    return fetchLiveSportsSnapshot(sports);
  });

  ipcMain.handle(
    'nullmesh:supernode-start',
    (
      _event,
      payload: {
        sessionId: string;
        hostPeerId: string;
        iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
      }
    ) => {
      activeSupernode?.stop();
      activeSupernode = new SupernodeSfu({
        sessionId: payload.sessionId,
        hostPeerId: payload.hostPeerId,
        iceServers: payload.iceServers,
        onSignal: (toPeerId, signal) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('nullmesh:supernode-out-signal', { toPeerId, signal });
          }
        },
      });
      return { ok: true };
    }
  );

  ipcMain.handle('nullmesh:supernode-stop', () => {
    activeSupernode?.stop();
    activeSupernode = null;
  });

  ipcMain.handle(
    'nullmesh:supernode-signal',
    async (
      _event,
      payload: { fromPeerId: string; signal: SupernodeSignalMessage }
    ) => {
      await activeSupernode?.handleSignal(payload.fromPeerId, payload.signal);
    }
  );

  ipcMain.handle(
    'nullmesh:supernode-watch',
    (
      _event,
      payload: { peerId: string; hiddenStreamIds: string[] }
    ) => {
      activeSupernode?.setHiddenStreams(payload.peerId, payload.hiddenStreamIds);
    }
  );

  ipcMain.handle('nullmesh:supernode-ensure-subscriber', (_event, peerId: string) => {
    activeSupernode?.ensureSubscriber(peerId);
  });

  ipcMain.handle('nullmesh:supernode-remove-peer', (_event, peerId: string) => {
    activeSupernode?.removePeer(peerId);
  });

  ipcMain.handle('nullmesh:supernode-stats', (): SupernodeStatsSnapshot | null => {
    return activeSupernode?.getStats() ?? null;
  });

  ipcMain.handle('nullmesh:panic-wipe', async (_event, quitAfterWipe = false) => {
    closeVoiceHudWindow(false);
    lastHudState = null;
    ptmMonitor.stop();
    stopNativeLoopback();
    abortAllActiveFileReceiveStreams();
    void shutdownParlayOcrWorker();
    activeSupernode?.stop();
    activeSupernode = null;
    musicBot.stop(mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : undefined);
    publicTunnel.stop();
    scrubAndDeleteRoomVault();
    for (const child of popoutWindows.values()) {
      if (!child.isDestroyed()) child.destroy();
    }
    popoutWindows.clear();
    if (pttReleaseTimer) {
      clearTimeout(pttReleaseTimer);
      pttReleaseTimer = null;
    }
    if (registeredPttAccelerator) {
      globalShortcut.unregister(registeredPttAccelerator);
      registeredPttAccelerator = null;
    }
    if (registeredMuteAccelerator) {
      globalShortcut.unregister(registeredMuteAccelerator);
      registeredMuteAccelerator = null;
    }
    if (registeredDeafenAccelerator) {
      globalShortcut.unregister(registeredDeafenAccelerator);
      registeredDeafenAccelerator = null;
    }
    if (registeredDebugLogAccelerator) {
      globalShortcut.unregister(registeredDebugLogAccelerator);
      registeredDebugLogAccelerator = null;
    }

    if (embeddedSignaling) {
      await embeddedSignaling.destroy();
      embeddedSignaling = null;
    }

    try {
      clipboard.clear();
    } catch {
      // ignore
    }

    if (ephemeralSession) {
      try {
        await ephemeralSession.clearStorageData();
        await ephemeralSession.clearCache();
        await ephemeralSession.clearHostResolverCache();
      } catch {
        // ignore
      }
    }

    if (quitAfterWipe) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.destroy();
      }
      const scrub = performFinalScrubSync();
      app.exit(0);
      return scrub;
    }

    return { scrubbedFiles: 0, scrubbedBytes: 0 };
  });
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  if (url.startsWith('nullmesh://join') && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('nullmesh:deep-link', url);
  }
});

app.whenReady().then(async () => {
  registerIpcHandlers();
  await createMainWindow();
  const argInvite = process.argv.find((a) => a.startsWith('nullmesh://join'));
  if (argInvite && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.once('did-finish-load', () => {
      mainWindow?.webContents.send('nullmesh:deep-link', argInvite);
    });
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', async () => {
  closeVoiceHudWindow(false);
  ptmMonitor.stop();
  stopNativeLoopback();
  abortAllActiveFileReceiveStreams();
  void shutdownParlayOcrWorker();
  activeSupernode?.stop();
  activeSupernode = null;
  musicBot.stop();
  publicTunnel.stop();
  if (embeddedSignaling) {
    await embeddedSignaling.destroy();
    embeddedSignaling = null;
  }
});

app.on('will-quit', () => {
  performFinalScrubSync();
});

process.on('SIGINT', () => {
  performFinalScrubSync();
  process.exit(0);
});

process.on('SIGTERM', () => {
  performFinalScrubSync();
  process.exit(0);
});
