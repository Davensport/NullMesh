import { contextBridge, ipcRenderer } from 'electron';
import type { PlatformCaptureInfo, MusicTrackInfo, LiveGameSnapshot, ParlaySport } from '@nullmesh/core';
import type { DesktopCaptureSourceItem } from './platformCapture.js';
import type {
  LoopbackStartOptions,
  LoopbackStartResult,
} from './nativeAudioLoopback.js';
import type { PipeWireAudioApp } from './pipewireExclusion.js';
import type { PublicTunnelResult } from './publicTunnel.js';
import type { MusicBotDepsStatus, MusicBotRuntimeEvent } from './musicBot.js';
import type {
  LocalPreferences,
  LocalPreferencesLoadResult,
  SavedSoundboardClip,
} from './localPreferences.js';
import type { RoomVaultLoadResult, SavedPermanentRoom } from './roomVault.js';
import type { VoiceHudAction, VoiceHudStatePayload } from './voiceHudTypes.js';
import type { KeyHoldBackend } from './keyHoldMonitor.js';
import type { SupernodeSignalMessage, SupernodeStatsSnapshot } from './supernodeSfu.js';

export type { VoiceHudAction, VoiceHudStatePayload };

export interface EmbeddedSignalingStatus {
  running: boolean;
  url: string | null;
  port: number;
  activeRooms: number;
  activePeers: number;
}

