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
  KeyRound,
  Eye,
  EyeOff,
  RefreshCw,
  Trash2,
  Copy,
  Check,
  Smartphone,
} from 'lucide-react';
import {
  DEFAULT_NOSTR_RELAYS,
  MIN_PASSPHRASE_LENGTH,
  buildOtpAuthUri,
  computeTotpCode,
  formatTotpSecretGrouped,
  generateStrongPassphrase,
  generateTotpSecretBase32,
  getTotpSecondsRemaining,
  isGuestPassUri,
  verifyTotpCode,
  type AudioProfileId,
  type PlatformCaptureInfo,
  type VideoCodecPreference,
  type VideoPresetId,
} from '@nullmesh/core';
import type { JoinRoomConfig } from '../webrtc/peerMesh.js';
import { detectHardwareAv1Support } from '../webrtc/codecHardwareDetect.js';
import type { LocalPreferences } from '../../electron/localPreferences.js';
import type { SavedPermanentRoom } from '../../electron/roomVault.js';

interface RoomGateProps {
  platformInfo: PlatformCaptureInfo | null;
  joining: boolean;
  error: string | null;
  initialInputDeviceId?: string;
  initialOutputDeviceId?: string;
  rememberSettings?: boolean;
  savedPrefs?: LocalPreferences;
  vaultAvailable?: boolean;
  savedRooms?: SavedPermanentRoom[];
  onSavePermanentRoom?: (room: SavedPermanentRoom) => Promise<{ ok: boolean; error?: string }>;
  onDeletePermanentRoom?: (roomId: string) => Promise<void> | void;
  onClearRoomVault?: () => Promise<void> | void;
  onToggleRememberSettings?: (enabled: boolean, currentPrefs: LocalPreferences) => Promise<void> | void;
  onUpdateSavedPrefs?: (patch: LocalPreferences) => void;
  onExportDebugLog?: () => void;
  onJoinOrCreate: (config: JoinRoomConfig) => Promise<void>;
  updateInfo?: {
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string | null;
    canSelfUpdate?: boolean;
  } | null;
  updatingApp?: boolean;
  onInstallUpdate?: () => void;
}

