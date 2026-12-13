import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Lock,
  MessageSquare,
  Monitor,
  Maximize,
  Maximize2,
  Minimize,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  RefreshCw,
} from 'lucide-react';
import type { VideoCodecPreference, VideoPresetId } from '@nullmesh/core';
import type { MeshUiState } from '../webrtc/peerMesh.js';

interface VideoTileProps {
  stream: MediaStream;
  muted?: boolean;
  className?: string;
  onDoubleClick?: () => void;
}

const VideoSurface: React.FC<VideoTileProps> = ({
  stream,
  muted = false,
  className,
  onDoubleClick,
}) => {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const attachAndPlay = () => {
      el.srcObject = stream;
      void el.play().catch(() => {
        // Ignore autoplay pause
      });
    };

    attachAndPlay();

    const bindTrackEvents = (track: MediaStreamTrack) => {
      track.addEventListener('unmute', attachAndPlay);
    };
    const tracks = stream.getVideoTracks();
    for (const t of tracks) {
      bindTrackEvents(t);
    }
    const onAddTrack = (ev: MediaStreamTrackEvent) => {
      bindTrackEvents(ev.track);
      attachAndPlay();
    };
    stream.addEventListener('addtrack', onAddTrack);

    return () => {
      stream.removeEventListener('addtrack', onAddTrack);
      for (const t of stream.getVideoTracks()) {
        t.removeEventListener('unmute', attachAndPlay);
      }
      el.srcObject = null;
    };
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      className={className}
      onDoubleClick={onDoubleClick}
    />
  );
};

interface StageStreamEntry {
  id: string;
  peerId: string;
  isLocal: boolean;
  title: string;
  stream: MediaStream;
}

interface StreamTileProps {
  entry: StageStreamEntry;
  peerSnap?: MeshUiState['bandwidthSummary']['peers'][number];
  selectedPreset: VideoPresetId | 'auto';
  isSpotlight: boolean;
  viewers: Array<{ peerId: string; displayName: string }>;
  hasStreamAudio: boolean;
  streamVolume: number;
  streamMuted: boolean;
  onToggleSpotlight: (id: string) => void;
  onRequestViewerQuality: (peerId: string, preset: VideoPresetId | 'auto') => void;
  onStreamVolumeChange: (peerId: string, volumePct: number) => void;
  onStreamMuteToggle: (peerId: string, muted: boolean) => void;
  onHideStream?: (peerId: string) => void;
}