export interface NullMeshDesktopAPI {
  isElectron: true;
  getPlatformInfo(): Promise<PlatformCaptureInfo>;
  listCaptureSources(): Promise<DesktopCaptureSourceItem[]>;
  selectDisplaySource(sourceId: string | null): Promise<void>;
  setPttHotkey(accelerator: string | null): Promise<boolean>;
  onPttStateChange(listener: (pressed: boolean) => void): () => void;
  setPtmHotkey(
    accelerator: string | null
  ): Promise<{ ok: boolean; globalActive: boolean; backend: KeyHoldBackend }>;
  onPtmStateChange(listener: (pressed: boolean) => void): () => void;
  setMuteHotkey(accelerator: string | null): Promise<boolean>;
  setDeafenHotkey(accelerator: string | null): Promise<boolean>;
  setDebugLogHotkey(accelerator: string | null): Promise<boolean>;
  onHotkeyAction(
    listener: (action: 'toggle-mute' | 'toggle-deafen' | 'export-debug-log') => void
  ): () => void;
  saveDebugLogToDownloads(payload: {
    filename: string;
    content: string;
  }): Promise<{ saved: boolean; filename: string; filePath: string }>;
  checkForUpdate(): Promise<{
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string | null;
    canSelfUpdate?: boolean;
  }>;
  consumeResumeRoom(): Promise<string | null>;
  installUpdateAndRelaunch(
    resumeRoomJson?: string | null
  ): Promise<{ ok: boolean; error?: string }>;
  flashAttention(): Promise<boolean>;
  startEmbeddedSignaling(host?: string, port?: number): Promise<EmbeddedSignalingStatus>;
  stopEmbeddedSignaling(): Promise<void>;
  startNativeAudioLoopback(options?: LoopbackStartOptions): Promise<LoopbackStartResult>;
  stopNativeAudioLoopback(streamKey?: string): Promise<void>;
  listAudioApplications(): Promise<PipeWireAudioApp[]>;
  startPublicTunnel(port?: number): Promise<PublicTunnelResult>;
  stopPublicTunnel(): Promise<void>;
  loadLocalPrefs(): Promise<LocalPreferencesLoadResult>;
  saveLocalPrefs(prefs: LocalPreferences): Promise<LocalPreferences>;
  clearLocalPrefs(): Promise<{ scrubbed: boolean }>;
  loadSoundboardClips(): Promise<SavedSoundboardClip[]>;
  saveSoundboardClips(clips: SavedSoundboardClip[]): Promise<SavedSoundboardClip[]>;
  clearSoundboardClips(): Promise<{ scrubbed: boolean }>;
  loadRoomVault(): Promise<RoomVaultLoadResult>;
  saveRoomVault(
    rooms: SavedPermanentRoom[]
  ): Promise<{ ok: boolean; rooms: SavedPermanentRoom[]; error?: string }>;
  clearRoomVault(): Promise<{ scrubbed: boolean }>;
  setPopoutPin(frameName: string, alwaysOnTop: boolean): Promise<boolean>;
  setVoiceHudOpen(open: boolean): Promise<{ open: boolean; clickThrough: boolean }>;
  setVoiceHudClickThrough(enabled: boolean): Promise<boolean>;
  updateVoiceHudState(state: VoiceHudStatePayload): void;
  resizeVoiceHud(height: number): void;
  sendVoiceHudAction(action: VoiceHudAction): void;
  onVoiceHudState(listener: (state: VoiceHudStatePayload) => void): () => void;
  onVoiceHudAction(listener: (action: VoiceHudAction) => void): () => void;
  readClipboardText(): Promise<string>;
  writeClipboardText(text: string): Promise<boolean>;
  onDeepLink(listener: (inviteUri: string) => void): () => void;
  onLoopbackPcm(listener: (pcm: Uint8Array) => void): () => void;
  onStreamLoopbackPcm(
    listener: (payload: { streamKey: string; pcm: Uint8Array }) => void
  ): () => void;
  checkMusicBotDeps(): Promise<MusicBotDepsStatus>;
  installMusicBotDeps(): Promise<MusicBotDepsStatus>;
  resolveMusicTrack(query: string, requestedBy: string): Promise<MusicTrackInfo>;
  playMusicTrack(url: string): Promise<{ ok: boolean; playId: number; error?: string }>;
  pauseMusicTrack(paused: boolean): Promise<void>;
  stopMusicTrack(): Promise<void>;
  onMusicPcm(listener: (pcm: Uint8Array) => void): () => void;
  onMusicEvent(listener: (event: MusicBotRuntimeEvent) => void): () => void;
  oneOffExport(payload: {
    suggestedFilename: string;
    content: string;
    format: 'txt' | 'json';
  }): Promise<{ saved: boolean; cancelled: boolean }>;
  openFileReceiveStream(payload: {
    suggestedFilename: string;
    fileSize: number;
  }): Promise<{
    accepted: boolean;
    cancelled: boolean;
    streamId?: string;
    savedName?: string;
    error?: string;
  }>;
  writeFileReceiveChunk(payload: {
    streamId: string;
    chunk: Uint8Array;
  }): Promise<{ ok: boolean; error?: string }>;
  finishFileReceiveStream(
    streamId: string
  ): Promise<{ ok: boolean; sha256?: string; bytesWritten?: number; error?: string }>;
  abortFileReceiveStream(streamId: string): Promise<void>;
  saveBinaryFile(payload: {
    suggestedFilename: string;
    bytes: Uint8Array;
  }): Promise<{ saved: boolean; cancelled: boolean; error?: string }>;
  parlayOcrImage(pngBytes: Uint8Array): Promise<{ ok: boolean; text: string; error?: string }>;
  fetchLiveSports(
    sports: ParlaySport[]
  ): Promise<{ games: LiveGameSnapshot[]; fetchedAtMs: number; errors: string[] }>;
  startSupernode(payload: {
    sessionId: string;
    hostPeerId: string;
    iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  }): Promise<{ ok: boolean }>;
  stopSupernode(): Promise<void>;
  supernodeSignal(payload: {
    fromPeerId: string;
    signal: SupernodeSignalMessage;
  }): Promise<void>;
  supernodeSetWatch(payload: { peerId: string; hiddenStreamIds: string[] }): Promise<void>;
  supernodeEnsureSubscriber(peerId: string): Promise<void>;
  supernodeRemovePeer(peerId: string): Promise<void>;
  getSupernodeStats(): Promise<SupernodeStatsSnapshot | null>;
  onSupernodeOutSignal(
    listener: (payload: { toPeerId: string; signal: SupernodeSignalMessage }) => void
  ): () => void;
  panicWipe(quitAfterWipe?: boolean): Promise<{ scrubbedFiles: number; scrubbedBytes: number }>;
}

// Harden renderer environment against accidental Web Storage or IndexedDB disk writes.
try {
  const blockedStorage = {
    get length() {
      return 0;
    },
    clear() {},
    getItem() {
      return null;
    },
    key() {
      return null;
    },
    removeItem() {},
    setItem() {
      throw new Error('NullMesh zero-trace policy blocks persistent Web Storage');
    },
  };
  Object.defineProperty(window, 'localStorage', { value: blockedStorage, configurable: false });
  Object.defineProperty(window, 'sessionStorage', { value: blockedStorage, configurable: false });
  Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: false });
} catch {
  // Read-only properties in hardened sandboxed contexts are fine
}

