import React, { useEffect, useState } from 'react';
import { X, Monitor, AppWindow, MonitorUp, RefreshCw, Keyboard, Mic, Square, Download, Video } from 'lucide-react';
import type {
  AudioProfileId,
  PlatformCaptureInfo,
  VideoCodecPreference,
  VideoPresetId,
} from '@nullmesh/core';
import type { DesktopCaptureSourceItem } from '../../electron/platformCapture.js';
import type { PipeWireAudioApp } from '../../electron/pipewireExclusion.js';
import type { KeyHoldBackend } from '../../electron/keyHoldMonitor.js';
import {
  DEFAULT_PTM_ACCELERATOR,
  electronAcceleratorFromKeyboardEvent,
  formatAcceleratorDisplay,
  keyHoldFromKeyboardEvent,
  keyHoldFromMouseButton,
  keyHoldFromStandaloneModifierCode,
} from '../../electron/keyHoldCodec.js';
import type { AudioPipelineConfig } from '../webrtc/audioPipeline.js';
import { detectHardwareAv1Support } from '../webrtc/codecHardwareDetect.js';
import type { MeshUiState } from '../webrtc/peerMesh.js';

interface MediaSettingsModalProps {
  open: boolean;
  mode: 'settings' | 'share-picker';
  replaceStreamId?: string | null;
  state: MeshUiState;
  platformInfo: PlatformCaptureInfo | null;
  audioConfig: AudioPipelineConfig;
  micTestEnabled: boolean;
  pttAccelerator: string;
  ptmAccelerator: string;
  ptmGlobalActive?: boolean;
  ptmBackend?: KeyHoldBackend;
  muteAccelerator: string;
  deafenAccelerator: string;
  debugLogAccelerator: string;
  soundCuesEnabled: boolean;
  rememberSettings?: boolean;
  onToggleRememberSettings?: (enabled: boolean) => Promise<void> | void;
  onClose: () => void;
  onUpdateAudioConfig: (patch: Partial<AudioPipelineConfig>) => Promise<void>;
  onToggleMicTest: (enabled: boolean) => void;
  onToggleSoundCues: (enabled: boolean) => void;
  onUpdateMediaPrefs: (opts: {
    preferredCodec?: VideoCodecPreference;
    screenPresetId?: VideoPresetId;
    audioProfileId?: AudioProfileId;
    uplinkCapKbps?: number;
    maxScreenSlots?: number;
  }) => Promise<void>;
  onUpdatePttHotkey: (accel: string) => Promise<boolean | void>;
  onUpdatePtmHotkey: (accel: string) => Promise<boolean | void>;
  onRecordingHotkeyChange?: (recording: boolean) => void;
  onUpdateMuteHotkey: (accel: string) => Promise<boolean | void>;
  onUpdateDeafenHotkey: (accel: string) => Promise<boolean | void>;
  onUpdateDebugLogHotkey: (accel: string) => Promise<boolean | void>;
  onExportDebugLog?: () => void;
  onStartShareWithSource: (opts: {
    sourceId: string | null;
    sourceKind: 'screen' | 'window';
    sourceName: string | null;
    presetId: VideoPresetId;
    captureSystemAudio: boolean;
    appAudioName?: string | null;
    appAudioPid?: number | null;
  }) => Promise<void>;
}

const STREAM_QUALITY_TIERS: Array<{
  id: VideoPresetId;
  name: string;
  detail: string;
  bitrate: string;
}> = [
  { id: '1440p60-high', name: 'High Quality', detail: '1440p · 60fps', bitrate: '16 Mbps' },
  { id: '1080p30', name: 'Medium Quality', detail: '1080p · 30fps', bitrate: '4.5 Mbps' },
  { id: '720p30', name: 'Low Quality', detail: '720p · 30fps', bitrate: '1.8 Mbps' },
];

