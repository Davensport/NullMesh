import React, { useEffect, useRef, useState } from 'react';
import {
  Copy,
  Check,
  Mic,
  MicOff,
  Headphones,
  VolumeX,
  MonitorUp,
  MonitorOff,
  AppWindow,
  Video,
  VideoOff,
  Settings,
  ShieldAlert,
  LogOut,
  Volume2,
  Music,
  Tv,
  Play,
  Pause,
  SkipForward,
  Square,
  Download,
  RefreshCw,
  Pencil,
  ListMusic,
  X,
  Plus,
  KeyRound,
  Smartphone,
  UserPlus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import {
  VIDEO_PRESETS,
  buildOtpAuthUri,
  computeTotpCode,
  formatDurationSec,
  getTotpSecondsRemaining,
  type VideoPresetId,
} from '@nullmesh/core';
import type { SavedSoundboardClip } from '../../electron/localPreferences.js';
import type { IframeScrapeOptions } from '../../electron/iframeScraper.js';
import type {
  WatchPartyScrapePreview,
  WatchResolveOptions,
} from '../../electron/watchPartyBot.js';
import type { MeshUiState } from '../webrtc/peerMesh.js';
import { BUILTIN_SOUNDBOARD_CLIPS, type SoundboardClip } from '../webrtc/soundboard.js';

export interface MusicBotDepsNotice {
  missing: Array<'yt-dlp' | 'ffmpeg'>;
  canAutoInstall: boolean;
  installing: boolean;
  error?: string;
}

interface VoiceSidebarProps {
  state: MeshUiState;
  transmissionMode: 'vad' | 'ptt';
  onToggleMute: () => void;
  onToggleDeafen: () => void;
  onOpenSharePicker: () => void;
  onStopScreenShare: () => void;
  onChangeStreamQuality: (presetId: VideoPresetId) => void;
  onToggleCamera: () => void;
  onOpenSettings: () => void;
  onPeerVolumeChange: (peerId: string, volumePct: number) => void;
  onStartMusicBot: () => void;
  onStopMusicBot: () => void;
  onMusicBotVolumeChange: (volumePct: number) => void;
  onMusicBotMuteToggle: (muted: boolean) => void;
  onMusicQuickCommand: (commandText: string) => void;
  onInstallMusicBotDeps?: () => void;
  musicBotDepsNotice?: MusicBotDepsNotice | null;
  onStartWatchParty?: () => void;
  onStopWatchParty?: () => void;
  onWatchPartyVolumeChange?: (volumePct: number) => void;
  onWatchPartyMuteToggle?: (muted: boolean) => void;
  onWatchQuickCommand?: (commandText: string) => void;
  onScrapeWatchUrl?: (
    url: string,
    options?: IframeScrapeOptions
  ) => Promise<WatchPartyScrapePreview>;
  onPlayScrapedWatchCandidate?: (candidateId: string) => Promise<void>;
  onWatchWithOptions?: (url: string, options: WatchResolveOptions) => Promise<void>;
  onLeave: () => void;
  onPanicWipe: () => void;
  onReconnect?: () => void;
  onCopyPermanentPassphrase?: () => Promise<boolean> | boolean;
  onCreateGuestPass?: () => Promise<boolean>;
  onRenameDisplayName?: (name: string) => Promise<void>;
  updateInfo?: {
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string | null;
    canSelfUpdate?: boolean;
  } | null;
  updatingApp?: boolean;
  onInstallUpdate?: () => void;
  customSoundClips?: SavedSoundboardClip[];
  rememberSettings?: boolean;
  onPlaySoundClip?: (clip: { id: string; name: string; dataUrl?: string }) => void;
  onAddSoundClip?: (clip: SavedSoundboardClip) => void;
  onDeleteSoundClip?: (clipId: string) => void;
  onSoundboardVolumeChange?: (volumePct: number) => void;
  onSoundboardMuteToggle?: (muted: boolean) => void;
}

export const VoiceSidebar: React.FC<VoiceSidebarProps> = ({
  state,
  transmissionMode,
  onToggleMute,
  onToggleDeafen,
  onOpenSharePicker,
  onStopScreenShare,
  onChangeStreamQuality,
  onToggleCamera,
  onOpenSettings,
  onPeerVolumeChange,
  onStartMusicBot,
  onStopMusicBot,
  onMusicBotVolumeChange,
  onMusicBotMuteToggle,
  onMusicQuickCommand,
  onInstallMusicBotDeps,
  musicBotDepsNotice,
  onStartWatchParty,
  onStopWatchParty,
  onWatchPartyVolumeChange,
  onWatchPartyMuteToggle,
  onWatchQuickCommand,
  onScrapeWatchUrl,
  onPlayScrapedWatchCandidate,
  onWatchWithOptions,
  onLeave,
  onPanicWipe,
  onReconnect,
  onCopyPermanentPassphrase,
  onCreateGuestPass,
  onRenameDisplayName,
  updateInfo,
  updatingApp = false,
  onInstallUpdate,
  customSoundClips = [],
  rememberSettings = false,
  onPlaySoundClip,
  onAddSoundClip,
  onDeleteSoundClip,
  onSoundboardVolumeChange,
  onSoundboardMuteToggle,
}) => {
  const [copied, setCopied] = useState(false);
  const [guestCopied, setGuestCopied] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);
  const [liveTotpCode, setLiveTotpCode] = useState('------');
  const [totpRemainingSec, setTotpRemainingSec] = useState(30);
  const [streamMenuOpen, setStreamMenuOpen] = useState(false);
  const [soundboardOpen, setSoundboardOpen] = useState(false);
  const [soundError, setSoundError] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(state.displayName);
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [watchQueueExpanded, setWatchQueueExpanded] = useState(false);
  const [watchUrlDraft, setWatchUrlDraft] = useState('');
  const [scraperOptsOpen, setScraperOptsOpen] = useState(false);
  const [scraperSelector, setScraperSelector] = useState('');
  const [scraperReferer, setScraperReferer] = useState('');
  const [scraperPreferBrowser, setScraperPreferBrowser] = useState(false);
  const [scraperForceBrowser, setScraperForceBrowser] = useState(false);
  const [scraperIsolatedProfile, setScraperIsolatedProfile] = useState(false);
  const [scrapePreview, setScrapePreview] = useState<WatchPartyScrapePreview | null>(null);
  const [scrapeError, setScrapeError] = useState<string | null>(null);
  const [panicArmed, setPanicArmed] = useState(false);
  const [musicNowMs, setMusicNowMs] = useState(() => Date.now());
  const streamMenuRef = useRef<HTMLDivElement | null>(null);
  const soundFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editingName) {
      setNameDraft(state.displayName);
    }
  }, [state.displayName, editingName]);

  useEffect(() => {
    if (!panicArmed) return;
    const t = window.setTimeout(() => setPanicArmed(false), 3500);
    return () => clearTimeout(t);
  }, [panicArmed]);

  useEffect(() => {
    const bot = state.musicBot;
    if (!bot.active || !bot.nowPlaying || bot.paused || !bot.startedAtMs) return;
    setMusicNowMs(Date.now());
    const id = window.setInterval(() => setMusicNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [state.musicBot.active, state.musicBot.nowPlaying, state.musicBot.paused, state.musicBot.startedAtMs]);

  useEffect(() => {
    if (!state.watchParty.active) {
      setScrapePreview(null);
      setScrapeError(null);
    }
  }, [state.watchParty.active]);

  useEffect(() => {
    const secret = state.permanentTotpSecret;
    if (state.roomMode !== 'permanent' || !state.permanentHasTotp || !secret) {
      setLiveTotpCode('------');
      return;
    }
    let cancelled = false;
    const tick = async () => {
      try {
        const code = await computeTotpCode(secret);
        if (!cancelled) {
          setLiveTotpCode(code);
          setTotpRemainingSec(getTotpSecondsRemaining());
        }
      } catch {
        // ignore
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [state.roomMode, state.permanentHasTotp, state.permanentTotpSecret]);

  useEffect(() => {
    if (!state.localScreenSharing) {
      setStreamMenuOpen(false);
    }
  }, [state.localScreenSharing]);

  useEffect(() => {
    if (!streamMenuOpen && !soundboardOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (streamMenuRef.current && !streamMenuRef.current.contains(ev.target as Node)) {
        setStreamMenuOpen(false);
        setSoundboardOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setStreamMenuOpen(false);
        setSoundboardOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [streamMenuOpen, soundboardOpen]);

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(state.inviteUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const slotsFull =
    !state.localScreenSharing && state.activeScreenSlots.length >= state.maxScreenSlots;

  const totalPeers = 1 + state.peers.length;
  const isReconnecting = state.signalingState === 'reconnecting';

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="room-banner">
          <div className="room-title">
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: isReconnecting ? '#f0b232' : 'var(--green)',
                boxShadow: `0 0 8px ${isReconnecting ? '#f0b232' : 'var(--green)'}`,
              }}
            />
            Voice Stage
            <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)' }}>
              v{__NULLMESH_VERSION__}
            </span>
          </div>
          <span className={`pill ${isReconnecting ? 'pill-amber' : 'pill-green'}`}>
            {isReconnecting ? 'Reconnecting' : `${totalPeers} / ${state.maxPeers} Peers`}
          </span>
        </div>

        {state.roomMode === 'permanent' ? (
          <>
            <div className="invite-box" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span
                  className="invite-text"
                  style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}
                  title={`Permanent room via ${state.nostrRelaysConnected}/${state.nostrRelaysTotal} ephemeral relays`}
                >
                  <KeyRound size={12} color="#5fe094" />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {state.permanentRoomName || 'Permanent Room'}
                  </span>
                  <span className="pill" style={{ fontSize: 10, padding: '1px 5px' }}>
                    Relays {state.nostrRelaysConnected}/{state.nostrRelaysTotal}
                  </span>
                </span>
                {state.isGuestSession && (
                  <span className="pill pill-cyan" style={{ fontSize: 10, padding: '1px 6px' }}>
                    1-Time Guest
                  </span>
                )}
              </div>

              {!state.isGuestSession && (onCreateGuestPass || onCopyPermanentPassphrase) && (
                <div style={{ display: 'flex', gap: 6 }}>
                  {onCreateGuestPass && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ flex: 1, padding: '4px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                      title="Create a 1-time guest link (valid 15 min · single session · does not share your room key)"
                      onClick={async () => {
                        const ok = await onCreateGuestPass();
                        if (ok) {
                          setGuestCopied(true);
                          setTimeout(() => setGuestCopied(false), 2000);
                        }
                      }}
                    >
                      {guestCopied ? <Check size={12} color="#5fe094" /> : <UserPlus size={12} />}
                      {guestCopied ? 'Guest Copied!' : 'Guest Pass (1-Time)'}
                    </button>
                  )}
                  {onCopyPermanentPassphrase && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ padding: '4px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                      onClick={async () => {
                        const ok = await onCopyPermanentPassphrase();
                        if (ok) {
                          setCopied(true);
                          setTimeout(() => setCopied(false), 1800);
                        }
                      }}
                    >
                      {copied ? <Check size={12} color="#5fe094" /> : <Copy size={12} />}
                      {copied ? 'Copied!' : 'Copy Key'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {state.permanentHasTotp && state.permanentTotpSecret && (
              <div
                style={{
                  marginTop: 7,
                  padding: '6px 9px',
                  borderRadius: 8,
                  background: 'rgba(14, 165, 233, 0.1)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Smartphone size={12} color="#38bdf8" />
                    <strong
                      style={{
                        fontFamily: 'monospace',
                        letterSpacing: 1.5,
                        fontSize: 13,
                        color: '#38bdf8',
                      }}
                    >
                      {liveTotpCode.length === 6
                        ? `${liveTotpCode.slice(0, 3)} ${liveTotpCode.slice(3)}`
                        : liveTotpCode}
                    </strong>
                    <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {totpRemainingSec}s
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '2px 7px', fontSize: 10.5 }}
                    onClick={async () => {
                      if (!state.permanentTotpSecret) return;
                      try {
                        const uri = buildOtpAuthUri(
                          state.permanentRoomName || 'Permanent Room',
                          state.permanentTotpSecret
                        );
                        if (window.nullmeshAPI?.isElectron) {
                          await window.nullmeshAPI.writeClipboardText(uri);
                        } else {
                          await navigator.clipboard.writeText(uri);
                        }
                        setCopiedUri(true);
                        setTimeout(() => setCopiedUri(false), 1600);
                      } catch {
                        // ignore
                      }
                    }}
                  >
                    {copiedUri ? <Check size={10} color="#5fe094" /> : <Copy size={10} />}
                    {copiedUri ? 'Copied' : 'Auth URI'}
                  </button>
                </div>
                <div className="music-progress-track" style={{ marginTop: 5, height: 3 }}>
                  <div
                    className="music-progress-fill"
                    style={{ width: `${Math.max(3, (totpRemainingSec / 30) * 100)}%` }}
                  />
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="invite-box">
            <span className="invite-text" title={state.inviteUri}>
              {state.publicSignalingUrl ? 'Public Link Ready' : state.inviteUri}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '4px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
              onClick={() => void copyInvite()}
            >
              {copied ? <Check size={12} color="#5fe094" /> : <Copy size={12} />}
              {copied ? 'Copied!' : 'Copy Invite'}
            </button>
          </div>
        )}

        {updateInfo?.updateAvailable && updateInfo.latestVersion && (
          <div
            style={{
              marginTop: 8,
              padding: '5px 8px',
              borderRadius: 7,
              background: 'rgba(240, 178, 50, 0.14)',
              border: '1px solid rgba(240, 178, 50, 0.4)',
              fontSize: 11,
              color: '#f6c967',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 6,
            }}
            title="Pull the latest version, relaunch, and rejoin your room"
          >
            <span>Update v{updateInfo.latestVersion} ready</span>
            {onInstallUpdate ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={updatingApp}
                style={{ padding: '2px 8px', fontSize: 10.5 }}
                onClick={onInstallUpdate}
              >
                {updatingApp ? 'Updating...' : 'Update'}
              </button>
            ) : (
              <span style={{ opacity: 0.85 }}>Relaunch to pull</span>
            )}
          </div>
        )}

        {isReconnecting && (
          <div
            style={{
              marginTop: 8,
              padding: '7px 9px',
              borderRadius: 8,
              background: 'rgba(240, 178, 50, 0.14)',
              border: '1px solid rgba(240, 178, 50, 0.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 11.5,
              color: '#f6c967',
            }}
          >
            <span>Reconnecting (#{Math.max(1, state.reconnectAttempt)})…</span>
            {onReconnect && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                onClick={onReconnect}
              >
                <RefreshCw size={11} />
                Retry Now
              </button>
            )}
          </div>
        )}
      </div>

      <div className="roster-section">
        <div className="section-heading">
          <span>Mesh Roster (RAM-Only)</span>
          <span>Epoch #{state.mediaEpoch}</span>
        </div>

        {/* Local User Card */}
        <div className={`peer-card ${state.localSpeaking && !state.localMuted ? 'speaking' : ''}`}>
          <div className="peer-row">
            <div className="peer-avatar">{state.displayName.slice(0, 2).toUpperCase()}</div>
            <div className="peer-meta">
              {editingName ? (
                <form
                  style={{ display: 'flex', gap: 4, alignItems: 'center' }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = nameDraft.trim();
                    if (clean && onRenameDisplayName) {
                      void onRenameDisplayName(clean);
                    }
                    setEditingName(false);
                  }}
                >
                  <input
                    className="text-input"
                    style={{ padding: '3px 6px', fontSize: 12, minWidth: 0 }}
                    value={nameDraft}
                    maxLength={32}
                    autoFocus
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setEditingName(false);
                        setNameDraft(state.displayName);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary"
                    style={{ padding: '3px 7px', fontSize: 11 }}
                  >
                    Save
                  </button>
                </form>
              ) : (
                <div
                  className="peer-name"
                  style={{ display: 'flex', alignItems: 'center', gap: 5 }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {state.displayName} (You)
                  </span>
                  {onRenameDisplayName && (
                    <button
                      type="button"
                      title="Rename yourself in this room"
                      onClick={() => {
                        setNameDraft(state.displayName);
                        setEditingName(true);
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                        padding: 2,
                        display: 'inline-flex',
                      }}
                    >
                      <Pencil size={11} />
                    </button>
                  )}
                </div>
              )}
              <div className="peer-sub">
                <span>{transmissionMode === 'ptt' ? 'PTT' : 'VAD'}</span>
                <span>·</span>
                <span>{state.localMicDb} dB</span>
                {state.localScreenSharing && (() => {
                  const viewers = state.streamViewers[state.localPeerId] ?? [];
                  return (
                    <span
                      className="pill pill-cyan"
                      title={
                        viewers.length > 0
                          ? `Viewing: ${viewers.map((v) => v.displayName).join(', ')}`
                          : 'Live on stage (no viewers yet)'
                      }
                    >
                      LIVE{viewers.length > 0 ? ` · ${viewers.length}` : ''}
                    </span>
                  );
                })()}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 5, color: 'var(--text-secondary)' }}>
              {state.localMuted && <MicOff size={14} color="#ff8e92" />}
              {state.localDeafened && <VolumeX size={14} color="#ff8e92" />}
            </div>
          </div>
        </div>

        {/* Watch Party Media Bot Card */}
        {state.watchParty.active && (() => {
          const wp = state.watchParty;
          const isHost = wp.hostPeerId === state.localPeerId;
          const np = wp.nowPlaying;
          return (
            <div
              className={`peer-card ${np && !wp.paused ? 'speaking' : ''}`}
              style={{
                borderColor: 'rgba(13, 226, 247, 0.42)',
                background: 'rgba(13, 226, 247, 0.07)',
              }}
            >
              <div className="peer-row">
                <div
                  className="peer-avatar"
                  style={{ background: 'rgba(13, 226, 247, 0.22)', color: '#22d3ee' }}
                >
                  <Tv size={15} />
                </div>
                <div className="peer-meta">
                  <div className="peer-name" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span>Watch Party</span>
                    <span className="pill pill-cyan">MEDIA BOT</span>
                    <span className={`pill ${wp.paused ? 'pill-amber' : np ? 'pill-green' : ''}`}>
                      {state.watchPartyBusy
                        ? 'PULLING'
                        : wp.paused
                          ? 'PAUSED'
                          : np?.isLive
                            ? 'LIVE'
                            : np
                              ? 'STREAMING'
                              : 'READY'}
                    </span>
                  </div>
                  <div className="peer-sub">
                    <span>Host: {isHost ? 'You' : (wp.hostDisplayName ?? 'Peer')}</span>
                    {wp.queue.length > 0 && <span>· +{wp.queue.length} queued</span>}
                  </div>
                </div>
              </div>

              <div
                style={{
                  fontSize: 11.5,
                  color: np ? 'var(--text-primary)' : 'var(--text-muted)',
                  marginTop: 6,
                  lineHeight: 1.35,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={
                  np
                    ? `${np.title} (${np.sourceSite})`
                    : 'Paste any video or stream URL below, or type !watch <url> in chat'
                }
              >
                {np
                  ? `${np.title} · ${np.sourceSite}`
                  : 'Paste any video/stream URL below'}
              </div>

              {onWatchQuickCommand && (
                <>
                  <form
                    style={{ display: 'flex', gap: 4, marginTop: 6 }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = watchUrlDraft.trim();
                      if (!clean) return;
                      const hasCustomOpts =
                        Boolean(scraperSelector.trim()) ||
                        Boolean(scraperReferer.trim()) ||
                        scraperPreferBrowser ||
                        scraperForceBrowser ||
                        scraperIsolatedProfile;
                      if (isHost && hasCustomOpts && onWatchWithOptions) {
                        void onWatchWithOptions(clean, {
                          iframeSelector: scraperSelector.trim() || undefined,
                          referer: scraperReferer.trim() || undefined,
                          preferBrowser: scraperPreferBrowser,
                          forceScrape: !scraperForceBrowser,
                          forceBrowser: scraperForceBrowser,
                          isolatedProfile: scraperIsolatedProfile,
                        });
                      } else {
                        onWatchQuickCommand(`!watch ${clean}`);
                      }
                      setWatchUrlDraft('');
                      setScrapePreview(null);
                      setScrapeError(null);
                    }}
                  >
                    <input
                      className="text-input"
                      style={{ flex: 1, minWidth: 0, padding: '4px 7px', fontSize: 11 }}
                      placeholder="Paste URL or <iframe>..."
                      value={watchUrlDraft}
                      onChange={(e) => setWatchUrlDraft(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn btn-primary"
                      style={{ padding: '4px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                      disabled={state.watchPartyBusy || !watchUrlDraft.trim()}
                      title="Extract & stream media from this link"
                    >
                      {state.watchPartyBusy ? '...' : 'Stream'}
                    </button>
                    {isHost && onScrapeWatchUrl && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: '4px 7px', fontSize: 11, whiteSpace: 'nowrap' }}
                        disabled={state.watchPartyBusy || !watchUrlDraft.trim()}
                        title="Scan page & nested iframes for playable streams"
                        onClick={() => {
                          const clean = watchUrlDraft.trim();
                          if (!clean) return;
                          setScrapeError(null);
                          setScrapePreview(null);
                          void onScrapeWatchUrl(clean, {
                            iframeSelector: scraperSelector.trim() || undefined,
                            referer: scraperReferer.trim() || undefined,
                            preferBrowser: scraperPreferBrowser,
                          })
                            .then((res) => {
                              setScrapePreview(res);
                              if (res.captchaDetected && res.candidates.length === 0) {
                                setScrapeError(
                                  'Page is gated by a CAPTCHA/anti-bot check (not bypassed).'
                                );
                              } else if (res.candidates.length === 0) {
                                setScrapeError(
                                  res.error || 'No playable media or iframe streams found.'
                                );
                              }
                            })
                            .catch((err) => {
                              setScrapeError(
                                err instanceof Error ? err.message : 'Iframe scan failed.'
                              );
                            });
                        }}
                      >
                        <Search size={11} />
                        Scan
                      </button>
                    )}
                    {isHost && (
                      <button
                        type="button"
                        className={`btn ${scraperOptsOpen ? 'btn-primary' : 'btn-secondary'}`}
                        style={{ padding: '4px 6px', fontSize: 11 }}
                        title="Custom iframe scraper options"
                        onClick={() => setScraperOptsOpen((v) => !v)}
                      >
                        <SlidersHorizontal size={11} />
                      </button>
                    )}
                  </form>

                  {isHost && scraperOptsOpen && (
                    <div
                      style={{
                        marginTop: 6,
                        padding: '6px 7px',
                        borderRadius: 6,
                        background: 'rgba(10, 14, 22, 0.55)',
                        border: '1px solid rgba(255,255,255,0.08)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                      }}
                    >
                      <input
                        className="text-input"
                        style={{ padding: '3px 6px', fontSize: 10.5 }}
                        placeholder="Iframe selector/filter (e.g. #player, .embed)"
                        value={scraperSelector}
                        onChange={(e) => setScraperSelector(e.target.value)}
                      />
                      <input
                        className="text-input"
                        style={{ padding: '3px 6px', fontSize: 10.5 }}
                        placeholder="Custom Referer URL (optional)"
                        value={scraperReferer}
                        onChange={(e) => setScraperReferer(e.target.value)}
                      />
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 10.5,
                          color: 'var(--text-secondary)',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={scraperPreferBrowser}
                          onChange={(e) => setScraperPreferBrowser(e.target.checked)}
                        />
                        <span>Deep JS sniff (hidden Chromium tab)</span>
                      </label>
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 10.5,
                          color: 'var(--text-secondary)',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={scraperForceBrowser}
                          onChange={(e) => setScraperForceBrowser(e.target.checked)}
                        />
                        <span>Watch Browser mode (DRM / login sites)</span>
                      </label>
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 10.5,
                          color: 'var(--text-secondary)',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={scraperIsolatedProfile}
                          onChange={(e) => setScraperIsolatedProfile(e.target.checked)}
                        />
                        <span>Isolated profile (--disable-gpu, logged out)</span>
                      </label>
                    </div>
                  )}

                  {isHost && scrapeError && (
                    <div
                      style={{
                        marginTop: 6,
                        padding: '5px 7px',
                        borderRadius: 6,
                        fontSize: 10.5,
                        color: '#ffb4b8',
                        background: 'rgba(220, 38, 38, 0.14)',
                        border: '1px solid rgba(220, 38, 38, 0.35)',
                      }}
                    >
                      {scrapeError}
                    </div>
                  )}

                  {isHost && scrapePreview && scrapePreview.candidates.length > 0 && (
                    <div
                      className="music-queue-list"
                      style={{ marginTop: 6, maxHeight: 150, overflowY: 'auto' }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 4,
                        }}
                      >
                        <span style={{ fontSize: 10, color: '#22d3ee', fontWeight: 700 }}>
                          DETECTED STREAMS ({scrapePreview.candidates.length})
                          {scrapePreview.usedBrowser ? ' · JS' : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setScrapePreview(null);
                            setScrapeError(null);
                          }}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: 'var(--text-muted)',
                            cursor: 'pointer',
                            fontSize: 10.5,
                            padding: 0,
                          }}
                        >
                          Dismiss
                        </button>
                      </div>
                      {scrapePreview.candidates.map((cand) => (
                        <button
                          key={cand.id}
                          type="button"
                          className="music-queue-item"
                          style={{
                            width: '100%',
                            textAlign: 'left',
                            background: 'rgba(255,255,255,0.03)',
                            border: '1px solid rgba(255,255,255,0.06)',
                            borderRadius: 5,
                            padding: '4px 6px',
                            marginBottom: 3,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            color: 'var(--text-primary)',
                          }}
                          title={
                            cand.iframeChain.length > 0
                              ? `${cand.url}\nChain: ${cand.iframeChain.join(' -> ')}`
                              : cand.url
                          }
                          onClick={() => {
                            if (!onPlayScrapedWatchCandidate) return;
                            void onPlayScrapedWatchCandidate(cand.id);
                            setScrapePreview(null);
                            setScrapeError(null);
                            setWatchUrlDraft('');
                          }}
                        >
                          <span
                            className={`pill ${cand.kind === 'iframe-embed' ? 'pill-amber' : 'pill-cyan'}`}
                            style={{ fontSize: 9, padding: '1px 4px', flexShrink: 0 }}
                          >
                            {cand.kind.toUpperCase()}
                          </span>
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              flex: 1,
                              fontSize: 10.5,
                            }}
                          >
                            {cand.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '3px 7px', fontSize: 11 }}
                  disabled={!np}
                  onClick={() => onWatchQuickCommand?.(wp.paused ? '!wresume' : '!wpause')}
                  title={wp.paused ? 'Resume stream' : 'Pause stream'}
                >
                  {wp.paused ? <Play size={11} /> : <Pause size={11} />}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '3px 7px', fontSize: 11 }}
                  disabled={!np && wp.queue.length === 0}
                  onClick={() => onWatchQuickCommand?.('!wskip')}
                  title="Skip current media"
                >
                  <SkipForward size={11} />
                </button>
                <button
                  type="button"
                  className={`btn ${watchQueueExpanded ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ padding: '3px 7px', fontSize: 11, flex: 1 }}
                  onClick={() => setWatchQueueExpanded((v) => !v)}
                  title="Show or clear Watch Party queue"
                >
                  <ListMusic size={11} />
                  Queue ({wp.queue.length})
                </button>
                {isHost && onStopWatchParty && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '3px 7px', fontSize: 11 }}
                    onClick={onStopWatchParty}
                    title="Stop Watch Party Bot"
                  >
                    <Square size={10} />
                  </button>
                )}
              </div>

              {watchQueueExpanded && (
                <div className="music-queue-list">
                  {wp.queue.length === 0 ? (
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '2px 0' }}>
                      Queue empty — paste a URL or type !watch &lt;url&gt;
                    </div>
                  ) : (
                    <>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 4,
                        }}
                      >
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 700 }}>
                          UP NEXT
                        </span>
                        <button
                          type="button"
                          onClick={() => onWatchQuickCommand?.('!wclear')}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#ff8e92',
                            cursor: 'pointer',
                            fontSize: 10.5,
                            padding: 0,
                          }}
                        >
                          Clear all
                        </button>
                      </div>
                      {wp.queue.map((item, idx) => (
                        <div key={`${item.id}-${idx}`} className="music-queue-item">
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              flex: 1,
                            }}
                            title={`${item.title} (${item.sourceSite})`}
                          >
                            {idx + 1}. {item.title}
                          </span>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}

              {onWatchPartyVolumeChange && onWatchPartyMuteToggle && (
                <div className="volume-row" title="Watch Party Audio Volume">
                  <button
                    type="button"
                    onClick={() => onWatchPartyMuteToggle(!state.watchPartyMuted)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: state.watchPartyMuted ? '#ff8e92' : 'inherit',
                      padding: 0,
                      cursor: 'pointer',
                      display: 'inline-flex',
                    }}
                    title={state.watchPartyMuted ? 'Unmute Watch Party' : 'Mute Watch Party'}
                  >
                    {state.watchPartyMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={200}
                    value={state.watchPartyMuted ? 0 : state.watchPartyVolumePct}
                    onChange={(e) => onWatchPartyVolumeChange(Number(e.target.value))}
                  />
                  <span style={{ width: 34, textAlign: 'right' }}>
                    {state.watchPartyMuted ? '0%' : `${state.watchPartyVolumePct}%`}
                  </span>
                </div>
              )}
            </div>
          );
        })()}

        {/* Music Bot Roster Card */}
        {state.musicBot.active && (() => {
          const bot = state.musicBot;
          const isHost = bot.hostPeerId === state.localPeerId;
          const np = bot.nowPlaying;
          return (
            <div
              className={`peer-card ${np && !bot.paused ? 'speaking' : ''}`}
              style={{
                borderColor: 'rgba(56, 189, 248, 0.4)',
                background: 'rgba(14, 165, 233, 0.08)',
              }}
            >
              <div className="peer-row">
                <div
                  className="peer-avatar"
                  style={{ background: 'rgba(14, 165, 233, 0.25)', color: '#38bdf8' }}
                >
                  <Music size={15} />
                </div>
                <div className="peer-meta">
                  <div className="peer-name" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span>Music Bot</span>
                    <span className="pill pill-cyan">BOT</span>
                    <span className={`pill ${bot.paused ? 'pill-amber' : np ? 'pill-green' : ''}`}>
                      {state.musicBotBusy
                        ? 'SEARCHING'
                        : bot.paused
                          ? 'PAUSED'
                          : np
                            ? 'PLAYING'
                            : 'IDLE'}
                    </span>
                  </div>
                  <div className="peer-sub">
                    <span>Host: {isHost ? 'You' : (bot.hostDisplayName ?? 'Peer')}</span>
                    {bot.queue.length > 0 && <span>· +{bot.queue.length} queued</span>}
                  </div>
                </div>
              </div>

              <div
                style={{
                  fontSize: 11.5,
                  color: np ? 'var(--text-primary)' : 'var(--text-muted)',
                  marginTop: 6,
                  lineHeight: 1.35,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={np ? `${np.title} — ${np.artist}` : 'Type !play <song> in chat'}
              >
                {np
                  ? `${np.title} (${formatDurationSec(np.durationSec)})`
                  : 'Idle — type !play <song> in chat'}
              </div>

              {np && np.durationSec !== null && np.durationSec > 0 && (() => {
                const rawElapsed =
                  (bot.pausedElapsedSec ?? 0) +
                  (!bot.paused && bot.startedAtMs
                    ? Math.max(0, (musicNowMs - bot.startedAtMs) / 1000)
                    : 0);
                const elapsedSec = Math.min(np.durationSec, Math.floor(rawElapsed));
                const pct = Math.max(0, Math.min(100, (elapsedSec / np.durationSec) * 100));
                return (
                  <div style={{ marginTop: 5 }}>
                    <div className="music-progress-track">
                      <div className="music-progress-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 10,
                        color: 'var(--text-muted)',
                        marginTop: 2,
                      }}
                    >
                      <span>{formatDurationSec(elapsedSec)}</span>
                      <span>{formatDurationSec(np.durationSec)}</span>
                    </div>
                  </div>
                );
              })()}

              <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '3px 7px', fontSize: 11 }}
                  disabled={!np}
                  onClick={() => onMusicQuickCommand(bot.paused ? '!resume' : '!pause')}
                  title={bot.paused ? 'Resume playback' : 'Pause playback'}
                >
                  {bot.paused ? <Play size={11} /> : <Pause size={11} />}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '3px 7px', fontSize: 11 }}
                  disabled={!np && bot.queue.length === 0}
                  onClick={() => onMusicQuickCommand('!skip')}
                  title="Skip current track"
                >
                  <SkipForward size={11} />
                </button>
                <button
                  type="button"
                  className={`btn ${queueExpanded ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ padding: '3px 7px', fontSize: 11, flex: 1 }}
                  onClick={() => setQueueExpanded((v) => !v)}
                  title="Show or edit Music Bot queue"
                >
                  <ListMusic size={11} />
                  Queue ({bot.queue.length})
                </button>
                {isHost && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '3px 7px', fontSize: 11 }}
                    onClick={onStopMusicBot}
                    title="Dismiss Music Bot"
                  >
                    <Square size={10} />
                  </button>
                )}
              </div>

              {queueExpanded && (
                <div className="music-queue-list">
                  {bot.queue.length === 0 ? (
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '2px 0' }}>
                      Queue empty — type !play &lt;song&gt; in chat
                    </div>
                  ) : (
                    <>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 4,
                        }}
                      >
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 700 }}>
                          UP NEXT
                        </span>
                        <button
                          type="button"
                          onClick={() => onMusicQuickCommand('!clear')}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#ff8e92',
                            cursor: 'pointer',
                            fontSize: 10.5,
                            padding: 0,
                          }}
                        >
                          Clear all
                        </button>
                      </div>
                      {bot.queue.map((track, idx) => (
                        <div key={`${track.id}-${idx}`} className="music-queue-item">
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              flex: 1,
                            }}
                            title={`${track.title} (requested by ${track.requestedBy})`}
                          >
                            {idx + 1}. {track.title}
                          </span>
                          <button
                            type="button"
                            title="Remove from queue"
                            onClick={() => onMusicQuickCommand(`!remove ${idx + 1}`)}
                            style={{
                              background: 'none',
                              border: 'none',
                              color: 'var(--text-muted)',
                              cursor: 'pointer',
                              padding: 2,
                              display: 'inline-flex',
                            }}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}

              <div className="volume-row" title="Music Bot Volume (independent from mics)">
                <button
                  type="button"
                  onClick={() => onMusicBotMuteToggle(!state.musicBotMuted)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: state.musicBotMuted ? '#ff8e92' : 'inherit',
                    padding: 0,
                    cursor: 'pointer',
                    display: 'inline-flex',
                  }}
                  title={state.musicBotMuted ? 'Unmute Music Bot' : 'Mute Music Bot'}
                >
                  {state.musicBotMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={200}
                  value={state.musicBotMuted ? 0 : state.musicBotVolumePct}
                  onChange={(e) => onMusicBotVolumeChange(Number(e.target.value))}
                />
                <span style={{ width: 34, textAlign: 'right' }}>
                  {state.musicBotMuted ? '0%' : `${state.musicBotVolumePct}%`}
                </span>
              </div>
            </div>
          );
        })()}

        {/* Remote Peers */}
        {state.peers.map((peer) => {
          const routeLabel =
            peer.iceRoute === 'host'
              ? 'LAN P2P'
              : peer.iceRoute === 'srflx' || peer.iceRoute === 'prflx'
                ? 'Direct P2P'
                : peer.iceRoute === 'relay'
                  ? 'TURN Relay'
                  : peer.connectionState;

          return (
            <div
              key={peer.peerId}
              className={`peer-card ${peer.speaking ? 'speaking' : ''}`}
            >
              <div className="peer-row">
                <div className="peer-avatar">{peer.displayName.slice(0, 2).toUpperCase()}</div>
                <div className="peer-meta">
                  <div className="peer-name">{peer.displayName}</div>
                  <div className="peer-sub">
                    <span>{routeLabel}</span>
                    {peer.screenSharing && (() => {
                      const viewers = state.streamViewers[peer.peerId] ?? [];
                      return (
                        <span
                          className="pill pill-cyan"
                          title={
                            viewers.length > 0
                              ? `Viewing: ${viewers.map((v) => v.displayName).join(', ')}`
                              : 'Streaming on stage'
                          }
                        >
                          STAGE{viewers.length > 0 ? ` · ${viewers.length}` : ''}
                        </span>
                      );
                    })()}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 5 }}>
                  {peer.muted && <MicOff size={14} color="#ff8e92" />}
                  {peer.deafened && <VolumeX size={14} color="#ff8e92" />}
                </div>
              </div>
              <div className="volume-row" title="Person Voice Volume (Mic only)">
                <Volume2 size={12} />
                <input
                  type="range"
                  min={0}
                  max={200}
                  value={peer.localVolumePct}
                  onChange={(e) => onPeerVolumeChange(peer.peerId, Number(e.target.value))}
                />
                <span style={{ width: 34, textAlign: 'right' }}>{peer.localVolumePct}%</span>
              </div>
            </div>
          );
        })}

        {state.peers.length === 0 && (
          <div
            style={{
              fontSize: 12,
              color: 'var(--text-muted)',
              padding: 12,
              textAlign: 'center',
              border: '1px dashed var(--border-subtle)',
              borderRadius: 10,
            }}
          >
            Share the invite link above to bring up to {state.maxPeers - 1} more peers into the
            encrypted mesh.
          </div>
        )}
      </div>

      <div className="sidebar-controls" ref={streamMenuRef} style={{ position: 'relative' }}>
        {state.localScreenSharing && streamMenuOpen && (
          <div className="stream-popover" role="dialog" aria-label="Streaming controls">
            <div className="stream-popover-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 12 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: 'var(--green)',
                    boxShadow: '0 0 6px var(--green)',
                  }}
                />
                Streaming Live
              </span>
              <span className="pill pill-green" style={{ fontSize: 10 }}>
                {VIDEO_PRESETS[state.screenPresetId]?.label.split(' (')[0] ?? state.screenPresetId}
              </span>
            </div>

            <div className="stream-popover-section">
              <div className="field-label" style={{ marginBottom: 5 }}>
                Stream Quality
              </div>
              <div className="stream-quality-row">
                {(
                  [
                    { id: '1440p60-high', label: 'High', sub: '1440p60' },
                    { id: '1080p30', label: 'Medium', sub: '1080p30' },
                    { id: '720p30', label: 'Low', sub: '720p30' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`stream-quality-btn ${state.screenPresetId === opt.id ? 'active' : ''}`}
                    onClick={() => onChangeStreamQuality(opt.id)}
                  >
                    <strong>{opt.label}</strong>
                    <span>{opt.sub}</span>
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ width: '100%', padding: '7px 10px', fontSize: 12, justifyContent: 'flex-start' }}
                onClick={() => {
                  setStreamMenuOpen(false);
                  onOpenSharePicker();
                }}
              >
                <AppWindow size={14} />
                Change Screen / App
              </button>
              <button
                type="button"
                className="btn btn-danger"
                style={{ width: '100%', padding: '7px 10px', fontSize: 12, justifyContent: 'flex-start' }}
                onClick={() => {
                  setStreamMenuOpen(false);
                  onStopScreenShare();
                }}
              >
                <MonitorOff size={14} />
                Stop Streaming
              </button>
            </div>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 11,
            color: 'var(--text-secondary)',
          }}
        >
          <span>
            Screen Slots: {state.activeScreenSlots.length} / {state.maxScreenSlots}
          </span>
          <span>{state.preferredCodec.toUpperCase()}</span>
        </div>

        <div className="control-grid">
          <button
            type="button"
            className={`icon-btn ${state.localMuted ? 'danger-active' : ''}`}
            onClick={onToggleMute}
            title="Mute / Unmute"
          >
            {state.localMuted ? <MicOff size={16} /> : <Mic size={16} />}
            {state.localMuted ? 'Muted' : 'Mic'}
          </button>

          <button
            type="button"
            className={`icon-btn ${state.localDeafened ? 'danger-active' : ''}`}
            onClick={onToggleDeafen}
            title="Deafen / Undeafen"
          >
            {state.localDeafened ? <VolumeX size={16} /> : <Headphones size={16} />}
            {state.localDeafened ? 'Deaf' : 'Audio'}
          </button>

          <button
            type="button"
            className={`icon-btn ${state.localCameraActive ? 'green-active' : ''}`}
            onClick={onToggleCamera}
            title="Toggle Camera"
          >
            {state.localCameraActive ? <Video size={16} /> : <VideoOff size={16} />}
            Cam
          </button>

          <button
            type="button"
            className={`icon-btn ${state.localScreenSharing ? 'green-active' : ''}`}
            disabled={slotsFull}
            onClick={() => {
              if (state.localScreenSharing) {
                setSoundboardOpen(false);
                setStreamMenuOpen((v) => !v);
              } else {
                onOpenSharePicker();
              }
            }}
            title={
              slotsFull
                ? `Screen share slots full (${state.activeScreenSlots.length}/${state.maxScreenSlots})`
                : state.localScreenSharing
                  ? 'Streaming — click to change quality, switch screen/app, or stop'
                  : 'Share Screen / Application'
            }
          >
            <MonitorUp size={16} />
            <span style={{ fontSize: state.localScreenSharing ? 10.5 : undefined, whiteSpace: 'nowrap' }}>
              {state.localScreenSharing ? 'Streaming' : 'Share'}
            </span>
          </button>
        </div>

        {musicBotDepsNotice && (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              fontSize: 11.5,
              lineHeight: 1.35,
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: 4 }}>
              Music Bot host needs: {musicBotDepsNotice.missing.join(' & ')}
            </div>
            {musicBotDepsNotice.error && (
              <div style={{ color: '#ff8e92', marginBottom: 4 }}>{musicBotDepsNotice.error}</div>
            )}
            {musicBotDepsNotice.canAutoInstall && onInstallMusicBotDeps ? (
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%', padding: '5px 8px', fontSize: 11 }}
                disabled={musicBotDepsNotice.installing}
                onClick={onInstallMusicBotDeps}
              >
                <Download size={12} />
                {musicBotDepsNotice.installing
                  ? 'Installing via winget...'
                  : '1-Click Install yt-dlp & FFmpeg'}
              </button>
            ) : (
              <div style={{ color: 'var(--text-muted)' }}>
                Install on host: <code>sudo pacman -S yt-dlp ffmpeg</code>
              </div>
            )}
          </div>
        )}

        {soundboardOpen && (
          <div className="stream-popover" role="dialog" aria-label="Squad Soundboard">
            <div className="stream-popover-header">
              <strong style={{ fontSize: 12 }}>Squad Soundboard</strong>
              <span className="pill" style={{ fontSize: 10 }}>
                {rememberSettings ? 'Saved Locally' : 'RAM-Only'}
              </span>
            </div>

            {state.lastSoundboardNotice && (
              <div style={{ fontSize: 10.5, color: 'var(--cyan)' }}>
                Played {state.lastSoundboardNotice.clipName} · by{' '}
                {state.lastSoundboardNotice.senderName}
              </div>
            )}
            {soundError && <div style={{ fontSize: 10.5, color: '#ff8e92' }}>{soundError}</div>}

            <div className="soundboard-grid">
              {[
                ...BUILTIN_SOUNDBOARD_CLIPS,
                ...customSoundClips.map(
                  (c): SoundboardClip => ({
                    id: c.id,
                    name: c.name,
                    builtin: false,
                    dataUrl: c.dataUrl,
                  })
                ),
              ].map((clip) => (
                <div key={clip.id} style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className="soundboard-btn"
                    style={{ width: '100%', paddingRight: clip.builtin ? 8 : 22 }}
                    onClick={() => onPlaySoundClip?.(clip)}
                    title={`Play ${clip.name} to everyone in room`}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {clip.name}
                    </span>
                  </button>
                  {!clip.builtin && onDeleteSoundClip && (
                    <button
                      type="button"
                      title="Delete custom sound"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSoundClip(clip.id);
                      }}
                      style={{
                        position: 'absolute',
                        top: 3,
                        right: 3,
                        background: 'none',
                        border: 'none',
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                        padding: 2,
                        display: 'inline-flex',
                      }}
                    >
                      <X size={10} />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {onSoundboardVolumeChange && onSoundboardMuteToggle && (
              <div className="volume-row" title="Soundboard Playback Volume">
                <button
                  type="button"
                  onClick={() => onSoundboardMuteToggle(!state.soundboardMuted)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color:
                      state.soundboardMuted || state.soundboardVolumePct === 0
                        ? '#ff8e92'
                        : 'var(--text-secondary)',
                    cursor: 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                  }}
                  title={state.soundboardMuted ? 'Unmute Soundboard' : 'Mute Soundboard'}
                >
                  {state.soundboardMuted || state.soundboardVolumePct === 0 ? (
                    <VolumeX size={12} />
                  ) : (
                    <Volume2 size={12} />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={200}
                  value={state.soundboardMuted ? 0 : state.soundboardVolumePct}
                  onChange={(e) => onSoundboardVolumeChange(Number(e.target.value))}
                />
                <span style={{ width: 34, textAlign: 'right' }}>
                  {state.soundboardMuted ? 0 : state.soundboardVolumePct}%
                </span>
              </div>
            )}

            <input
              ref={soundFileInputRef}
              type="file"
              accept="audio/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file || !onAddSoundClip) return;
                setSoundError(null);
                if (file.size > 750_000) {
                  setSoundError('Keep custom clips under 750 KB (~5-10s MP3/OGG).');
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                  const dataUrl = typeof reader.result === 'string' ? reader.result : '';
                  if (!dataUrl.startsWith('data:audio/')) {
                    setSoundError('Unsupported audio file.');
                    return;
                  }
                  const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 28) || 'Custom Clip';
                  onAddSoundClip({
                    id: `custom-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
                    name: baseName,
                    dataUrl,
                  });
                };
                reader.readAsDataURL(file);
              }}
            />
            {onAddSoundClip && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ width: '100%', padding: '6px 8px', fontSize: 11.5 }}
                onClick={() => soundFileInputRef.current?.click()}
              >
                <Plus size={12} />
                Add Clip (.mp3 / .wav / .ogg)
              </button>
            )}
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            className={`btn ${state.musicBot.active && state.musicBot.hostPeerId === state.localPeerId ? 'btn-primary' : 'btn-secondary'}`}
            style={{ flex: 1, padding: '7px 6px', fontSize: 11, whiteSpace: 'nowrap' }}
            disabled={state.musicBot.active && state.musicBot.hostPeerId !== state.localPeerId}
            onClick={() => {
              if (state.musicBot.active && state.musicBot.hostPeerId === state.localPeerId) {
                onStopMusicBot();
              } else {
                onStartMusicBot();
              }
            }}
            title="Host an encrypted RAM-only YouTube Music Bot in this room"
          >
            <Music size={13} />
            {state.musicBot.active
              ? state.musicBot.hostPeerId === state.localPeerId
                ? 'Dismiss Bot'
                : 'Bot Active'
              : 'Music Bot'}
          </button>

          {onStartWatchParty && onStopWatchParty && (
            <button
              type="button"
              className={`btn ${state.watchParty.active && state.watchParty.hostPeerId === state.localPeerId ? 'btn-primary' : 'btn-secondary'}`}
              style={{ flex: 1, padding: '7px 6px', fontSize: 11, whiteSpace: 'nowrap' }}
              disabled={state.watchParty.active && state.watchParty.hostPeerId !== state.localPeerId}
              onClick={() => {
                if (state.watchParty.active && state.watchParty.hostPeerId === state.localPeerId) {
                  onStopWatchParty();
                } else {
                  onStartWatchParty();
                }
              }}
              title="Stream video + audio from any media link into a dedicated Watch Party stage tile"
            >
              <Tv size={13} />
              {state.watchParty.active
                ? state.watchParty.hostPeerId === state.localPeerId
                  ? 'Stop Watch'
                  : 'Watching'
                : 'Watch Bot'}
            </button>
          )}

          <button
            type="button"
            className={`btn ${soundboardOpen ? 'btn-primary' : 'btn-secondary'}`}
            style={{ flex: 1, padding: '7px 6px', fontSize: 11, whiteSpace: 'nowrap' }}
            onClick={() => {
              setStreamMenuOpen(false);
              setSoundboardOpen((v) => !v);
            }}
            title="Play sound clips to everyone in the room"
          >
            <Volume2 size={13} />
            Soundboard
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1, padding: '7px 10px', fontSize: 12 }}
            onClick={onOpenSettings}
          >
            <Settings size={14} />
            Audio &amp; Video
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '7px 10px', fontSize: 12 }}
            onClick={onLeave}
            title="Disconnect & Wipe Room State"
          >
            <LogOut size={14} />
          </button>
        </div>

        <button
          type="button"
          className={`btn btn-panic ${panicArmed ? 'armed' : ''}`}
          style={{ width: '100%', padding: '8px 12px', fontSize: 12 }}
          onClick={() => {
            if (!panicArmed) {
              setPanicArmed(true);
              return;
            }
            setPanicArmed(false);
            onPanicWipe();
          }}
          title="Shortcut: Ctrl+Shift+Backspace (instant) — Click twice to wipe all keys, RAM chat & sockets"
        >
          <ShieldAlert size={15} />
          {panicArmed ? 'Click again to WIPE & DROP' : 'PANIC WIPE & DROP'}
        </button>
      </div>
    </aside>
  );
};
