import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  Radio,
  Lock,
  Cpu,
  PlusCircle,
  LogIn,
  ChevronDown,
  ChevronUp,
  Globe,
  Wifi,
  ClipboardPaste,
  Mic,
  Square,
  Download,
} from 'lucide-react';
import type {
  AudioProfileId,
  PlatformCaptureInfo,
  VideoCodecPreference,
  VideoPresetId,
} from '@nullmesh/core';
import type { JoinRoomConfig } from '../webrtc/peerMesh.js';
import type { LocalPreferences } from '../../electron/localPreferences.js';

interface RoomGateProps {
  platformInfo: PlatformCaptureInfo | null;
  joining: boolean;
  error: string | null;
  initialInputDeviceId?: string;
  initialOutputDeviceId?: string;
  rememberSettings?: boolean;
  savedPrefs?: LocalPreferences;
  onToggleRememberSettings?: (enabled: boolean, currentPrefs: LocalPreferences) => Promise<void> | void;
  onUpdateSavedPrefs?: (patch: LocalPreferences) => void;
  onExportDebugLog?: () => void;
  onJoinOrCreate: (config: JoinRoomConfig) => Promise<void>;
  updateInfo?: {
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string | null;
  } | null;
}

export const RoomGate: React.FC<RoomGateProps> = ({
  platformInfo,
  joining,
  error,
  initialInputDeviceId = '',
  initialOutputDeviceId = '',
  rememberSettings = false,
  savedPrefs,
  onToggleRememberSettings,
  onUpdateSavedPrefs,
  onExportDebugLog,
  onJoinOrCreate,
  updateInfo,
}) => {
  const [displayName, setDisplayName] = useState('');
  const [inviteInput, setInviteInput] = useState('');
  const [clipboardInvite, setClipboardInvite] = useState<string | null>(null);
  const [publicOnline, setPublicOnline] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [inputDeviceId, setInputDeviceId] = useState(initialInputDeviceId);
  const [outputDeviceId, setOutputDeviceId] = useState(initialOutputDeviceId);
  const [audioDevices, setAudioDevices] = useState<{
    inputs: MediaDeviceInfo[];
    outputs: MediaDeviceInfo[];
  }>({ inputs: [], outputs: [] });

  const [micTesting, setMicTesting] = useState(false);
  const [micTestDb, setMicTestDb] = useState(-100);
  const [micTestError, setMicTestError] = useState<string | null>(null);
  const [debugExported, setDebugExported] = useState(false);
  const micTestRef = useRef<{
    ctx: AudioContext;
    stream: MediaStream;
    timerId: number;
  } | null>(null);
  const micTestSeqRef = useRef(0);

  const stopMicTest = useCallback(() => {
    micTestSeqRef.current += 1;
    const active = micTestRef.current;
    if (active) {
      window.clearInterval(active.timerId);
      for (const track of active.stream.getTracks()) {
        track.stop();
      }
      void active.ctx.close().catch(() => {});
      micTestRef.current = null;
    }
    setMicTesting(false);
    setMicTestDb(-100);
  }, []);

  const startMicTest = useCallback(
    async (inId: string, outId: string) => {
      stopMicTest();
      setMicTestError(null);
      const seq = ++micTestSeqRef.current;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: inId ? { exact: inId } : undefined,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
          video: false,
        });
        if (seq !== micTestSeqRef.current) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        const ctx = new AudioContext();
        if (
          outId &&
          'setSinkId' in ctx &&
          typeof (ctx as unknown as { setSinkId?: (id: string) => Promise<void> }).setSinkId ===
            'function'
        ) {
          try {
            await (ctx as unknown as { setSinkId: (id: string) => Promise<void> }).setSinkId(outId);
          } catch {
            // Fall back to default audio output if sink selection fails
          }
        }
        if (seq !== micTestSeqRef.current) {
          for (const t of stream.getTracks()) t.stop();
          void ctx.close().catch(() => {});
          return;
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        const monitorGain = ctx.createGain();
        monitorGain.gain.value = 1;
        source.connect(analyser);
        source.connect(monitorGain);
        monitorGain.connect(ctx.destination);
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        const buf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
        const timerId = window.setInterval(() => {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const s = buf[i]!;
            sum += s * s;
          }
          const rms = Math.sqrt(sum / buf.length);
          const db = rms > 1e-6 ? Math.max(-100, Math.round(20 * Math.log10(rms))) : -100;
          setMicTestDb(db);
        }, 60);
        micTestRef.current = { ctx, stream, timerId };
        setMicTesting(true);
      } catch (err) {
        stopMicTest();
        setMicTestError(err instanceof Error ? err.message : 'Unable to test microphone');
      }
    },
    [stopMicTest]
  );

  useEffect(() => () => stopMicTest(), [stopMicTest]);

  useEffect(() => {
    const loadDevices = async () => {
      try {
        let list = await navigator.mediaDevices.enumerateDevices();
        // If labels are blank in Chromium before initial mic grant, probe once then stop immediately
        const hasLabels = list.some((d) => (d.kind === 'audioinput' || d.kind === 'audiooutput') && d.label);
        if (!hasLabels && window.nullmeshAPI?.isElectron) {
          try {
            const temp = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            for (const t of temp.getTracks()) t.stop();
            list = await navigator.mediaDevices.enumerateDevices();
          } catch {
            // Ignore if no mic permission/device
          }
        }
        setAudioDevices({
          inputs: list.filter((d) => d.kind === 'audioinput'),
          outputs: list.filter((d) => d.kind === 'audiooutput'),
        });
      } catch {
        // ignore
      }
    };
    void loadDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', loadDevices);

    const checkClipboard = async () => {
      if (!window.nullmeshAPI?.isElectron) return;
      try {
        const text = (await window.nullmeshAPI.readClipboardText()).trim();
        setClipboardInvite(text.startsWith('nullmesh://join') ? text : null);
      } catch {
        // ignore
      }
    };
    void checkClipboard();
    window.addEventListener('focus', checkClipboard);
    return () => {
      window.removeEventListener('focus', checkClipboard);
      navigator.mediaDevices?.removeEventListener?.('devicechange', loadDevices);
    };
  }, []);

  const [signalingUrl, setSignalingUrl] = useState('ws://127.0.0.1:8443');
  const [stunUrl, setStunUrl] = useState(
    'stun:stun.l.google.com:19302, stun:stun1.l.google.com:19302, stun:stun.cloudflare.com:3478'
  );
  const [turnUrl, setTurnUrl] = useState('');
  const [turnUser, setTurnUser] = useState('');
  const [turnCredential, setTurnCredential] = useState('');
  const [maxScreenSlots, setMaxScreenSlots] = useState<number>(6);
  const [preferredCodec, setPreferredCodec] = useState<VideoCodecPreference>('h264');
  const [screenPresetId, setScreenPresetId] = useState<VideoPresetId>('1440p60-high');
  const [audioProfileId, setAudioProfileId] = useState<AudioProfileId>('voice-clean');
  const [uplinkCapKbps, setUplinkCapKbps] = useState(25000);
  const hydratedPrefsRef = useRef(false);
  const savedPrefsRef = useRef<LocalPreferences | undefined>(savedPrefs);
  savedPrefsRef.current = savedPrefs;

  useEffect(() => {
    if (!rememberSettings || !savedPrefs || hydratedPrefsRef.current) return;
    hydratedPrefsRef.current = true;
    if (savedPrefs.displayName !== undefined) setDisplayName(savedPrefs.displayName);
    if (savedPrefs.inputDeviceId !== undefined) setInputDeviceId(savedPrefs.inputDeviceId);
    if (savedPrefs.outputDeviceId !== undefined) setOutputDeviceId(savedPrefs.outputDeviceId);
    if (savedPrefs.preferredCodec) setPreferredCodec(savedPrefs.preferredCodec);
    if (savedPrefs.screenPresetId) setScreenPresetId(savedPrefs.screenPresetId);
    if (savedPrefs.audioProfileId) setAudioProfileId(savedPrefs.audioProfileId);
    if (savedPrefs.maxScreenSlots !== undefined) setMaxScreenSlots(savedPrefs.maxScreenSlots);
    if (savedPrefs.uplinkCapKbps !== undefined) setUplinkCapKbps(savedPrefs.uplinkCapKbps);
  }, [rememberSettings, savedPrefs]);

  useEffect(() => {
    const inputs = audioDevices.inputs.filter(
      (d) => d.deviceId !== 'default' && d.deviceId !== 'communications'
    );
    const outputs = audioDevices.outputs.filter(
      (d) => d.deviceId !== 'default' && d.deviceId !== 'communications'
    );
    if (savedPrefs?.inputDeviceLabel) {
      setInputDeviceId((prev) => {
        if (prev && inputs.some((d) => d.deviceId === prev)) return prev;
        const byLabel = inputs.find((d) => d.label === savedPrefs.inputDeviceLabel);
        return byLabel ? byLabel.deviceId : prev;
      });
    }
    if (savedPrefs?.outputDeviceLabel) {
      setOutputDeviceId((prev) => {
        if (prev && outputs.some((d) => d.deviceId === prev)) return prev;
        const byLabel = outputs.find((d) => d.label === savedPrefs.outputDeviceLabel);
        return byLabel ? byLabel.deviceId : prev;
      });
    }
  }, [audioDevices, savedPrefs?.inputDeviceLabel, savedPrefs?.outputDeviceLabel]);

  const buildPrefsSnapshot = useCallback(
    (overrides?: Partial<LocalPreferences>): LocalPreferences => {
      const nextInId = overrides?.inputDeviceId ?? inputDeviceId;
      const nextOutId = overrides?.outputDeviceId ?? outputDeviceId;
      const inLabel = nextInId
        ? audioDevices.inputs.find((d) => d.deviceId === nextInId)?.label ??
          savedPrefsRef.current?.inputDeviceLabel ??
          ''
        : '';
      const outLabel = nextOutId
        ? audioDevices.outputs.find((d) => d.deviceId === nextOutId)?.label ??
          savedPrefsRef.current?.outputDeviceLabel ??
          ''
        : '';
      return {
        displayName,
        inputDeviceId: nextInId,
        inputDeviceLabel: inLabel,
        outputDeviceId: nextOutId,
        outputDeviceLabel: outLabel,
        preferredCodec,
        screenPresetId,
        audioProfileId,
        uplinkCapKbps,
        maxScreenSlots,
        ...overrides,
      };
    },
    [
      audioDevices.inputs,
      audioDevices.outputs,
      audioProfileId,
      displayName,
      inputDeviceId,
      maxScreenSlots,
      outputDeviceId,
      preferredCodec,
      screenPresetId,
      uplinkCapKbps,
    ]
  );

  const notifySavedPrefs = useCallback(
    (overrides?: Partial<LocalPreferences>) => {
      if (!rememberSettings || !onUpdateSavedPrefs) return;
      onUpdateSavedPrefs(buildPrefsSnapshot(overrides));
    },
    [buildPrefsSnapshot, onUpdateSavedPrefs, rememberSettings]
  );

  const buildIceServers = (): RTCIceServer[] => {
    const servers: RTCIceServer[] = [];
    const stunList = stunUrl
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (stunList.length > 0) {
      servers.push({ urls: stunList });
    }
    if (turnUrl.trim()) {
      servers.push({
        urls: turnUrl.trim(),
        username: turnUser.trim() || undefined,
        credential: turnCredential.trim() || undefined,
      });
    }
    return servers;
  };

  const submit = async (createNew: boolean, explicitInvite?: string) => {
    stopMicTest();
    await onJoinOrCreate({
      displayName,
      signalingUrl,
      inviteInput: createNew ? undefined : (explicitInvite ?? inviteInput),
      publicOnline,
      iceServers: buildIceServers(),
      maxScreenSlots,
      preferredCodec,
      screenPresetId,
      audioProfileId,
      uplinkCapKbps,
      inputDeviceId: inputDeviceId || undefined,
      outputDeviceId: outputDeviceId || undefined,
      noiseSuppression: savedPrefs?.noiseSuppression,
      echoCancellation: savedPrefs?.echoCancellation,
      autoGainControl: savedPrefs?.autoGainControl,
      voiceCompressorEnabled: savedPrefs?.voiceCompressorEnabled,
      transmissionMode: savedPrefs?.transmissionMode,
      vadThresholdDb: savedPrefs?.vadThresholdDb,
    });
  };

  const handlePasteAndJoin = async () => {
    let text = '';
    if (window.nullmeshAPI?.isElectron) {
      text = (await window.nullmeshAPI.readClipboardText()).trim();
    } else if (navigator.clipboard?.readText) {
      text = (await navigator.clipboard.readText()).trim();
    }
    if (!text) return;
    setInviteInput(text);
    await submit(false, text);
  };

  const topEncoder = platformInfo?.encoders[0];

  return (
    <div className="gate-container">
      <div className="gate-card">
        <div>
          <div className="gate-header">
            <div className="brand-badge">N</div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h1 className="gate-title">NullMesh</h1>
                <span className="pill pill-cyan">v{__NULLMESH_VERSION__}</span>
                {updateInfo?.updateAvailable && updateInfo.latestVersion && (
                  <span
                    className="pill pill-amber"
                    title="Close NullMesh and relaunch from your shortcut to pull the latest update"
                  >
                    Update v{updateInfo.latestVersion} available
                  </span>
                )}
              </div>
              <div style={{ fontSize: 12, color: 'var(--cyan)' }}>
                Zero-Trace · E2EE P2P Voice &amp; Stage (Up to 6 Peers)
              </div>
            </div>
          </div>

          <p className="gate-subtitle">
            RAM-only rooms with zero logs, zero disk writes, and unrestricted AV1 screen sharing.
            Create a room to get one shareable invite link, or paste a friend&apos;s link below.
          </p>

          {error && (
            <div className="error-banner" style={{ marginBottom: 14 }}>
              {error}
            </div>
          )}

          <div className="field-group">
            <label className="field-label">Your Name</label>
            <input
              className="text-input"
              value={displayName}
              onChange={(e) => {
                const next = e.target.value;
                setDisplayName(next);
                notifySavedPrefs({ displayName: next });
              }}
              placeholder="Enter your display name (RAM-only)"
              autoFocus
              maxLength={32}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 8 }}>
            <div className="field-group" style={{ marginBottom: 0 }}>
              <label className="field-label">Microphone</label>
              <select
                className="select-input"
                value={inputDeviceId}
                onChange={(e) => {
                  const next = e.target.value;
                  setInputDeviceId(next);
                  notifySavedPrefs({ inputDeviceId: next });
                  if (micTesting) void startMicTest(next, outputDeviceId);
                }}
              >
                <option value="">System Default</option>
                {audioDevices.inputs
                  .filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')
                  .map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Mic ${d.deviceId.slice(0, 8)}`}
                    </option>
                  ))}
              </select>
            </div>
            <div className="field-group" style={{ marginBottom: 0 }}>
              <label className="field-label">Headset / Speakers</label>
              <select
                className="select-input"
                value={outputDeviceId}
                onChange={(e) => {
                  const next = e.target.value;
                  setOutputDeviceId(next);
                  notifySavedPrefs({ outputDeviceId: next });
                  if (micTesting) void startMicTest(inputDeviceId, next);
                }}
              >
                <option value="">System Default</option>
                {audioDevices.outputs
                  .filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications')
                  .map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Output ${d.deviceId.slice(0, 8)}`}
                    </option>
                  ))}
              </select>
            </div>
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
              border: '1px solid var(--border)',
            }}
          >
            <button
              type="button"
              className={`btn ${micTesting ? 'btn-primary' : 'btn-secondary'}`}
              style={{
                padding: '6px 10px',
                fontSize: 12,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                whiteSpace: 'nowrap',
              }}
              onClick={() => {
                if (micTesting) stopMicTest();
                else void startMicTest(inputDeviceId, outputDeviceId);
              }}
            >
              {micTesting ? <Square size={12} /> : <Mic size={12} />}
              {micTesting ? 'Stop Test' : 'Test Mic'}
            </button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  height: 8,
                  borderRadius: 999,
                  background: 'rgba(255, 255, 255, 0.08)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${micTesting ? Math.max(0, Math.min(100, ((micTestDb + 65) / 65) * 100)) : 0}%`,
                    background: 'linear-gradient(90deg, #22c55e, #06b6d4)',
                    transition: 'width 60ms linear',
                  }}
                />
              </div>
              <div style={{ fontSize: 11, color: micTestError ? '#f87171' : 'var(--text-muted)', marginTop: 4 }}>
                {micTestError
                  ? micTestError
                  : micTesting
                    ? `Listening to yourself · ${micTestDb} dB`
                    : 'Click Test Mic to hear your microphone through your selected headset/speakers'}
              </div>
            </div>
          </div>

          {onToggleRememberSettings && (
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 9,
                marginBottom: 12,
                padding: '9px 11px',
                borderRadius: 8,
                background: rememberSettings ? 'rgba(245, 158, 11, 0.08)' : 'rgba(15, 23, 42, 0.55)',
                border: rememberSettings
                  ? '1px solid rgba(245, 158, 11, 0.35)'
                  : '1px solid var(--border)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={rememberSettings}
                onChange={(e) =>
                  void onToggleRememberSettings(e.target.checked, buildPrefsSnapshot())
                }
                style={{ marginTop: 2 }}
              />
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                  Remember local settings on this PC (opt-in)
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2, lineHeight: 1.35 }}>
                  Only saves display name, mic/headset &amp; media prefs locally — never rooms, peers,
                  IPs, or chat. Uncheck anytime to scrub.
                </div>
              </div>
            </label>
          )}

          {/* 1-Click Create Room Box */}
          <div
            style={{
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 12,
              padding: 14,
              marginBottom: 12,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 10,
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 13.5 }}>Host a New Room</strong>
              {window.nullmeshAPI?.isElectron && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className={`btn ${publicOnline ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ padding: '4px 9px', fontSize: 11 }}
                    onClick={() => setPublicOnline(true)}
                  >
                    <Globe size={12} />
                    Online Link
                  </button>
                  <button
                    type="button"
                    className={`btn ${!publicOnline ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ padding: '4px 9px', fontSize: 11 }}
                    onClick={() => setPublicOnline(false)}
                  >
                    <Wifi size={12} />
                    LAN / Local
                  </button>
                </div>
              )}
            </div>

            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
              {window.nullmeshAPI?.isElectron && publicOnline
                ? 'Automatically opens a private invite link so friends anywhere can join in 1 click—no port forwarding needed.'
                : 'Runs strictly on your local network / custom signaling URL.'}
            </div>

            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              disabled={joining}
              onClick={() => void submit(true)}
            >
              <PlusCircle size={16} />
              {joining
                ? publicOnline && window.nullmeshAPI?.isElectron
                  ? 'Opening Room & Invite Link...'
                  : 'Starting Room...'
                : 'Create Room'}
            </button>
          </div>

          {/* 1-Click Join Room Box */}
          <div
            style={{
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 12,
              padding: 14,
              marginBottom: 12,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
              }}
            >
              <strong style={{ fontSize: 13.5 }}>Join a Friend&apos;s Room</strong>
              <button
                type="button"
                className={`btn ${clipboardInvite ? 'btn-primary' : 'btn-secondary'}`}
                style={{ padding: '4px 10px', fontSize: 11.5 }}
                disabled={joining}
                onClick={() =>
                  void (clipboardInvite ? submit(false, clipboardInvite) : handlePasteAndJoin())
                }
              >
                <ClipboardPaste size={13} />
                {clipboardInvite ? 'Join Copied Room (1-Click)' : 'Paste & Join'}
              </button>
            </div>
            <div className="input-row">
              <input
                className="text-input"
                value={inviteInput}
                onChange={(e) => setInviteInput(e.target.value)}
                placeholder="Or paste nullmesh://join?... invite link"
              />
              <button
                type="button"
                className="btn btn-secondary"
                style={{ whiteSpace: 'nowrap' }}
                disabled={joining || !inviteInput.trim()}
                onClick={() => void submit(false)}
              >
                <LogIn size={15} />
                Join
              </button>
            </div>
          </div>

          {/* Collapsible Advanced Settings */}
          <button
            type="button"
            className="btn btn-secondary"
            style={{ width: '100%', justifyContent: 'space-between', fontSize: 12 }}
            onClick={() => setShowAdvanced((v) => !v)}
          >
            <span>Advanced Quality, Codec, Slots &amp; Server Settings</span>
            {showAdvanced ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>

          {showAdvanced && (
            <div
              style={{
                marginTop: 10,
                padding: 12,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 10,
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div className="field-group">
                  <label className="field-label">Video Codec</label>
                  <select
                    className="select-input"
                    value={preferredCodec}
                    onChange={(e) => {
                      const next = e.target.value as VideoCodecPreference;
                      setPreferredCodec(next);
                      notifySavedPrefs({ preferredCodec: next });
                    }}
                  >
                    <option value="h264">H.264 (Recommended · GPU Hardware)</option>
                    <option value="av1">AV1 (Experimental · Often CPU on Windows)</option>
                    <option value="hevc">HEVC / H.265</option>
                    <option value="vp9">VP9</option>
                  </select>
                </div>
                <div className="field-group">
                  <label className="field-label">Screen Preset</label>
                  <select
                    className="select-input"
                    value={screenPresetId}
                    onChange={(e) => {
                      const next = e.target.value as VideoPresetId;
                      setScreenPresetId(next);
                      notifySavedPrefs({ screenPresetId: next });
                    }}
                  >
                    <option value="1440p60-high">High Quality · 1440p 60fps (16 Mbps)</option>
                    <option value="1080p30">Medium Quality · 1080p 30fps (4.5 Mbps)</option>
                    <option value="720p30">Low Quality · 720p 30fps (1.8 Mbps)</option>
                    <option value="4k60">4K60 Source (28 Mbps)</option>
                    <option value="1440p60-balanced">1440p60 Balanced (10 Mbps)</option>
                    <option value="1080p60-ultra">1080p60 Ultra (10 Mbps)</option>
                    <option value="1080p60-balanced">1080p60 Balanced (6 Mbps)</option>
                    <option value="720p60">720p60 (3.5 Mbps)</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                <div className="field-group">
                  <label className="field-label">Audio Mode</label>
                  <select
                    className="select-input"
                    value={audioProfileId}
                    onChange={(e) => {
                      const next = e.target.value as AudioProfileId;
                      setAudioProfileId(next);
                      notifySavedPrefs({ audioProfileId: next });
                    }}
                  >
                    <option value="voice-clean">Voice (96k)</option>
                    <option value="music-128">Music (128k Stereo)</option>
                    <option value="studio-256">Studio (256k Stereo)</option>
                  </select>
                </div>
                <div className="field-group">
                  <label className="field-label">Screen Slots</label>
                  <select
                    className="select-input"
                    value={maxScreenSlots}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setMaxScreenSlots(next);
                      notifySavedPrefs({ maxScreenSlots: next });
                    }}
                  >
                    <option value={1}>1 Concurrent</option>
                    <option value={2}>2 Concurrent</option>
                    <option value={3}>3 Concurrent</option>
                    <option value={4}>4 Concurrent</option>
                    <option value={6}>6 Concurrent (All Peers)</option>
                  </select>
                </div>
                <div className="field-group">
                  <label className="field-label">Uplink Cap (kbps)</label>
                  <input
                    type="number"
                    className="text-input"
                    value={uplinkCapKbps}
                    min={2000}
                    max={150000}
                    step={1000}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setUplinkCapKbps(next);
                      notifySavedPrefs({ uplinkCapKbps: next });
                    }}
                  />
                </div>
              </div>

              <div className="field-group" style={{ marginBottom: 8 }}>
                <label className="field-label">Custom Signaling URL (Optional)</label>
                <input
                  className="text-input"
                  value={signalingUrl}
                  onChange={(e) => setSignalingUrl(e.target.value)}
                  placeholder="ws://127.0.0.1:8443"
                />
              </div>

              <div className="field-group" style={{ marginBottom: 0 }}>
                <label className="field-label">
                  <Radio size={11} style={{ marginRight: 5, verticalAlign: 'middle' }} />
                  STUN / Optional TURN
                </label>
                <input
                  className="text-input"
                  style={{ marginBottom: 6, fontSize: 12 }}
                  value={stunUrl}
                  onChange={(e) => setStunUrl(e.target.value)}
                  placeholder="stun:stun.l.google.com:19302"
                />
                <input
                  className="text-input"
                  style={{ marginBottom: 6, fontSize: 12 }}
                  value={turnUrl}
                  onChange={(e) => setTurnUrl(e.target.value)}
                  placeholder="Optional: turn:relay.example.com:3478"
                />
                {turnUrl.trim() && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <input
                      className="text-input"
                      style={{ fontSize: 12 }}
                      value={turnUser}
                      onChange={(e) => setTurnUser(e.target.value)}
                      placeholder="TURN user"
                    />
                    <input
                      type="password"
                      className="text-input"
                      style={{ fontSize: 12 }}
                      value={turnCredential}
                      onChange={(e) => setTurnCredential(e.target.value)}
                      placeholder="TURN secret"
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="status-panel">
          <div style={{ fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={16} color="#5fe094" />
            Zero-Trace &amp; Media Readiness
          </div>

          <div className="status-row">
            <span>Disk Persistence</span>
            <span className={`pill ${rememberSettings ? 'pill-amber' : 'pill-green'}`}>
              {rememberSettings ? 'LOCAL PREFS ONLY' : 'DISABLED (RAM-ONLY)'}
            </span>
          </div>
          <div className="status-row">
            <span>DRM / HDCP / Blackout</span>
            <span className="pill pill-cyan">NONE (UNRESTRICTED)</span>
          </div>
          <div className="status-row">
            <span>Media E2EE</span>
            <span className="pill pill-green">DTLS-SRTP + SFrame AES-GCM</span>
          </div>
          <div className="status-row">
            <span>Room Mesh Cap</span>
            <span className="pill">6 Peers Max</span>
          </div>
          <div className="status-row">
            <span>Capture Backend</span>
            <span className="pill">
              {platformInfo ? platformInfo.displayServer : 'browser-display'}
            </span>
          </div>
          <div className="status-row">
            <span>Audio Backend</span>
            <span className="pill">
              {platformInfo ? platformInfo.audioBackend : 'web-audio'}
            </span>
          </div>
          <div className="status-row">
            <span>Runtime Backing</span>
            <span className={`pill ${platformInfo?.isRamTempBacked ? 'pill-green' : 'pill-amber'}`}>
              {platformInfo?.isRamTempBacked ? '/dev/shm RAM' : 'Ephemeral Partition'}
            </span>
          </div>
          <div className="status-row">
            <span>Primary Encoder</span>
            <span className={`pill ${preferredCodec === 'h264' ? 'pill-green' : ''}`}>
              <Cpu size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
              {preferredCodec === 'h264'
                ? 'H.264 (GPU Hardware)'
                : preferredCodec === 'av1'
                  ? `AV1 (${topEncoder?.codec === 'av1' && topEncoder.hardware ? topEncoder.implementation : 'WebRTC'})`
                  : preferredCodec.toUpperCase()}
            </span>
          </div>

          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4, marginTop: 4 }}>
            <Lock size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
            Signaling sees only a SHA-256 hash of your room secret; all SDP, ICE, chat, voice, and
            screen streams are encrypted end-to-end.
          </div>

          {onExportDebugLog && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{
                marginTop: 10,
                width: '100%',
                fontSize: 11.5,
                padding: '7px 10px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
              onClick={() => {
                onExportDebugLog();
                setDebugExported(true);
                window.setTimeout(() => setDebugExported(false), 2000);
              }}
            >
              <Download size={12} />
              {debugExported ? 'Debug Log Exported!' : 'Export Debug Log (RAM-Only)'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