export const MediaSettingsModal: React.FC<MediaSettingsModalProps> = ({
  open,
  mode,
  replaceStreamId = null,
  state,
  platformInfo,
  audioConfig,
  micTestEnabled,
  pttAccelerator,
  ptmAccelerator,
  ptmGlobalActive = false,
  ptmBackend = 'none',
  muteAccelerator,
  deafenAccelerator,
  debugLogAccelerator,
  soundCuesEnabled,
  rememberSettings = false,
  onToggleRememberSettings,
  onClose,
  onUpdateAudioConfig,
  onToggleMicTest,
  onToggleSoundCues,
  onUpdateMediaPrefs,
  onUpdatePttHotkey,
  onUpdatePtmHotkey,
  onRecordingHotkeyChange,
  onUpdateMuteHotkey,
  onUpdateDeafenHotkey,
  onUpdateDebugLogHotkey,
  onExportDebugLog,
  onStartShareWithSource,
}) => {
  const [debugExported, setDebugExported] = useState(false);
  const [av1HwSupported, setAv1HwSupported] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'audio' | 'video'>('audio');
  const [showAdvancedVideo, setShowAdvancedVideo] = useState(false);
  const [shareTab, setShareTab] = useState<'screen' | 'window'>('screen');
  const [sources, setSources] = useState<DesktopCaptureSourceItem[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [audioApps, setAudioApps] = useState<PipeWireAudioApp[]>([]);
  const [selectedAudioAppId, setSelectedAudioAppId] = useState<string>('');
  const [captureSystemAudio, setCaptureSystemAudio] = useState(true);
  const [sharePreset, setSharePreset] = useState<VideoPresetId>(state.screenPresetId);
  const [devices, setDevices] = useState<{
    audioInputs: MediaDeviceInfo[];
    audioOutputs: MediaDeviceInfo[];
    videoInputs: MediaDeviceInfo[];
  }>({ audioInputs: [], audioOutputs: [], videoInputs: [] });
  const [recordingKind, setRecordingKind] = useState<
    'ptm' | 'ptt' | 'mute' | 'deafen' | 'debug-log' | null
  >(null);
  const [hotkeyError, setHotkeyError] = useState<{
    kind: 'ptm' | 'ptt' | 'mute' | 'deafen' | 'debug-log';
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!open || mode !== 'settings' || settingsTab !== 'audio') {
      setRecordingKind(null);
      setHotkeyError(null);
    }
  }, [open, mode, settingsTab]);

  useEffect(() => {
    onRecordingHotkeyChange?.(recordingKind !== null);
    return () => onRecordingHotkeyChange?.(false);
  }, [recordingKind, onRecordingHotkeyChange]);

  useEffect(() => {
    if (!recordingKind) return;
    const activeKind = recordingKind;
    let nonModifierPressedInHold = false;

    const saveBinding = async (binding: string) => {
      const saveFn =
        activeKind === 'ptm'
          ? onUpdatePtmHotkey
          : activeKind === 'ptt'
            ? onUpdatePttHotkey
            : activeKind === 'mute'
              ? onUpdateMuteHotkey
              : activeKind === 'deafen'
                ? onUpdateDeafenHotkey
                : onUpdateDebugLogHotkey;
      const result = await saveFn(binding);
      if (result === false) {
        setHotkeyError({
          kind: activeKind,
          message: `Could not bind ${formatAcceleratorDisplay(binding)} (already in use)`,
        });
      } else {
        setHotkeyError(null);
      }
      setRecordingKind(null);
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.code === 'Escape' || ev.key === 'Escape') {
        setRecordingKind(null);
        return;
      }
      if (ev.repeat) {
        return;
      }
      if (keyHoldFromStandaloneModifierCode(ev.code)) {
        return;
      }
      nonModifierPressedInHold = true;
      const binding =
        activeKind === 'ptm'
          ? keyHoldFromKeyboardEvent(ev)
          : electronAcceleratorFromKeyboardEvent(ev);
      if (binding) {
        void saveBinding(binding);
      }
    };

    const handleKeyUp = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (activeKind !== 'ptm' || nonModifierPressedInHold) return;
      const standalone = keyHoldFromStandaloneModifierCode(ev.code);
      if (standalone) {
        void saveBinding(standalone);
      }
    };

    const handleMouseDown = (ev: MouseEvent) => {
      if (activeKind === 'ptm' && (ev.button === 1 || ev.button === 3 || ev.button === 4)) {
        ev.preventDefault();
        ev.stopPropagation();
        const mouseKey = keyHoldFromMouseButton(ev.button);
        if (mouseKey) {
          void saveBinding(mouseKey);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('mousedown', handleMouseDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('mousedown', handleMouseDown, true);
    };
  }, [
    recordingKind,
    onUpdatePtmHotkey,
    onUpdatePttHotkey,
    onUpdateMuteHotkey,
    onUpdateDeafenHotkey,
    onUpdateDebugLogHotkey,
  ]);

  useEffect(() => {
    let cancelled = false;
    void detectHardwareAv1Support().then((supported) => {
      if (!cancelled) {
        setAv1HwSupported(supported);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadSourcesAndDevices = async () => {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices({
        audioInputs: list.filter((d) => d.kind === 'audioinput'),
        audioOutputs: list.filter((d) => d.kind === 'audiooutput'),
        videoInputs: list.filter((d) => d.kind === 'videoinput'),
      });
    } catch {
      // ignore
    }

    if (window.nullmeshAPI?.isElectron && platformInfo?.displayServer !== 'wayland-pipewire') {
      try {
        const srcs = await window.nullmeshAPI.listCaptureSources();
        setSources(srcs);
        setSelectedSourceId((prev) => {
          if (prev && srcs.some((s) => s.id === prev && s.kind === shareTab)) {
            return prev;
          }
          return srcs.find((s) => s.kind === shareTab)?.id ?? srcs[0]?.id ?? null;
        });
      } catch {
        // ignore
      }
    }

    if (window.nullmeshAPI?.isElectron && platformInfo?.os === 'linux') {
      try {
        const apps = await window.nullmeshAPI.listAudioApplications();
        setAudioApps(apps);
      } catch {
        // ignore
      }
    }
  };

  useEffect(() => {
    if (open) {
      setSharePreset(state.screenPresetId);
      void loadSourcesAndDevices();
    }
  }, [open]);

  if (!open) return null;

  const isWaylandPortal = platformInfo?.displayServer === 'wayland-pipewire';
  const screenSources = sources.filter((s) => s.kind === 'screen');
  const windowSources = sources.filter((s) => s.kind === 'window');
  const tabSources = shareTab === 'screen' ? screenSources : windowSources;
  const activeSource =
    tabSources.find((s) => s.id === selectedSourceId) ?? tabSources[0] ?? null;

  const handleSelectTab = (tab: 'screen' | 'window') => {
    setShareTab(tab);
    const list = tab === 'screen' ? screenSources : windowSources;
    if (list[0]) {
      setSelectedSourceId(list[0].id);
    }
    if (tab === 'window' && window.nullmeshAPI?.isElectron && platformInfo?.os === 'linux') {
      void window.nullmeshAPI.listAudioApplications().then(setAudioApps).catch(() => {});
    }
  };

  const handleSelectSettingsTab = (tab: 'audio' | 'video') => {
    setSettingsTab(tab);
    if (tab !== 'audio' && micTestEnabled) {
      onToggleMicTest(false);
    }
  };

  const renderPresetSelector = (
    selected: VideoPresetId,
    onSelect: (preset: VideoPresetId) => void,
    label: string
  ) => (
    <div style={{ marginTop: 12 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          marginBottom: 8,
        }}
      >
        <label className="field-label" style={{ margin: 0 }}>
          {label}
        </label>
        <select
          className="select-input"
          style={{ width: 'auto', padding: '4px 8px', fontSize: 11.5 }}
          value={selected}
          onChange={(e) => onSelect(e.target.value as VideoPresetId)}
          title="All resolution & framerate presets"
        >
          <option value="1440p60-high">High · 1440p60 (16 Mbps)</option>
          <option value="1080p30">Medium · 1080p30 (4.5 Mbps)</option>
          <option value="720p30">Low · 720p30 (1.8 Mbps)</option>
          <option value="4k60">4K60 Source (28 Mbps)</option>
          <option value="1440p60-balanced">1440p60 Balanced (10 Mbps)</option>
          <option value="1080p60-ultra">1080p60 Ultra (10 Mbps)</option>
          <option value="1080p60-balanced">1080p60 Balanced (6 Mbps)</option>
          <option value="720p60">720p60 (3.5 Mbps)</option>
          <option value="480p30">480p30 Saver (900 kbps)</option>
        </select>
      </div>
      <div className="preset-grid">
        {STREAM_QUALITY_TIERS.map((tier) => (
          <button
            key={tier.id}
            type="button"
            className={`preset-card ${selected === tier.id ? 'active' : ''}`}
            onClick={() => onSelect(tier.id)}
          >
            <div className="preset-card-title">{tier.name}</div>
            <div className="preset-card-sub">{tier.detail}</div>
            <div className="preset-card-bitrate">{tier.bitrate}</div>
          </button>
        ))}
      </div>
    </div>
  );

  const startShareWith = (src: DesktopCaptureSourceItem | null) => {
    const chosenAudioApp = audioApps.find((a) => a.id === selectedAudioAppId);
    void onStartShareWithSource({
      sourceId: isWaylandPortal ? null : (src?.id ?? null),
      sourceKind: shareTab,
      sourceName: isWaylandPortal ? null : (src?.name ?? null),
      presetId: sharePreset,
      captureSystemAudio,
      appAudioName:
        shareTab === 'window' && isWaylandPortal
          ? (chosenAudioApp?.appName ?? null)
          : null,
      appAudioPid:
        shareTab === 'window' && isWaylandPortal
          ? (chosenAudioApp?.pid ?? null)
          : null,
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={mode === 'share-picker' ? 'modal-card share-picker-modal' : 'modal-card'}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexShrink: 0,
            marginBottom: mode === 'share-picker' ? 10 : 16,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 18 }}>
            {mode === 'share-picker'
              ? replaceStreamId
                ? 'Switch Screen or Application'
                : state.localScreenSharing
                  ? 'Add Another Stream'
                  : 'Share Screen or Application'
              : 'Settings'}
          </h2>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {mode === 'share-picker' ? (
          <div className="share-picker-shell">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <strong style={{ fontSize: 13.5 }}>Choose What to Stream</strong>
              {window.nullmeshAPI?.isElectron && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '5px 9px', fontSize: 11 }}
                  onClick={() => void loadSourcesAndDevices()}
                >
                  <RefreshCw size={12} />
                  Refresh Sources
                </button>
              )}
            </div>

            <div className="share-tabs" style={{ flexShrink: 0 }}>
              <button
                type="button"
                className={`share-tab-btn ${shareTab === 'screen' ? 'active' : ''}`}
                onClick={() => handleSelectTab('screen')}
              >
                <Monitor size={14} />
                Entire Screen
                {!isWaylandPortal && screenSources.length > 0 && ` (${screenSources.length})`}
              </button>
              <button
                type="button"
                className={`share-tab-btn ${shareTab === 'window' ? 'active' : ''}`}
                onClick={() => handleSelectTab('window')}
              >
                <AppWindow size={14} />
                Application / Window
                {!isWaylandPortal && windowSources.length > 0 && ` (${windowSources.length})`}
              </button>
            </div>

            {isWaylandPortal ? (
              <div style={{ margin: '8px 0 12px', display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto', flex: '1 1 auto' }}>
                <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: 0 }}>
                  {shareTab === 'screen'
                    ? 'Entire Screen captures your monitor via Wayland xdg-desktop-portal and shares desktop audio (excluding NullMesh).'
                    : 'Application mode captures only the selected app window via xdg-desktop-portal and isolates audio to that application.'}
                </p>
                {shareTab === 'window' && captureSystemAudio && (
                  <div className="field-group">
                    <label className="field-label">Application Audio Source (PipeWire)</label>
                    <select
                      className="select-input"
                      value={selectedAudioAppId}
                      onChange={(e) => setSelectedAudioAppId(e.target.value)}
                    >
                      <option value="">All Desktop Apps (Exclude NullMesh)</option>
                      {audioApps.map((app) => (
                        <option key={app.id} value={app.id}>
                          {app.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            ) : tabSources.length > 0 ? (
              <div className="source-grid scrollable">
                {tabSources.map((src) => (
                  <button
                    type="button"
                    key={src.id}
                    className={`source-card ${activeSource?.id === src.id ? 'selected' : ''}`}
                    title="Click to select, double-click to start streaming"
                    onClick={() => setSelectedSourceId(src.id)}
                    onDoubleClick={() => startShareWith(src)}
                  >
                    <img src={src.thumbnailDataUrl} alt={src.name} />
                    <div
                      className="source-card-title"
                      style={{ display: 'flex', alignItems: 'center', gap: 5 }}
                    >
                      {src.kind === 'window' && src.appIconDataUrl && (
                        <img
                          src={src.appIconDataUrl}
                          alt=""
                          style={{
                            width: 14,
                            height: 14,
                            objectFit: 'contain',
                            borderRadius: 2,
                            background: 'transparent',
                          }}
                        />
                      )}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {src.name}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '8px 0 12px', flex: '1 1 auto' }}>
                {sources.length > 0
                  ? `No open ${shareTab === 'screen' ? 'monitors' : 'application windows'} detected. Click Refresh Sources.`
                  : 'Browser display capture mode: your OS/browser picker will appear when sharing starts.'}
              </p>
            )}

            <div className="share-picker-footer">
              {renderPresetSelector(
                sharePreset,
                (val) => {
                  setSharePreset(val);
                  void onUpdateMediaPrefs({ screenPresetId: val });
                },
                'Stream Quality Preset'
              )}

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                  <input
                    type="checkbox"
                    checked={captureSystemAudio}
                    onChange={(e) => setCaptureSystemAudio(e.target.checked)}
                  />
                  {shareTab === 'window'
                    ? 'Application Audio Only'
                    : 'System Audio (Excludes NullMesh)'}
                </label>

                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => startShareWith(activeSource)}
                >
                  <MonitorUp size={15} />
                  {state.localScreenSharing ? 'Switch Source' : 'Start Streaming'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="share-tabs" style={{ marginTop: 0, marginBottom: 14 }}>
              <button
                type="button"
                className={`share-tab-btn ${settingsTab === 'audio' ? 'active' : ''}`}
                onClick={() => handleSelectSettingsTab('audio')}
              >
                <Mic size={14} />
                Audio
              </button>
              <button
                type="button"
                className={`share-tab-btn ${settingsTab === 'video' ? 'active' : ''}`}
                onClick={() => handleSelectSettingsTab('video')}
              >
                <Video size={14} />
                Video
              </button>
            </div>

            {settingsTab === 'audio' ? (
              <div
                style={{
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 12,
                  padding: 14,
                }}
              >
                <strong style={{ fontSize: 13.5, display: 'block', marginBottom: 10 }}>
                  Voice, Devices &amp; Push-To-Talk
                </strong>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div className="field-group">
                    <label className="field-label">Opus Bitrate Profile</label>
                    <select
                      className="select-input"
                      value={audioConfig.profileId}
                      onChange={(e) => {
                        const id = e.target.value as AudioProfileId;
                        void onUpdateMediaPrefs({ audioProfileId: id });
                        void onUpdateAudioConfig({ profileId: id });
                      }}
                    >
                      <option value="voice-clean">Clean Voice (96 kbps)</option>
                      <option value="music-128">Music / Media (128 kbps Stereo)</option>
                      <option value="studio-256">Studio Raw (256 kbps Stereo)</option>
                    </select>
                  </div>

                  <div className="field-group">
                    <label className="field-label">Input Mode</label>
                    <select
                      className="select-input"
                      value={audioConfig.transmissionMode}
                      onChange={(e) =>
                        void onUpdateAudioConfig({
                          transmissionMode: e.target.value as 'vad' | 'ptt',
                        })
                      }
                    >
                      <option value="vad">Voice Activity Detection (VAD)</option>
                      <option value="ptt">Push-To-Talk (PTT)</option>
                    </select>
                  </div>

                  <div className="field-group">
                    <label className="field-label">Microphone Device</label>
                    <select
                      className="select-input"
                      value={audioConfig.inputDeviceId ?? ''}
                      onChange={(e) => void onUpdateAudioConfig({ inputDeviceId: e.target.value })}
                    >
                      <option value="">System Default (WASAPI / PipeWire)</option>
                      {devices.audioInputs.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Mic ${d.deviceId.slice(0, 8)}`}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field-group">
                    <label className="field-label">Output Device</label>
                    <select
                      className="select-input"
                      value={audioConfig.outputDeviceId ?? ''}
                      onChange={(e) => void onUpdateAudioConfig({ outputDeviceId: e.target.value })}
                    >
                      <option value="">System Default (WASAPI / PipeWire)</option>
                      {devices.audioOutputs.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Out ${d.deviceId.slice(0, 8)}`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', margin: '8px 0 12px', fontSize: 12.5 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={audioConfig.noiseSuppression}
                      onChange={(e) =>
                        void onUpdateAudioConfig({ noiseSuppression: e.target.checked })
                      }
                    />
                    Noise Suppression
                  </label>
                  <label
                    style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                    title="Requests OS/Chromium AI voice isolation + high-pass & keyboard-click suppression"
                  >
                    <input
                      type="checkbox"
                      checked={audioConfig.voiceIsolation}
                      onChange={(e) =>
                        void onUpdateAudioConfig({ voiceIsolation: e.target.checked })
                      }
                    />
                    Voice Isolation (OS / Neural)
                  </label>
                  <label
                    style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                    title="Blocks short keyboard clicks and sub-bass breath puffs while keeping voice clear"
                  >
                    <input
                      type="checkbox"
                      checked={audioConfig.smartNoiseGate}
                      onChange={(e) =>
                        void onUpdateAudioConfig({ smartNoiseGate: e.target.checked })
                      }
                    />
                    Smart Keyboard &amp; Breath Filter
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={audioConfig.echoCancellation}
                      onChange={(e) =>
                        void onUpdateAudioConfig({ echoCancellation: e.target.checked })
                      }
                    />
                    Echo Cancellation
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={audioConfig.autoGainControl}
                      onChange={(e) =>
                        void onUpdateAudioConfig({ autoGainControl: e.target.checked })
                      }
                    />
                    Auto Gain Control
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={soundCuesEnabled}
                      onChange={(e) => onToggleSoundCues(e.target.checked)}
                    />
                    Sound Effects (Join / Leave / Mute / Chat)
                  </label>
                  <label
                    style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                    title="Caps sudden loud mic yells while keeping normal speech clear"
                  >
                    <input
                      type="checkbox"
                      checked={audioConfig.voiceCompressorEnabled}
                      onChange={(e) =>
                        void onUpdateAudioConfig({ voiceCompressorEnabled: e.target.checked })
                      }
                    />
                    Smart Voice Limiter (Anti-Ear-Rape)
                  </label>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    marginBottom: 12,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'rgba(15, 23, 42, 0.55)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <button
                    type="button"
                    className={`btn ${micTestEnabled ? 'btn-primary' : 'btn-secondary'}`}
                    style={{
                      padding: '6px 10px',
                      fontSize: 12,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      whiteSpace: 'nowrap',
                    }}
                    onClick={() => onToggleMicTest(!micTestEnabled)}
                  >
                    {micTestEnabled ? <Square size={12} /> : <Mic size={12} />}
                    {micTestEnabled ? 'Stop Test' : 'Test Mic'}
                  </button>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        position: 'relative',
                        height: 8,
                        borderRadius: 999,
                        background: 'rgba(255, 255, 255, 0.08)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${Math.max(0, Math.min(100, ((state.localMicDb + 65) / 65) * 100))}%`,
                          background: 'linear-gradient(90deg, #22c55e, #06b6d4)',
                          transition: 'width 60ms linear',
                        }}
                      />
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                      {micTestEnabled
                        ? `Listening to yourself · Live ${state.localMicDb} dB (closes automatically when leaving settings)`
                        : `Click Test Mic to hear yourself · Live ${state.localMicDb} dB`}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        marginBottom: 4,
                      }}
                    >
                      <label className="field-label" style={{ marginBottom: 0 }}>
                        Mic Sensitivity / Voice Gate (
                        {audioConfig.vadThresholdDb <= -64
                          ? 'Open Mic'
                          : `${audioConfig.vadThresholdDb} dB`}{' '}
                        · Live {state.localMicDb} dB)
                      </label>
                      <span
                        className={`pill ${
                          audioConfig.vadThresholdDb <= -64
                            ? 'pill-cyan'
                            : state.localSpeaking
                              ? 'pill-green'
                              : ''
                        }`}
                        style={{ fontSize: 10.5 }}
                      >
                        {audioConfig.vadThresholdDb <= -64
                          ? 'Open Mic'
                          : state.localSpeaking
                            ? 'Transmitting'
                            : 'Gated (Blocked)'}
                      </span>
                    </div>

                    <div
                      style={{
                        position: 'relative',
                        height: 10,
                        borderRadius: 999,
                        background: 'rgba(255, 255, 255, 0.08)',
                        overflow: 'hidden',
                        marginBottom: 6,
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${Math.max(0, Math.min(100, ((state.localMicDb + 65) / 50) * 100))}%`,
                          background: state.localSpeaking
                            ? 'linear-gradient(90deg, #22c55e, #06b6d4)'
                            : 'rgba(148, 163, 184, 0.45)',
                          transition: 'width 60ms linear',
                        }}
                      />
                      {audioConfig.vadThresholdDb > -64 && (
                        <div
                          title={`Gate threshold: ${audioConfig.vadThresholdDb} dB`}
                          style={{
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            left: `${Math.max(0, Math.min(100, ((audioConfig.vadThresholdDb + 65) / 50) * 100))}%`,
                            width: 2,
                            background: '#ffffff',
                            boxShadow: '0 0 6px #38bdf8',
                          }}
                        />
                      )}
                    </div>

                    <input
                      type="range"
                      min={-65}
                      max={-15}
                      value={audioConfig.vadThresholdDb}
                      onChange={(e) =>
                        void onUpdateAudioConfig({ vadThresholdDb: Number(e.target.value) })
                      }
                    />

                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                      {[
                        { label: 'Open Mic (-65)', db: -65 },
                        { label: 'Sensitive (-52)', db: -52 },
                        { label: 'Balanced · Anti-Breath (-44)', db: -44 },
                        { label: 'Strict · Loud Keyboard (-36)', db: -36 },
                      ].map((preset) => (
                        <button
                          key={preset.db}
                          type="button"
                          className={`btn ${audioConfig.vadThresholdDb === preset.db ? 'btn-primary' : 'btn-secondary'}`}
                          style={{ padding: '3px 8px', fontSize: 10.5 }}
                          onClick={() => void onUpdateAudioConfig({ vadThresholdDb: preset.db })}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="field-group" style={{ gridColumn: '1 / -1' }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        marginBottom: 4,
                      }}
                    >
                      <label className="field-label" style={{ marginBottom: 0 }}>
                        <Keyboard size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                        Push-To-Mute (Hold to Mute)
                      </label>
                      <span
                        className={`pill ${
                          !ptmAccelerator
                            ? ''
                            : ptmGlobalActive
                              ? 'pill-green'
                              : 'pill-cyan'
                        }`}
                        style={{ fontSize: 10.5 }}
                      >
                        {!ptmAccelerator
                          ? 'Disabled'
                          : ptmGlobalActive
                            ? 'Global · Non-blocking'
                            : ptmBackend === 'linux-wayland-x11'
                              ? 'Wayland · App + XWayland'
                              : 'Window-Focused'}
                      </span>
                    </div>
                    <div className="input-row">
                      <button
                        type="button"
                        className="text-input"
                        style={{
                          textAlign: 'left',
                          cursor: 'pointer',
                          borderColor: recordingKind === 'ptm' ? '#38bdf8' : undefined,
                          color:
                            recordingKind === 'ptm'
                              ? '#7deeff'
                              : ptmAccelerator
                                ? undefined
                                : 'var(--text-muted)',
                        }}
                        onClick={() => {
                          setHotkeyError(null);
                          setRecordingKind((v) => (v === 'ptm' ? null : 'ptm'));
                        }}
                        title="Click to rebind Push-To-Mute key or Mouse4/Mouse5"
                      >
                        {recordingKind === 'ptm'
                          ? 'Press any key or Mouse4/5… (Esc to cancel)'
                          : ptmAccelerator || 'Disabled (click Rebind to set)'}
                      </button>
                      <button
                        type="button"
                        className={`btn ${recordingKind === 'ptm' ? 'btn-primary' : 'btn-secondary'}`}
                        onClick={() => {
                          setHotkeyError(null);
                          setRecordingKind((v) => (v === 'ptm' ? null : 'ptm'));
                        }}
                      >
                        {recordingKind === 'ptm' ? 'Cancel' : 'Rebind'}
                      </button>
                      {ptmAccelerator !== DEFAULT_PTM_ACCELERATOR && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          title={`Reset to default (${DEFAULT_PTM_ACCELERATOR})`}
                          onClick={() => {
                            setRecordingKind(null);
                            setHotkeyError(null);
                            void onUpdatePtmHotkey(DEFAULT_PTM_ACCELERATOR);
                          }}
                        >
                          Reset ({DEFAULT_PTM_ACCELERATOR})
                        </button>
                      )}
                      {ptmAccelerator && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          title="Clear / Disable Push-To-Mute"
                          onClick={() => {
                            setRecordingKind(null);
                            setHotkeyError(null);
                            void onUpdatePtmHotkey('');
                          }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                    {hotkeyError?.kind === 'ptm' && (
                      <div style={{ fontSize: 11, color: '#ff8e92', marginTop: 4 }}>
                        {hotkeyError.message}
                      </div>
                    )}
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                      Hold to mute your mic without blocking the key in games or apps (default: V).
                    </div>
                    {platformInfo?.displayServer === 'wayland-pipewire' &&
                      !ptmGlobalActive &&
                      Boolean(ptmAccelerator) && (
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>
                          Wayland: works inside NullMesh &amp; XWayland games. For all Wayland apps
                          + Mouse4/5, run: <code>sudo usermod -aG input $USER</code> (then
                          re-login).
                        </div>
                      )}
                  </div>

                  {(
                    [
                      {
                        kind: 'ptt' as const,
                        label: 'Push-To-Talk Hotkey',
                        value: pttAccelerator,
                        placeholder: 'Not bound (e.g. Ctrl+Shift+Space)',
                        onSave: onUpdatePttHotkey,
                      },
                      {
                        kind: 'mute' as const,
                        label: 'Global Toggle Mute Hotkey',
                        value: muteAccelerator,
                        placeholder: 'Not bound (e.g. Ctrl+Shift+M)',
                        onSave: onUpdateMuteHotkey,
                      },
                      {
                        kind: 'deafen' as const,
                        label: 'Global Toggle Deafen Hotkey',
                        value: deafenAccelerator,
                        placeholder: 'Not bound (e.g. Ctrl+Shift+D)',
                        onSave: onUpdateDeafenHotkey,
                      },
                      {
                        kind: 'debug-log' as const,
                        label: 'Global Debug Log -> Chat',
                        value: debugLogAccelerator,
                        placeholder: 'Not bound (e.g. Ctrl+5)',
                        onSave: onUpdateDebugLogHotkey,
                      },
                    ] as const
                  ).map((hk) => {
                    const isRec = recordingKind === hk.kind;
                    const displayVal = formatAcceleratorDisplay(hk.value);
                    return (
                      <div key={hk.kind} className="field-group">
                        <label className="field-label">
                          <Keyboard size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                          {hk.label}
                        </label>
                        <div className="input-row">
                          <button
                            type="button"
                            className="text-input"
                            style={{
                              textAlign: 'left',
                              cursor: 'pointer',
                              borderColor: isRec ? '#38bdf8' : undefined,
                              color: isRec
                                ? '#7deeff'
                                : displayVal
                                  ? undefined
                                  : 'var(--text-muted)',
                            }}
                            onClick={() => {
                              setHotkeyError(null);
                              setRecordingKind((v) => (v === hk.kind ? null : hk.kind));
                            }}
                            title={`Click then press key combo to bind ${hk.label}`}
                          >
                            {isRec ? 'Press key combo… (Esc to cancel)' : displayVal || hk.placeholder}
                          </button>
                          <button
                            type="button"
                            className={`btn ${isRec ? 'btn-primary' : 'btn-secondary'}`}
                            onClick={() => {
                              setHotkeyError(null);
                              setRecordingKind((v) => (v === hk.kind ? null : hk.kind));
                            }}
                          >
                            {isRec ? 'Cancel' : 'Rebind'}
                          </button>
                          {hk.value && (
                            <button
                              type="button"
                              className="btn btn-secondary"
                              title="Clear hotkey"
                              onClick={() => {
                                setRecordingKind(null);
                                setHotkeyError(null);
                                void hk.onSave('');
                              }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                        {hotkeyError?.kind === hk.kind && (
                          <div style={{ fontSize: 11, color: '#ff8e92', marginTop: 4 }}>
                            {hotkeyError.message}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div
                style={{
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 12,
                  padding: 14,
                }}
              >
                <strong style={{ fontSize: 13.5, display: 'block', marginBottom: 4 }}>
                  Streaming Quality, Codec &amp; Bandwidth
                </strong>

                {renderPresetSelector(
                  state.screenPresetId,
                  (val) => {
                    setSharePreset(val);
                    void onUpdateMediaPrefs({ screenPresetId: val });
                  },
                  'Default Streaming Preset'
                )}

                <div style={{ marginTop: 14 }}>
                  <div className="field-group">
                    <label className="field-label">Video Codec Priority</label>
                    <select
                      className="select-input"
                      value={state.preferredCodec}
                      onChange={(e) =>
                        void onUpdateMediaPrefs({
                          preferredCodec: e.target.value as VideoCodecPreference,
                        })
                      }
                    >
                      {av1HwSupported ? (
                        <>
                          <option value="av1">AV1 (Recommended · GPU Hardware)</option>
                          <option value="h264">H.264 (GPU Hardware Fallback)</option>
                        </>
                      ) : (
                        <>
                          <option value="h264">H.264 (Recommended · GPU Hardware)</option>
                          <option value="av1">AV1 (CPU Software on this GPU)</option>
                        </>
                      )}
                      <option value="hevc">HEVC / H.265</option>
                      <option value="vp9">VP9</option>
                    </select>
                  </div>

                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ width: '100%', padding: '7px 10px', fontSize: 12, marginTop: 4 }}
                    onClick={() => setShowAdvancedVideo((v) => !v)}
                  >
                    {showAdvancedVideo
                      ? 'Hide Advanced Bandwidth & Slots'
                      : 'Show Advanced Bandwidth & Slots'}
                  </button>

                  {showAdvancedVideo && (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: 10,
                        marginTop: 10,
                      }}
                    >
                      <div className="field-group" style={{ marginBottom: 0 }}>
                        <label className="field-label">Uplink Budget Cap (kbps)</label>
                        <input
                          type="number"
                          className="text-input"
                          value={state.bandwidthSummary.uplinkCapKbps}
                          min={2000}
                          max={150000}
                          step={1000}
                          onChange={(e) =>
                            void onUpdateMediaPrefs({ uplinkCapKbps: Number(e.target.value) })
                          }
                        />
                      </div>

                      <div className="field-group" style={{ marginBottom: 0 }}>
                        <label className="field-label">Concurrent Screen Slots</label>
                        <select
                          className="select-input"
                          value={state.maxScreenSlots}
                          onChange={(e) =>
                            void onUpdateMediaPrefs({ maxScreenSlots: Number(e.target.value) })
                          }
                        >
                          <option value={1}>1 Concurrent Share</option>
                          <option value={2}>2 Concurrent (Default)</option>
                          <option value={3}>3 Concurrent Shares</option>
                          <option value={4}>4 Concurrent Shares</option>
                          <option value={6}>6 Concurrent (All Peers)</option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {onToggleRememberSettings && (
              <label
                style={{
                  marginTop: 12,
                  padding: '9px 11px',
                  borderRadius: 8,
                  background: rememberSettings
                    ? 'rgba(245, 158, 11, 0.08)'
                    : 'rgba(15, 23, 42, 0.55)',
                  border: rememberSettings
                    ? '1px solid rgba(245, 158, 11, 0.35)'
                    : '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 9,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={rememberSettings}
                  onChange={(e) => void onToggleRememberSettings(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                    Remember local device &amp; media settings on this PC (opt-in)
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--text-muted)',
                      marginTop: 2,
                      lineHeight: 1.35,
                    }}
                  >
                    Saves display name, mic/headset &amp; codec/audio prefs locally — never rooms,
                    peers, or chat. Uncheck to scrub.
                  </div>
                </div>
              </label>
            )}

            {onExportDebugLog && (
              <div
                style={{
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  Shares a RAM-only WebRTC, SFrame &amp; audio diagnostic log to room chat (saves
                  to Downloads when offline).
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{
                    fontSize: 12,
                    padding: '6px 10px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() => {
                    onExportDebugLog();
                    setDebugExported(true);
                    window.setTimeout(() => setDebugExported(false), 2000);
                  }}
                >
                  <Download size={12} />
                  {debugExported ? 'Shared to Chat!' : 'Share Debug Log to Chat (Ctrl+5)'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