const StreamTile: React.FC<StreamTileProps> = ({
  entry,
  peerSnap,
  selectedPreset,
  isSpotlight,
  viewers,
  hasStreamAudio,
  streamVolume,
  streamMuted,
  onToggleSpotlight,
  onRequestViewerQuality,
  onStreamVolumeChange,
  onStreamMuteToggle,
  onHideStream,
}) => {
  const tileRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsHidden, setControlsHidden] = useState(false);

  const scheduleHideControls = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (document.fullscreenElement === tileRef.current) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsHidden(true);
      }, 2500);
    }
  };

  useEffect(() => {
    const onFullscreenChange = () => {
      const active = document.fullscreenElement === tileRef.current;
      setIsFullscreen(active);
      setControlsHidden(false);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      if (active) {
        hideTimerRef.current = window.setTimeout(() => {
          setControlsHidden(true);
        }, 2500);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  const revealControls = () => {
    setControlsHidden(false);
    scheduleHideControls();
  };

  const toggleFullscreen = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const el = tileRef.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void })
      | null;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen().catch(() => {});
    } else if (typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => {});
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      void el.webkitRequestFullscreen();
    }
  };

  const localSettings = entry.isLocal
    ? entry.stream.getVideoTracks()[0]?.getSettings()
    : undefined;
  const displayWidth = peerSnap?.actualWidth ?? localSettings?.width;
  const displayHeight = peerSnap?.actualHeight ?? localSettings?.height;
  const displayFps = peerSnap?.actualFps ?? localSettings?.frameRate;
  const hasAudio = entry.isLocal ? entry.stream.getAudioTracks().length > 0 : hasStreamAudio;
  const viewerNames = viewers.map((v) => v.displayName).join(', ');
  const viewerLabel =
    viewers.length === 0
      ? '0 watching'
      : viewers.length <= 3
        ? `${viewers.length} watching · ${viewerNames}`
        : `${viewers.length} watching`;

  return (
    <div
      ref={tileRef}
      className={`stream-tile${isFullscreen && controlsHidden ? ' controls-hidden' : ''}`}
      onMouseMove={isFullscreen ? revealControls : undefined}
      onMouseLeave={() => {
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }
      }}
    >
      <VideoSurface
        stream={entry.stream}
        muted
        className="stream-video"
        onDoubleClick={toggleFullscreen}
      />
      <div
        className="stream-overlay-bar"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <strong>{entry.title}</strong>
          {displayWidth && displayHeight && (
            <span className="pill">
              {displayWidth}x{displayHeight}
              {displayFps ? `@${Math.round(displayFps)}fps` : ''}
            </span>
          )}
          {hasAudio && <span className="pill pill-green">System Audio</span>}
          {peerSnap?.codecName && (
            <span className="pill pill-cyan">
              {peerSnap.codecName}
              {peerSnap.isHardwareEncoder ? ' HW' : ''}
            </span>
          )}
          <span
            className="pill"
            title={
              viewers.length > 0 ? `Viewing: ${viewerNames}` : 'No remote peers watching yet'
            }
          >
            <Eye size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
            {viewerLabel}
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          {!entry.isLocal && (
            <>
              <div
                className="stream-audio-control"
                title="Stream Audio Volume (separate from person voice mic)"
              >
                <button
                  type="button"
                  style={{
                    background: 'none',
                    border: 'none',
                    color: streamMuted || streamVolume === 0 ? '#ff8e92' : 'var(--text-primary)',
                    cursor: 'pointer',
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                  }}
                  title={streamMuted ? 'Unmute Stream Audio' : 'Mute Stream Audio'}
                  onClick={() => onStreamMuteToggle(entry.peerId, !streamMuted)}
                >
                  {streamMuted || streamVolume === 0 ? (
                    <VolumeX size={13} />
                  ) : (
                    <Volume2 size={13} />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={200}
                  value={streamMuted ? 0 : streamVolume}
                  onChange={(e) => onStreamVolumeChange(entry.peerId, Number(e.target.value))}
                />
                <span style={{ minWidth: 32, textAlign: 'right' }}>
                  {streamMuted ? 0 : streamVolume}%
                </span>
              </div>

              <select
                className="select-input"
                style={{ padding: '4px 8px', fontSize: 11, width: 'auto' }}
                value={selectedPreset}
                title="Step down only your receive quality without affecting other peers"
                onChange={(e) =>
                  onRequestViewerQuality(
                    entry.peerId,
                    e.target.value as VideoPresetId | 'auto'
                  )
                }
              >
                <option value="auto">Quality: Source / Auto</option>
                <option value="1440p60-high">High · 1440p60 (16M)</option>
                <option value="1080p60-balanced">1080p60 (6M)</option>
                <option value="1080p30">Medium · 1080p30 (4.5M)</option>
                <option value="720p60">720p60 (3.5M)</option>
                <option value="720p30">Low · 720p30 (1.8M)</option>
                <option value="480p30">480p30 (900k)</option>
              </select>
            </>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '4px 8px', fontSize: 11 }}
            onClick={() => onToggleSpotlight(entry.id)}
          >
            <Maximize2 size={12} />
            {isSpotlight ? 'Grid' : 'Focus'}
          </button>
          {!entry.isLocal && onHideStream && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '4px 8px', fontSize: 11 }}
              title="Stop watching this stream (stay in voice)"
              onClick={() => onHideStream(entry.peerId)}
            >
              <EyeOff size={12} />
              Hide
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '4px 8px', fontSize: 11 }}
            title="Toggle fullscreen (or double-click video)"
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Minimize size={12} /> : <Maximize size={12} />}
            {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          </button>
        </div>
      </div>
    </div>
  );
};