export const RoomGate: React.FC<RoomGateProps> = ({
  platformInfo,
  joining,
  error,
  initialInputDeviceId = '',
  initialOutputDeviceId = '',
  rememberSettings = false,
  savedPrefs,
  vaultAvailable = false,
  savedRooms = [],
  onSavePermanentRoom,
  onDeletePermanentRoom,
  onClearRoomVault,
  onToggleRememberSettings,
  onUpdateSavedPrefs,
  onExportDebugLog,
  onJoinOrCreate,
  updateInfo,
  updatingApp = false,
  onInstallUpdate,
}) => {
  const [entryTab, setEntryTab] = useState<'permanent' | 'ephemeral'>('permanent');
  const [displayName, setDisplayName] = useState('');
  const [inviteInput, setInviteInput] = useState('');
  const [clipboardInvite, setClipboardInvite] = useState<string | null>(null);
  const [publicOnline, setPublicOnline] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showSystemInfo, setShowSystemInfo] = useState(false);

  const [permRoomName, setPermRoomName] = useState('');
  const [permPassphrase, setPermPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [permTotpEnabled, setPermTotpEnabled] = useState(false);
  const [permTotpSecret, setPermTotpSecret] = useState('');
  const [requireTotpOnJoin, setRequireTotpOnJoin] = useState(false);
  const [saveToVault, setSaveToVault] = useState(false);
  const [liveTotpCode, setLiveTotpCode] = useState('------');
  const [totpRemainingSec, setTotpRemainingSec] = useState(30);
  const [copiedAuthUri, setCopiedAuthUri] = useState(false);
  const [copiedPassphrase, setCopiedPassphrase] = useState(false);
  const [permError, setPermError] = useState<string | null>(null);
  const [promptRoomId, setPromptRoomId] = useState<string | null>(null);
  const [promptTotpInput, setPromptTotpInput] = useState('');
  const [promptTotpError, setPromptTotpError] = useState<string | null>(null);
  const [relayUrlsText, setRelayUrlsText] = useState(DEFAULT_NOSTR_RELAYS.join(', '));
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
        setClipboardInvite(
          text.startsWith('nullmesh://join') || isGuestPassUri(text) ? text : null
        );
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
  const [av1HwSupported, setAv1HwSupported] = useState(false);
  const [screenPresetId, setScreenPresetId] = useState<VideoPresetId>('1440p60-high');
  const [audioProfileId, setAudioProfileId] = useState<AudioProfileId>('voice-clean');
  const [uplinkCapKbps, setUplinkCapKbps] = useState(25000);
  const hydratedPrefsRef = useRef(false);
  const userChoseCodecRef = useRef(false);
  const savedPrefsRef = useRef<LocalPreferences | undefined>(savedPrefs);
  savedPrefsRef.current = savedPrefs;
  const rememberSettingsRef = useRef(rememberSettings);
  rememberSettingsRef.current = rememberSettings;

  useEffect(() => {
    if (!rememberSettings || !savedPrefs || hydratedPrefsRef.current) return;
    hydratedPrefsRef.current = true;
    if (savedPrefs.displayName !== undefined) setDisplayName(savedPrefs.displayName);
    if (savedPrefs.inputDeviceId !== undefined) setInputDeviceId(savedPrefs.inputDeviceId);
    if (savedPrefs.outputDeviceId !== undefined) setOutputDeviceId(savedPrefs.outputDeviceId);
    if (savedPrefs.preferredCodec) {
      userChoseCodecRef.current = true;
      setPreferredCodec(savedPrefs.preferredCodec);
    }
    if (savedPrefs.screenPresetId) setScreenPresetId(savedPrefs.screenPresetId);
    if (savedPrefs.audioProfileId) setAudioProfileId(savedPrefs.audioProfileId);
    if (savedPrefs.maxScreenSlots !== undefined) setMaxScreenSlots(savedPrefs.maxScreenSlots);
    if (savedPrefs.uplinkCapKbps !== undefined) setUplinkCapKbps(savedPrefs.uplinkCapKbps);
  }, [rememberSettings, savedPrefs]);

  useEffect(() => {
    let cancelled = false;
    void detectHardwareAv1Support().then((supported) => {
      if (cancelled) return;
      setAv1HwSupported(supported);
      if (
        supported &&
        !userChoseCodecRef.current &&
        !(rememberSettingsRef.current && savedPrefsRef.current?.preferredCodec)
      ) {
        setPreferredCodec('av1');
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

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

  const parseRelayUrls = (): string[] =>
    relayUrlsText
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.startsWith('wss://') || s.startsWith('ws://'));

  useEffect(() => {
    if (!permTotpEnabled || !permTotpSecret.trim()) {
      setLiveTotpCode('------');
      return;
    }
    let cancelled = false;
    const tick = async () => {
      try {
        const code = await computeTotpCode(permTotpSecret);
        if (!cancelled) {
          setLiveTotpCode(code);
          setTotpRemainingSec(getTotpSecondsRemaining());
        }
      } catch {
        if (!cancelled) {
          setLiveTotpCode('INVALID');
        }
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [permTotpEnabled, permTotpSecret]);

  const submitPermanent = async (opts: {
    name: string;
    passphrase: string;
    totpSecret?: string;
    relays?: string[];
    saveToVault?: boolean;
    requireTotp?: boolean;
  }) => {
    setPermError(null);
    const cleanPass = opts.passphrase.trim();
    if (cleanPass.length < MIN_PASSPHRASE_LENGTH) {
      setPermError(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
      return;
    }
    const cleanTotp = opts.totpSecret?.trim() || undefined;
    if (cleanTotp) {
      try {
        await computeTotpCode(cleanTotp);
      } catch (err) {
        setPermError(err instanceof Error ? err.message : 'Invalid Base32 authenticator secret');
        return;
      }
    }

    stopMicTest();
    const relays = opts.relays && opts.relays.length > 0 ? opts.relays : parseRelayUrls();

    if (opts.saveToVault && onSavePermanentRoom) {
      const saveRes = await onSavePermanentRoom({
        id: `room-${Date.now().toString(36)}`,
        name: opts.name.trim() || 'Squad Room',
        passphrase: cleanPass,
        ...(cleanTotp ? { totpSecret: cleanTotp } : {}),
        requireTotpOnJoin: Boolean(cleanTotp && opts.requireTotp),
        relays,
        createdAtMs: Date.now(),
      });
      if (!saveRes.ok && saveRes.error) {
        setPermError(saveRes.error);
        return;
      }
    }

    await onJoinOrCreate({
      displayName,
      signalingUrl,
      roomMode: 'permanent',
      permanentRoomName: opts.name.trim() || 'Permanent Room',
      permanentPassphrase: cleanPass,
      permanentTotpSecret: cleanTotp,
      permanentRelays: relays,
      iceServers: buildIceServers(),
      maxScreenSlots,
      preferredCodec,
      screenPresetId,
      audioProfileId,
      uplinkCapKbps,
      inputDeviceId: inputDeviceId || undefined,
      outputDeviceId: outputDeviceId || undefined,
      noiseSuppression: savedPrefs?.noiseSuppression,
      voiceIsolation: savedPrefs?.voiceIsolation,
      smartNoiseGate: savedPrefs?.smartNoiseGate,
      echoCancellation: savedPrefs?.echoCancellation,
      autoGainControl: savedPrefs?.autoGainControl,
      voiceCompressorEnabled: savedPrefs?.voiceCompressorEnabled,
      transmissionMode: savedPrefs?.transmissionMode,
      vadThresholdDb: savedPrefs?.vadThresholdDb,
    });
  };

  const handleEnterSavedRoom = async (room: SavedPermanentRoom) => {
    setPromptTotpError(null);
    if (room.requireTotpOnJoin && room.totpSecret) {
      if (promptRoomId !== room.id) {
        setPromptRoomId(room.id);
        setPromptTotpInput('');
        return;
      }
      const valid = await verifyTotpCode(room.totpSecret, promptTotpInput);
      if (!valid) {
        setPromptTotpError('Invalid or expired 6-digit authenticator code.');
        return;
      }
    }
    setPromptRoomId(null);
    setPromptTotpInput('');
    await submitPermanent({
      name: room.name,
      passphrase: room.passphrase,
      totpSecret: room.totpSecret,
      relays: room.relays,
    });
  };

  const submit = async (createNew: boolean, explicitInvite?: string) => {
    stopMicTest();
    const targetInvite = createNew ? undefined : (explicitInvite ?? inviteInput).trim();
    if (!createNew && targetInvite && isGuestPassUri(targetInvite)) {
      await onJoinOrCreate({
        displayName,
        signalingUrl,
        roomMode: 'permanent',
        guestPassUri: targetInvite,
        iceServers: buildIceServers(),
        maxScreenSlots,
        preferredCodec,
        screenPresetId,
        audioProfileId,
        uplinkCapKbps,
        inputDeviceId: inputDeviceId || undefined,
        outputDeviceId: outputDeviceId || undefined,
        noiseSuppression: savedPrefs?.noiseSuppression,
        voiceIsolation: savedPrefs?.voiceIsolation,
        smartNoiseGate: savedPrefs?.smartNoiseGate,
        echoCancellation: savedPrefs?.echoCancellation,
        autoGainControl: savedPrefs?.autoGainControl,
        voiceCompressorEnabled: savedPrefs?.voiceCompressorEnabled,
        transmissionMode: savedPrefs?.transmissionMode,
        vadThresholdDb: savedPrefs?.vadThresholdDb,
      });
      return;
    }
    await onJoinOrCreate({
      displayName,
      signalingUrl,
      roomMode: 'ephemeral',
      inviteInput: targetInvite,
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
      voiceIsolation: savedPrefs?.voiceIsolation,
      smartNoiseGate: savedPrefs?.smartNoiseGate,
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
        {/* Top Bar: Brand Header + System Info Drawer Toggle + Debug Export */}
        <div className="gate-topbar">
          <div className="gate-header" style={{ marginBottom: 0 }}>
            <div className="brand-badge">
              <img src="./icon.png" alt="NullMesh" className="brand-badge-img" />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h1 className="gate-title">NullMesh</h1>
                <span className="pill pill-cyan">v{__NULLMESH_VERSION__}</span>
                {updateInfo?.updateAvailable && updateInfo.latestVersion && (
                  onInstallUpdate ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={updatingApp}
                      style={{ padding: '3px 10px', fontSize: 11.5, borderRadius: 999 }}
                      title="Pull latest update from GitHub, rebuild, and relaunch NullMesh"
                      onClick={onInstallUpdate}
                    >
                      <RefreshCw size={11} />
                      {updatingApp ? 'Updating...' : `Update to v${updateInfo.latestVersion}`}
                    </button>
                  ) : (
                    <span
                      className="pill pill-amber"
                      title="Close NullMesh and relaunch from your shortcut to pull the latest update"
                    >
                      Update v{updateInfo.latestVersion} available
                    </span>
                  )
                )}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                Zero-Trace · Encrypted P2P Voice &amp; Stage (Up to 6 Peers)
              </div>
            </div>
          </div>

          <div className="gate-topbar-actions">
            <button
              type="button"
              className="btn btn-secondary"
              aria-expanded={showSystemInfo}
              style={{ padding: '6px 11px', fontSize: 12 }}
              onClick={() => setShowSystemInfo((v) => !v)}
            >
              <ShieldCheck size={14} color="#5fe094" />
              System Info
              {showSystemInfo ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            {onExportDebugLog && (
              <button
                type="button"
                className="btn btn-secondary"
                title="Export RAM-only debug log to Downloads (Ctrl+5)"
                style={{ padding: '6px 11px', fontSize: 12 }}
                onClick={() => {
                  onExportDebugLog();
                  setDebugExported(true);
                  window.setTimeout(() => setDebugExported(false), 2000);
                }}
              >
                <Download size={13} />
                {debugExported ? 'Saved!' : 'Debug Log'}
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Zero-Trace & Media Readiness Drawer */}
        {showSystemInfo && (
          <div className="gate-readiness-drawer">
            <div style={{ fontWeight: 700, fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={15} color="#5fe094" />
              Zero-Trace &amp; Media Readiness
            </div>

            <div className="gate-readiness-grid">
              <div className="status-row">
                <span>Disk Persistence</span>
                <span
                  className={`pill ${
                    rememberSettings || savedRooms.length > 0 ? 'pill-amber' : 'pill-green'
                  }`}
                >
                  {rememberSettings && savedRooms.length > 0
                    ? 'PREFS + ENCRYPTED VAULT'
                    : savedRooms.length > 0
                      ? 'ENCRYPTED VAULT'
                      : rememberSettings
                        ? 'LOCAL PREFS ONLY'
                        : 'DISABLED (RAM-ONLY)'}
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
                <span
                  className={`pill ${
                    preferredCodec === 'h264' || (preferredCodec === 'av1' && av1HwSupported)
                      ? 'pill-green'
                      : ''
                  }`}
                >
                  <Cpu size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                  {preferredCodec === 'h264'
                    ? 'H.264 (GPU Hardware)'
                    : preferredCodec === 'av1'
                      ? av1HwSupported
                        ? 'AV1 (GPU Hardware)'
                        : topEncoder?.codec === 'av1' && topEncoder.hardware
                          ? `AV1 (${topEncoder.implementation})`
                          : 'AV1 (Software / WebRTC)'
                      : preferredCodec.toUpperCase()}
                </span>
              </div>
            </div>

            <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4 }}>
              <Lock size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
              Signaling sees only a SHA-256 hash of your room secret; all SDP, ICE, chat, voice, and
              screen streams are encrypted end-to-end.
            </div>
          </div>
        )}

        {(error || permError) && (
          <div className="error-banner">{permError || error}</div>
        )}

        {clipboardInvite && entryTab === 'permanent' && (
          <div
            style={{
              padding: '8px 11px',
              borderRadius: 10,
              background: 'rgba(56, 189, 248, 0.1)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              fontSize: 12,
            }}
          >
            <span>
              {isGuestPassUri(clipboardInvite)
                ? 'Copied 1-time Guest Pass detected'
                : 'Copied `nullmesh://join` invite link detected'}
            </span>
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '5px 10px', fontSize: 11.5, whiteSpace: 'nowrap' }}
              disabled={joining}
              onClick={() => void submit(false, clipboardInvite)}
            >
              <ClipboardPaste size={12} />
              {isGuestPassUri(clipboardInvite) ? 'Join as Guest' : 'Join Link'}
            </button>
          </div>
        )}

        {/* Main 2-Column Home Layout: Left = Your Setup, Right = Rooms */}
        <div className="gate-grid">
          {/* Left Column: Profile, Audio & Advanced Settings */}
          <div className="gate-col">
            <div className="gate-panel">
              <div className="gate-section-label" style={{ marginBottom: 10 }}>
                <span>Your Profile &amp; Audio</span>
              </div>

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

              <div className="field-group">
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

              <div className="field-group" style={{ marginBottom: 10 }}>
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

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  marginBottom: onToggleRememberSettings ? 10 : 0,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'rgba(9, 12, 20, 0.6)',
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
                        : 'Click Test Mic to hear yourself through your headset'}
                  </div>
                </div>
              </div>

              {onToggleRememberSettings && (
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 9,
                    padding: '9px 11px',
                    borderRadius: 8,
                    background: rememberSettings ? 'rgba(245, 158, 11, 0.08)' : 'rgba(9, 12, 20, 0.55)',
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
                      Only saves display name, mic/headset &amp; media prefs locally — never rooms,
                      peers, IPs, or chat.
                    </div>
                  </div>
                </label>
              )}
            </div>

            {/* Collapsible Advanced Settings */}
            <div>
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
                    marginTop: 8,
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
                          userChoseCodecRef.current = true;
                          setPreferredCodec(next);
                          notifySavedPrefs({ preferredCodec: next });
                        }}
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
                    <label className="field-label">Custom Signaling URL (Quick Invite Mode)</label>
                    <input
                      className="text-input"
                      value={signalingUrl}
                      onChange={(e) => setSignalingUrl(e.target.value)}
                      placeholder="ws://127.0.0.1:8443"
                    />
                  </div>

                  <div className="field-group" style={{ marginBottom: 8 }}>
                    <label className="field-label">Ephemeral Relays (Permanent Rooms)</label>
                    <input
                      className="text-input"
                      style={{ fontSize: 12 }}
                      value={relayUrlsText}
                      onChange={(e) => setRelayUrlsText(e.target.value)}
                      placeholder={DEFAULT_NOSTR_RELAYS.join(', ')}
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
          </div>

          {/* Right Column: Saved Rooms + Tabbed Room Entry Card */}
          <div className="gate-col">
            {savedRooms.length > 0 && (
              <div className="gate-panel">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 10,
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13 }}>Saved Rooms</strong>
                    <span className="pill" style={{ fontSize: 10.5 }}>OS Keychain</span>
                  </div>
                  {onClearRoomVault && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() => void onClearRoomVault()}
                      title="Scrub all saved rooms from disk"
                    >
                      Wipe Vault
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {savedRooms.map((room) => (
                    <div
                      key={room.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'rgba(9, 12, 20, 0.72)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span>{room.name}</span>
                            {room.totpSecret ? (
                              <span className="pill pill-cyan">
                                {room.requireTotpOnJoin ? '2FA Prompt' : '2FA Key'}
                              </span>
                            ) : (
                              <span className="pill pill-green">1-Click</span>
                            )}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <button
                            type="button"
                            className="btn btn-primary"
                            style={{ padding: '5px 11px', fontSize: 12 }}
                            disabled={joining}
                            onClick={() => void handleEnterSavedRoom(room)}
                          >
                            <LogIn size={12} />
                            Enter
                          </button>
                          {onDeletePermanentRoom && (
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ padding: '5px 7px' }}
                              title="Delete saved room"
                              onClick={() => void onDeletePermanentRoom(room.id)}
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                      {promptRoomId === room.id && (
                        <form
                          style={{ marginTop: 8, display: 'flex', gap: 6, alignItems: 'center' }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleEnterSavedRoom(room);
                          }}
                        >
                          <input
                            className="text-input"
                            style={{ fontSize: 12, padding: '6px 8px' }}
                            value={promptTotpInput}
                            onChange={(e) => setPromptTotpInput(e.target.value)}
                            placeholder="Enter 6-digit authenticator code"
                            maxLength={8}
                            autoFocus
                          />
                          <button
                            type="submit"
                            className="btn btn-primary"
                            style={{ padding: '6px 10px', fontSize: 11.5, whiteSpace: 'nowrap' }}
                            disabled={joining}
                          >
                            Unlock
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: '6px 8px', fontSize: 11.5 }}
                            onClick={() => {
                              setPromptRoomId(null);
                              setPromptTotpError(null);
                            }}
                          >
                            Cancel
                          </button>
                        </form>
                      )}
                      {promptRoomId === room.id && promptTotpError && (
                        <div style={{ fontSize: 11, color: '#f87171', marginTop: 4 }}>
                          {promptTotpError}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Room Entry Card with Unmistakable Underline Tabs */}
            <div className="gate-entry-card">
              <div className="gate-tabs" role="tablist" aria-label="Room entry mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={entryTab === 'permanent'}
                  className={`gate-tab ${entryTab === 'permanent' ? 'active' : ''}`}
                  onClick={() => setEntryTab('permanent')}
                >
                  <span className="gate-tab-title">
                    <KeyRound size={14} />
                    Passphrase Room
                  </span>
                  <span className="gate-tab-hint">Permanent · No Link</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={entryTab === 'ephemeral'}
                  className={`gate-tab ${entryTab === 'ephemeral' ? 'active' : ''}`}
                  onClick={() => setEntryTab('ephemeral')}
                >
                  <span className="gate-tab-title">
                    <Globe size={14} />
                    Invite Link
                  </span>
                  <span className="gate-tab-hint">1-Time Tunnel</span>
                </button>
              </div>

              <div className="gate-entry-body">
                {entryTab === 'permanent' ? (
                  <>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 10, lineHeight: 1.4 }}>
                      Join or create a permanent room with a shared passphrase — whoever enters
                      first opens it automatically.
                    </div>

                    <div className="field-group" style={{ marginBottom: 8 }}>
                      <label className="field-label">Room Label (Local Only, Optional)</label>
                      <input
                        className="text-input"
                        value={permRoomName}
                        onChange={(e) => setPermRoomName(e.target.value)}
                        placeholder="e.g. Squad HQ"
                        maxLength={48}
                      />
                    </div>

                    <div className="field-group" style={{ marginBottom: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <label className="field-label" style={{ marginBottom: 0 }}>
                          Secret Room Passphrase (Shared Key)
                        </label>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {permPassphrase.trim() && (
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ padding: '2px 7px', fontSize: 10.5 }}
                              onClick={async () => {
                                try {
                                  if (window.nullmeshAPI?.isElectron) {
                                    await window.nullmeshAPI.writeClipboardText(permPassphrase.trim());
                                  } else {
                                    await navigator.clipboard.writeText(permPassphrase.trim());
                                  }
                                  setCopiedPassphrase(true);
                                  setTimeout(() => setCopiedPassphrase(false), 1600);
                                } catch {
                                  // ignore
                                }
                              }}
                            >
                              {copiedPassphrase ? <Check size={11} color="#5fe094" /> : <Copy size={11} />}
                              {copiedPassphrase ? 'Copied' : 'Copy'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: '2px 7px', fontSize: 10.5 }}
                            onClick={() => {
                              setPermPassphrase(generateStrongPassphrase());
                              setShowPassphrase(true);
                            }}
                          >
                            <RefreshCw size={11} />
                            Generate
                          </button>
                        </div>
                      </div>
                      <div className="input-row">
                        <input
                          type={showPassphrase ? 'text' : 'password'}
                          className="text-input"
                          value={permPassphrase}
                          onChange={(e) => setPermPassphrase(e.target.value)}
                          onKeyDown={(e) => {
                            if (
                              e.key === 'Enter' &&
                              !joining &&
                              permPassphrase.trim().length >= MIN_PASSPHRASE_LENGTH
                            ) {
                              e.preventDefault();
                              void submitPermanent({
                                name: permRoomName,
                                passphrase: permPassphrase,
                                totpSecret: permTotpEnabled ? permTotpSecret : undefined,
                                saveToVault: vaultAvailable && saveToVault,
                                requireTotp: requireTotpOnJoin,
                              });
                            }
                          }}
                          placeholder="Enter shared passphrase (min 6 chars) or click Generate"
                          maxLength={256}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ padding: '0 10px' }}
                          title={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                          onClick={() => setShowPassphrase((v) => !v)}
                        >
                          {showPassphrase ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                    </div>

                    {/* Optional 30s Rotating TOTP Authenticator Lock */}
                    <div
                      style={{
                        marginBottom: 8,
                        padding: '9px 10px',
                        borderRadius: 9,
                        background: 'rgba(9, 12, 20, 0.58)',
                        border: permTotpEnabled
                          ? '1px solid rgba(56, 189, 248, 0.45)'
                          : '1px solid var(--border)',
                      }}
                    >
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                        <input
                          type="checkbox"
                          checked={permTotpEnabled}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setPermTotpEnabled(checked);
                            if (checked && !permTotpSecret.trim()) {
                              setPermTotpSecret(generateTotpSecretBase32());
                            }
                          }}
                        />
                        <Smartphone size={13} color="#38bdf8" />
                        Enable 30s Rotating Authenticator Lock (2FA)
                      </label>

                      {permTotpEnabled && (
                        <div style={{ marginTop: 8 }}>
                          <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                            <input
                              className="text-input"
                              style={{ fontSize: 11.5, fontFamily: 'monospace' }}
                              value={permTotpSecret}
                              onChange={(e) => setPermTotpSecret(e.target.value.toUpperCase())}
                              placeholder="Base32 Authenticator Secret"
                            />
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ padding: '5px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                              onClick={() => setPermTotpSecret(generateTotpSecretBase32())}
                            >
                              <RefreshCw size={11} />
                              New Key
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ padding: '5px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                              onClick={async () => {
                                try {
                                  const uri = buildOtpAuthUri(
                                    permRoomName || 'Permanent Room',
                                    permTotpSecret
                                  );
                                  if (window.nullmeshAPI?.isElectron) {
                                    await window.nullmeshAPI.writeClipboardText(uri);
                                  } else {
                                    await navigator.clipboard.writeText(uri);
                                  }
                                  setCopiedAuthUri(true);
                                  setTimeout(() => setCopiedAuthUri(false), 1800);
                                } catch {
                                  // ignore
                                }
                              }}
                            >
                              {copiedAuthUri ? <Check size={11} color="#5fe094" /> : <Copy size={11} />}
                              {copiedAuthUri ? 'Copied URI' : 'Auth URI'}
                            </button>
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '6px 9px',
                              borderRadius: 7,
                              background: 'rgba(14, 165, 233, 0.08)',
                              border: '1px solid rgba(56, 189, 248, 0.25)',
                              fontSize: 11.5,
                            }}
                          >
                            <div>
                              <span style={{ color: 'var(--text-muted)', marginRight: 6 }}>Live 6-Digit Code:</span>
                              <strong style={{ letterSpacing: 2, fontFamily: 'monospace', color: '#38bdf8', fontSize: 13 }}>
                                {liveTotpCode.length === 6
                                  ? `${liveTotpCode.slice(0, 3)} ${liveTotpCode.slice(3)}`
                                  : liveTotpCode}
                              </strong>
                            </div>
                            <span className="pill">{totpRemainingSec}s</span>
                          </div>

                          {permTotpSecret.trim() && (
                            <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4, fontFamily: 'monospace' }}>
                              Key: {formatTotpSecretGrouped(permTotpSecret)}
                            </div>
                          )}

                          {saveToVault && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 7, fontSize: 11.5, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={requireTotpOnJoin}
                                onChange={(e) => setRequireTotpOnJoin(e.target.checked)}
                              />
                              Require typing this 6-digit code every time I enter from Saved Rooms
                            </label>
                          )}
                        </div>
                      )}
                    </div>

                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                        marginBottom: 12,
                        fontSize: 11.5,
                        color: vaultAvailable ? 'var(--text-secondary)' : 'var(--text-muted)',
                        cursor: vaultAvailable ? 'pointer' : 'not-allowed',
                      }}
                    >
                      <input
                        type="checkbox"
                        disabled={!vaultAvailable}
                        checked={vaultAvailable && saveToVault}
                        onChange={(e) => setSaveToVault(e.target.checked)}
                        style={{ marginTop: 2 }}
                      />
                      <span>
                        {vaultAvailable
                          ? 'Save encrypted to OS keychain for 1-click entry (erased on Panic Wipe)'
                          : 'OS keychain vault unavailable — Zero-Disk RAM mode active'}
                      </span>
                    </label>

                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ width: '100%' }}
                      disabled={joining || permPassphrase.trim().length < MIN_PASSPHRASE_LENGTH}
                      onClick={() =>
                        void submitPermanent({
                          name: permRoomName,
                          passphrase: permPassphrase,
                          totpSecret: permTotpEnabled ? permTotpSecret : undefined,
                          saveToVault: vaultAvailable && saveToVault,
                          requireTotp: requireTotpOnJoin,
                        })
                      }
                    >
                      <KeyRound size={15} />
                      {joining ? 'Connecting via Ephemeral Relays...' : 'Enter Permanent Room'}
                    </button>
                  </>
                ) : (
                  <>
                    {/* Join a Friend's Room */}
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 8,
                          gap: 8,
                        }}
                      >
                        <strong style={{ fontSize: 13 }}>Join a Friend&apos;s Room</strong>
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
                          placeholder="Or paste nullmesh://join?... or nullmesh://guest#... pass"
                        />
                        <button
                          type="button"
                          className={`btn ${inviteInput.trim() ? 'btn-primary' : 'btn-secondary'}`}
                          style={{ whiteSpace: 'nowrap' }}
                          disabled={joining || !inviteInput.trim()}
                          onClick={() => void submit(false)}
                        >
                          <LogIn size={15} />
                          Join
                        </button>
                      </div>
                    </div>

                    <div style={{ borderTop: '1px solid var(--border-subtle)', margin: '14px 0' }} />

                    {/* Host a New 1-Time Room */}
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 8,
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <strong style={{ fontSize: 13 }}>Host a New 1-Time Room</strong>
                        {window.nullmeshAPI?.isElectron && (
                          <div className="gate-mini-segment">
                            <button
                              type="button"
                              className={`gate-mini-segment-btn ${publicOnline ? 'active' : ''}`}
                              onClick={() => setPublicOnline(true)}
                            >
                              <Globe size={12} />
                              Online Link
                            </button>
                            <button
                              type="button"
                              className={`gate-mini-segment-btn ${!publicOnline ? 'active' : ''}`}
                              onClick={() => setPublicOnline(false)}
                            >
                              <Wifi size={12} />
                              LAN / Local
                            </button>
                          </div>
                        )}
                      </div>

                      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 10, lineHeight: 1.4 }}>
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
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