const api: NullMeshDesktopAPI = {
  isElectron: true,
  getPlatformInfo: () => ipcRenderer.invoke('nullmesh:platform-info'),
  listCaptureSources: () => ipcRenderer.invoke('nullmesh:list-sources'),
  selectDisplaySource: (sourceId) => ipcRenderer.invoke('nullmesh:select-source', sourceId),
  setPttHotkey: (accelerator) => ipcRenderer.invoke('nullmesh:set-ptt-hotkey', accelerator),
  onPttStateChange: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, pressed: boolean) => listener(pressed);
    ipcRenderer.on('nullmesh:ptt-event', handler);
    return () => ipcRenderer.removeListener('nullmesh:ptt-event', handler);
  },
  setPtmHotkey: (accelerator) => ipcRenderer.invoke('nullmesh:set-ptm-hotkey', accelerator),
  onPtmStateChange: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, pressed: boolean) => listener(pressed);
    ipcRenderer.on('nullmesh:ptm-event', handler);
    return () => ipcRenderer.removeListener('nullmesh:ptm-event', handler);
  },
  setMuteHotkey: (accelerator) => ipcRenderer.invoke('nullmesh:set-mute-hotkey', accelerator),
  setDeafenHotkey: (accelerator) => ipcRenderer.invoke('nullmesh:set-deafen-hotkey', accelerator),
  setDebugLogHotkey: (accelerator) =>
    ipcRenderer.invoke('nullmesh:set-debug-log-hotkey', accelerator),
  onHotkeyAction: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      action: 'toggle-mute' | 'toggle-deafen' | 'export-debug-log'
    ) => listener(action);
    ipcRenderer.on('nullmesh:hotkey-action', handler);
    return () => ipcRenderer.removeListener('nullmesh:hotkey-action', handler);
  },
  saveDebugLogToDownloads: (payload) => ipcRenderer.invoke('nullmesh:save-debug-log', payload),
  checkForUpdate: () => ipcRenderer.invoke('nullmesh:check-update'),
  consumeResumeRoom: () => ipcRenderer.invoke('nullmesh:consume-resume-room'),
  installUpdateAndRelaunch: (resumeRoomJson) =>
    ipcRenderer.invoke('nullmesh:install-update-and-relaunch', resumeRoomJson ?? null),
  flashAttention: () => ipcRenderer.invoke('nullmesh:flash-attention'),
  startEmbeddedSignaling: (host, port) =>
    ipcRenderer.invoke('nullmesh:start-embedded-signaling', host, port),
  stopEmbeddedSignaling: () => ipcRenderer.invoke('nullmesh:stop-embedded-signaling'),
  startNativeAudioLoopback: (options?: LoopbackStartOptions) =>
    ipcRenderer.invoke('nullmesh:start-native-audio-loopback', options),
  stopNativeAudioLoopback: (streamKey?: string) =>
    ipcRenderer.invoke('nullmesh:stop-native-audio-loopback', streamKey),
  listAudioApplications: () => ipcRenderer.invoke('nullmesh:list-audio-apps'),
  startPublicTunnel: (port) => ipcRenderer.invoke('nullmesh:start-public-tunnel', port),
  stopPublicTunnel: () => ipcRenderer.invoke('nullmesh:stop-public-tunnel'),
  loadLocalPrefs: () => ipcRenderer.invoke('nullmesh:load-local-prefs'),
  saveLocalPrefs: (prefs) => ipcRenderer.invoke('nullmesh:save-local-prefs', prefs),
  clearLocalPrefs: () => ipcRenderer.invoke('nullmesh:clear-local-prefs'),
  loadSoundboardClips: () => ipcRenderer.invoke('nullmesh:load-soundboard'),
  saveSoundboardClips: (clips) => ipcRenderer.invoke('nullmesh:save-soundboard', clips),
  clearSoundboardClips: () => ipcRenderer.invoke('nullmesh:clear-soundboard'),
  loadRoomVault: () => ipcRenderer.invoke('nullmesh:load-room-vault'),
  saveRoomVault: (rooms) => ipcRenderer.invoke('nullmesh:save-room-vault', rooms),
  clearRoomVault: () => ipcRenderer.invoke('nullmesh:clear-room-vault'),
  setPopoutPin: (frameName, alwaysOnTop) =>
    ipcRenderer.invoke('nullmesh:set-popout-pin', frameName, alwaysOnTop),
  setVoiceHudOpen: (open) => ipcRenderer.invoke('nullmesh:voice-hud-set-open', open),
  setVoiceHudClickThrough: (enabled) =>
    ipcRenderer.invoke('nullmesh:voice-hud-set-click-through', enabled),
  updateVoiceHudState: (state) => ipcRenderer.send('nullmesh:voice-hud-update', state),
  resizeVoiceHud: (height) => ipcRenderer.send('nullmesh:voice-hud-resize', height),
  sendVoiceHudAction: (action) => ipcRenderer.send('nullmesh:voice-hud-action', action),
  onVoiceHudState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: VoiceHudStatePayload) =>
      listener(state);
    ipcRenderer.on('nullmesh:voice-hud-state', handler);
    return () => ipcRenderer.removeListener('nullmesh:voice-hud-state', handler);
  },
  onVoiceHudAction: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, action: VoiceHudAction) =>
      listener(action);
    ipcRenderer.on('nullmesh:voice-hud-action', handler);
    return () => ipcRenderer.removeListener('nullmesh:voice-hud-action', handler);
  },
  readClipboardText: () => ipcRenderer.invoke('nullmesh:read-clipboard'),
  writeClipboardText: (text) => ipcRenderer.invoke('nullmesh:write-clipboard', text),
  onDeepLink: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, uri: string) => listener(uri);
    ipcRenderer.on('nullmesh:deep-link', handler);
    return () => ipcRenderer.removeListener('nullmesh:deep-link', handler);
  },
  onLoopbackPcm: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, pcm: Uint8Array) => listener(pcm);
    ipcRenderer.on('nullmesh:loopback-pcm', handler);
    return () => ipcRenderer.removeListener('nullmesh:loopback-pcm', handler);
  },
  onStreamLoopbackPcm: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { streamKey: string; pcm: Uint8Array }
    ) => listener(payload);
    ipcRenderer.on('nullmesh:loopback-pcm-stream', handler);
    return () => ipcRenderer.removeListener('nullmesh:loopback-pcm-stream', handler);
  },
  checkMusicBotDeps: () => ipcRenderer.invoke('nullmesh:music-check-deps'),
  installMusicBotDeps: () => ipcRenderer.invoke('nullmesh:music-install-deps'),
  resolveMusicTrack: (query, requestedBy) =>
    ipcRenderer.invoke('nullmesh:music-resolve', query, requestedBy),
  playMusicTrack: (url) => ipcRenderer.invoke('nullmesh:music-play', url),
  pauseMusicTrack: (paused) => ipcRenderer.invoke('nullmesh:music-pause', paused),
  stopMusicTrack: () => ipcRenderer.invoke('nullmesh:music-stop'),
  onMusicPcm: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, pcm: Uint8Array) => listener(pcm);
    ipcRenderer.on('nullmesh:music-pcm', handler);
    return () => ipcRenderer.removeListener('nullmesh:music-pcm', handler);
  },
  onMusicEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, ev: MusicBotRuntimeEvent) => listener(ev);
    ipcRenderer.on('nullmesh:music-event', handler);
    return () => ipcRenderer.removeListener('nullmesh:music-event', handler);
  },
  oneOffExport: (payload) => ipcRenderer.invoke('nullmesh:one-off-export', payload),
  openFileReceiveStream: (payload) => ipcRenderer.invoke('nullmesh:file-receive-open', payload),
  writeFileReceiveChunk: (payload) => ipcRenderer.invoke('nullmesh:file-receive-chunk', payload),
  finishFileReceiveStream: (streamId) => ipcRenderer.invoke('nullmesh:file-receive-finish', streamId),
  abortFileReceiveStream: (streamId) => ipcRenderer.invoke('nullmesh:file-receive-abort', streamId),
  saveBinaryFile: (payload) => ipcRenderer.invoke('nullmesh:save-binary-file', payload),
  parlayOcrImage: (pngBytes: Uint8Array) => ipcRenderer.invoke('nullmesh:parlay-ocr', pngBytes),
  fetchLiveSports: (sports) => ipcRenderer.invoke('nullmesh:parlay-fetch-sports', sports),
  startSupernode: (payload) => ipcRenderer.invoke('nullmesh:supernode-start', payload),
  stopSupernode: () => ipcRenderer.invoke('nullmesh:supernode-stop'),
  supernodeSignal: (payload) => ipcRenderer.invoke('nullmesh:supernode-signal', payload),
  supernodeSetWatch: (payload) => ipcRenderer.invoke('nullmesh:supernode-watch', payload),
  supernodeEnsureSubscriber: (peerId) =>
    ipcRenderer.invoke('nullmesh:supernode-ensure-subscriber', peerId),
  supernodeRemovePeer: (peerId) => ipcRenderer.invoke('nullmesh:supernode-remove-peer', peerId),
  getSupernodeStats: () => ipcRenderer.invoke('nullmesh:supernode-stats'),
  onSupernodeOutSignal: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { toPeerId: string; signal: SupernodeSignalMessage }
    ) => listener(payload);
    ipcRenderer.on('nullmesh:supernode-out-signal', handler);
    return () => ipcRenderer.removeListener('nullmesh:supernode-out-signal', handler);
  },
  panicWipe: (quitAfterWipe = false) => ipcRenderer.invoke('nullmesh:panic-wipe', quitAfterWipe),
};

contextBridge.exposeInMainWorld('nullmeshAPI', api);