interface StageViewProps {
  state: MeshUiState;
  chatOpen: boolean;
  onToggleChat: () => void;
  onRequestViewerQuality: (peerId: string, preset: VideoPresetId | 'auto') => void;
  onStreamVolumeChange: (peerId: string, volumePct: number) => void;
  onStreamMuteToggle: (peerId: string, muted: boolean) => void;
  onWatchingStreamsChange: (broadcasterPeerIds: string[], hiddenPeerIds: string[]) => void;
  onStartScreenShare: () => void;
  onSwitchCodec?: (codec: VideoCodecPreference) => void;
  onReconnect?: () => void;
}

export const StageView: React.FC<StageViewProps> = ({
  state,
  chatOpen,
  onToggleChat,
  onRequestViewerQuality,
  onStreamVolumeChange,
  onStreamMuteToggle,
  onWatchingStreamsChange,
  onStartScreenShare,
  onSwitchCodec,
  onReconnect,
}) => {
  const [showHud, setShowHud] = useState(false);
  const [showSelfPreview, setShowSelfPreview] = useState(false);
  const [spotlightId, setSpotlightId] = useState<string | null>(null);
  const [hiddenPeerIds, setHiddenPeerIds] = useState<string[]>([]);

  const activeRemoteLiveIds = state.peers
    .filter((p) => Boolean(state.remoteStreams[p.peerId]?.screenStream))
    .map((p) => p.peerId);

  useEffect(() => {
    setHiddenPeerIds((prev) => {
      const next = prev.filter((id) => activeRemoteLiveIds.includes(id));
      return next.length === prev.length ? prev : next;
    });
  }, [activeRemoteLiveIds.join(',')]);

  const stageStreams: StageStreamEntry[] = [];
  if (state.localScreenStream && showSelfPreview) {
    stageStreams.push({
      id: 'local-screen',
      peerId: state.localPeerId,
      isLocal: true,
      title: `${state.displayName} (Your Screen)`,
      stream: state.localScreenStream,
    });
  }
  for (const peer of state.peers) {
    const media = state.remoteStreams[peer.peerId];
    if (media?.screenStream && !hiddenPeerIds.includes(peer.peerId)) {
      stageStreams.push({
        id: `remote-${peer.peerId}`,
        peerId: peer.peerId,
        isLocal: false,
        title: `${peer.displayName}'s Screen`,
        stream: media.screenStream,
      });
    }
  }

  const visibleStreams =
    spotlightId && stageStreams.some((s) => s.id === spotlightId)
      ? stageStreams.filter((s) => s.id === spotlightId)
      : stageStreams.slice(0, 6);

  const watchedRemoteIds = visibleStreams.filter((s) => !s.isLocal).map((s) => s.peerId);
  const watchedKey = `${watchedRemoteIds.join(',')}|${hiddenPeerIds.join(',')}`;

  useEffect(() => {
    onWatchingStreamsChange(watchedRemoteIds, hiddenPeerIds);
  }, [watchedKey]);

  const hiddenLivePeers = state.peers.filter(
    (p) => Boolean(state.remoteStreams[p.peerId]?.screenStream) && hiddenPeerIds.includes(p.peerId)
  );

  const cameraTiles: Array<{ id: string; label: string; stream: MediaStream; muted: boolean }> =
    [];
  if (state.localCameraStream) {
    cameraTiles.push({
      id: 'local-cam',
      label: `${state.displayName} (You)`,
      stream: state.localCameraStream,
      muted: true,
    });
  }
  for (const peer of state.peers) {
    const media = state.remoteStreams[peer.peerId];
    if (media?.cameraStream) {
      cameraTiles.push({
        id: `cam-${peer.peerId}`,
        label: peer.displayName,
        stream: media.cameraStream,
        muted: true,
      });
    }
  }

  const bw = state.bandwidthSummary;
  const activeEncoderPeer = bw.peers.find((p) => Boolean(p.encoderImpl));
  const activeEncoderImpl = activeEncoderPeer?.encoderImpl ?? null;
  const isHwEncoder = Boolean(activeEncoderPeer?.isHardwareEncoder);

  return (
    <main className="stage-main">
      <header className="stage-topbar">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <Monitor size={17} color="#5865f2" />
          <strong style={{ fontSize: 14 }}>Unrestricted Stage</strong>
          <span className="pill pill-green">
            <Lock size={10} style={{ marginRight: 4, verticalAlign: 'middle' }} />
            {state.e2eeFramesActive ? 'SFrame AES-GCM + DTLS' : 'DTLS-SRTP + ECDH-P256'}
          </span>
          <span className="pill">
            Slots {state.activeScreenSlots.length}/{state.maxScreenSlots}
          </span>
          <span className="pill">
            Uplink {bw.totalOutboundKbps} / {bw.uplinkCapKbps} kbps ({bw.budgetUtilizationPct}%)
          </span>
          {state.localScreenSharing && activeEncoderImpl && (
            <span
              className={`pill ${isHwEncoder ? 'pill-green' : 'pill-amber'}`}
              title={
                isHwEncoder
                  ? `Hardware GPU video encoder active (${activeEncoderImpl})`
                  : `CPU software encoder active (${activeEncoderImpl}) — can lower game FPS`
              }
            >
              {isHwEncoder ? `GPU HW (${activeEncoderImpl})` : `CPU Encoder: ${activeEncoderImpl}`}
            </span>
          )}
          {state.localScreenSharing &&
            activeEncoderImpl &&
            !isHwEncoder &&
            state.preferredCodec !== 'h264' &&
            onSwitchCodec && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 10px', fontSize: 11 }}
                onClick={() => onSwitchCodec('h264')}
              >
                Switch to GPU H.264
              </button>
            )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {hiddenLivePeers.map((hp) => (
            <button
              key={hp.peerId}
              type="button"
              className="btn btn-primary"
              style={{ padding: '6px 10px', fontSize: 12 }}
              onClick={() =>
                setHiddenPeerIds((prev) => prev.filter((id) => id !== hp.peerId))
              }
            >
              <Eye size={14} />
              Watch {hp.displayName}
            </button>
          ))}
          {state.localScreenStream && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '6px 10px', fontSize: 12 }}
              onClick={() => setShowSelfPreview((v) => !v)}
            >
              {showSelfPreview ? <EyeOff size={14} /> : <Eye size={14} />}
              Self Preview
            </button>
          )}
          <button
            type="button"
            className={`btn ${showHud ? 'btn-primary' : 'btn-secondary'}`}
            style={{ padding: '6px 10px', fontSize: 12 }}
            onClick={() => setShowHud((v) => !v)}
          >
            <Activity size={14} />
            Telemetry HUD
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '6px 10px', fontSize: 12 }}
            onClick={onToggleChat}
          >
            <MessageSquare size={14} />
            {chatOpen ? 'Hide Chat' : `Chat (${state.messages.length})`}
          </button>
        </div>
      </header>

      <div className="stage-body">
        {state.signalingState === 'reconnecting' ? (
          <div
            style={{
              background: 'rgba(240, 178, 50, 0.14)',
              border: '1px solid rgba(240, 178, 50, 0.45)',
              color: '#f6c967',
              borderRadius: 10,
              padding: '10px 14px',
              marginBottom: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 13,
            }}
          >
            <span>
              Connection to room server lost — automatically retrying (attempt #
              {Math.max(1, state.reconnectAttempt)})…
            </span>
            {onReconnect && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '5px 12px', fontSize: 12, whiteSpace: 'nowrap' }}
                onClick={onReconnect}
              >
                <RefreshCw size={13} />
                Reconnect Now
              </button>
            )}
          </div>
        ) : (
          state.error && <div className="error-banner">{state.error}</div>
        )}

        {visibleStreams.length > 0 ? (
          <div className={`screen-grid count-${Math.min(6, visibleStreams.length)}`}>
            {visibleStreams.map((entry) => (
              <StreamTile
                key={entry.id}
                entry={entry}
                peerSnap={bw.peers.find((p) => p.peerId === entry.peerId)}
                selectedPreset={state.viewerQualitySelections[entry.peerId] ?? 'auto'}
                isSpotlight={spotlightId === entry.id}
                viewers={state.streamViewers[entry.peerId] ?? []}
                hasStreamAudio={Boolean(state.remoteHasStreamAudio[entry.peerId])}
                streamVolume={state.remoteStreamVolumes[entry.peerId] ?? 100}
                streamMuted={Boolean(state.remoteStreamMuted[entry.peerId])}
                onToggleSpotlight={(id) => setSpotlightId((prev) => (prev === id ? null : id))}
                onRequestViewerQuality={onRequestViewerQuality}
                onStreamVolumeChange={onStreamVolumeChange}
                onStreamMuteToggle={onStreamMuteToggle}
                onHideStream={(pid) =>
                  setHiddenPeerIds((prev) => (prev.includes(pid) ? prev : [...prev, pid]))
                }
              />
            ))}
          </div>
        ) : state.localScreenStream && !showSelfPreview ? (
          <div className="stage-empty">
            <Monitor size={36} color="#5fe094" />
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
              You are live on stage
            </div>
            <div style={{ fontSize: 13, maxWidth: 460 }}>
              Self Preview is paused by default to save game GPU FPS while you stream.
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowSelfPreview(true)}
              >
                <Eye size={14} />
                Show Self Preview
              </button>
              {activeEncoderImpl &&
                !isHwEncoder &&
                state.preferredCodec !== 'h264' &&
                onSwitchCodec && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => onSwitchCodec('h264')}
                  >
                    Switch to GPU H.264
                  </button>
                )}
            </div>
          </div>
        ) : (
          <div className="stage-empty">
            <Monitor size={36} color="#5865f2" />
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
              No Active Screen Shares on Stage
            </div>
            <div style={{ fontSize: 13, maxWidth: 460 }}>
              Stream full displays, windows, or raw sources at up to 1440p60 / 4K60 AV1 with zero
              DRM blocking. Up to {state.maxScreenSlots} peers can share simultaneously.
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onStartScreenShare}
              disabled={state.activeScreenSlots.length >= state.maxScreenSlots}
            >
              Share Screen / Window
            </button>
          </div>
        )}

        {cameraTiles.length > 0 && (
          <div className="camera-strip">
            {cameraTiles.map((cam) => (
              <div key={cam.id} className="camera-tile">
                <VideoSurface stream={cam.stream} muted={cam.muted} />
                <div
                  className="stream-overlay-bar"
                  style={{ bottom: 6, left: 6, right: 6, padding: '3px 8px', fontSize: 11 }}
                >
                  <span>{cam.label}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        {showHud && (
          <div className="telemetry-hud">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginBottom: 8,
                fontWeight: 700,
              }}
            >
              <span>Live Mesh Telemetry</span>
              <span className="pill pill-cyan">Epoch {state.mediaEpoch}</span>
            </div>
            <div className="hud-row">
              <span>Codec Preference</span>
              <strong>{state.preferredCodec.toUpperCase()}</strong>
            </div>
            <div className="hud-row">
              <span>Opus Profile</span>
              <strong>{state.audioProfileId}</strong>
            </div>
            <div className="hud-row">
              <span>Total Outbound / Cap</span>
              <strong>
                {bw.totalOutboundKbps} / {bw.uplinkCapKbps} kbps
              </strong>
            </div>
            <div className="hud-row">
              <span>Total Inbound</span>
              <strong>{bw.totalInboundKbps} kbps</strong>
            </div>
            {bw.peers.length > 0 && (
              <div
                style={{
                  marginTop: 8,
                  paddingTop: 8,
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {bw.peers.map((p) => {
                  const name =
                    state.peers.find((x) => x.peerId === p.peerId)?.displayName ??
                    p.peerId.slice(0, 8);
                  return (
                    <div key={p.peerId} style={{ fontSize: 11 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <strong>{name}</strong>
                        <span>
                          {p.rttMs}ms · {p.packetLossPct}% loss · {p.iceRoute ?? '?'}
                        </span>
                      </div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        TX {p.outboundKbps}k (target {p.targetBitrateKbps}k) · RX {p.inboundKbps}k
                        · {p.codecName ?? 'AV1'} {p.viewerCapHeight}p@{p.viewerCapFps}
                        {p.encoderImpl
                          ? ` · ${p.encoderImpl} (${p.isHardwareEncoder ? 'GPU' : 'CPU'})`
                          : ''}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
};
