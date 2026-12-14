import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Lock,
  Unlock,
  MessageSquare,
  Monitor,
  Maximize,
  Maximize2,
  Minimize,
  PictureInPicture2,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  RefreshCw,
  ExternalLink,
  Crosshair,
  Zap,
} from 'lucide-react';
import type { VideoCodecPreference, VideoPresetId } from '@nullmesh/core';
import type { MeshUiState, StreamOverlayItem } from '../webrtc/peerMesh.js';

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
  streamId: string;
  peerId: string;
  ownerName: string;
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
  overlays: StreamOverlayItem[];
  onToggleSpotlight: (id: string) => void;
  onRequestViewerQuality: (
    peerId: string,
    preset: VideoPresetId | 'auto',
    streamId?: string
  ) => void;
  onStreamVolumeChange: (streamKey: string, volumePct: number) => void;
  onStreamMuteToggle: (streamKey: string, muted: boolean) => void;
  onHideStream?: (streamId: string) => void;
  onStopLocalStream?: (streamId: string) => void;
  onSendOverlay?: (
    broadcasterPeerId: string,
    overlayType: 'ping' | 'stroke',
    points: Array<{ x: number; y: number }>
  ) => void;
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
  overlays,
  onToggleSpotlight,
  onRequestViewerQuality,
  onStreamVolumeChange,
  onStreamMuteToggle,
  onHideStream,
  onStopLocalStream,
  onSendOverlay,
}) => {
  const tileRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const popoutWinRef = useRef<Window | null>(null);
  const popoutVideoRef = useRef<HTMLVideoElement | null>(null);
  const popoutFrameNameRef = useRef<string>(`nullmesh-popout-${entry.peerId}`);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [barHovered, setBarHovered] = useState(false);
  const [selectFocused, setSelectFocused] = useState(false);
  const [controlsHidden, setControlsHidden] = useState(true);
  const [isPoppedOut, setIsPoppedOut] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [draftStroke, setDraftStroke] = useState<Array<{ x: number; y: number }> | null>(null);
  const draftStrokeRef = useRef<Array<{ x: number; y: number }> | null>(null);
  const lastSampleMsRef = useRef(0);
  const hoveredRef = useRef(false);
  const barHoveredRef = useRef(false);
  const selectFocusedRef = useRef(false);
  const drawModeRef = useRef(false);
  drawModeRef.current = drawMode;

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const scheduleHideControls = () => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      if (!barHoveredRef.current && !selectFocusedRef.current && !drawModeRef.current) {
        setControlsHidden(true);
      }
    }, 2500);
  };

  useEffect(() => {
    const onFullscreenChange = () => {
      const active = document.fullscreenElement === tileRef.current;
      setIsFullscreen(active);
      clearHideTimer();
      if (active) {
        setControlsHidden(false);
        hideTimerRef.current = window.setTimeout(() => {
          hideTimerRef.current = null;
          if (!barHoveredRef.current && !selectFocusedRef.current && !drawModeRef.current) {
            setControlsHidden(true);
          }
        }, 2500);
      } else {
        setControlsHidden(!hoveredRef.current);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      clearHideTimer();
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

  useEffect(() => {
    const win = popoutWinRef.current;
    const vid = popoutVideoRef.current;
    if (isPoppedOut && win && !win.closed && vid) {
      vid.srcObject = entry.stream;
      void vid.play().catch(() => {});
    }
  }, [entry.stream, isPoppedOut]);

  useEffect(() => {
    return () => {
      if (popoutWinRef.current && !popoutWinRef.current.closed) {
        popoutWinRef.current.close();
      }
      popoutWinRef.current = null;
      popoutVideoRef.current = null;
    };
  }, []);

  const dockPopout = () => {
    if (popoutWinRef.current && !popoutWinRef.current.closed) {
      popoutWinRef.current.close();
    }
    popoutWinRef.current = null;
    popoutVideoRef.current = null;
    setIsPoppedOut(false);
  };

  const openPopout = () => {
    if (isPoppedOut && popoutWinRef.current && !popoutWinRef.current.closed) {
      popoutWinRef.current.focus();
      return;
    }
    const frameName = `nullmesh-popout-${entry.id}`;
    popoutFrameNameRef.current = frameName;
    const child = window.open('about:blank', frameName, 'width=960,height=540');
    if (!child) {
      const videoEl = tileRef.current?.querySelector('video') as
        | (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> })
        | null;
      if (videoEl && typeof videoEl.requestPictureInPicture === 'function') {
        void videoEl.requestPictureInPicture().catch(() => {});
      }
      return;
    }

    popoutWinRef.current = child;
    const doc = child.document;
    doc.title = `${entry.title} — NullMesh Pop-Out`;
    doc.body.style.cssText =
      'margin:0;background:#0b0d12;color:#eef2f9;font-family:Inter,Segoe UI,sans-serif;overflow:hidden;height:100vh;width:100vw;position:relative;';

    const video = doc.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000;display:block;';
    video.srcObject = entry.stream;
    void video.play().catch(() => {});
    popoutVideoRef.current = video;

    const bar = doc.createElement('div');
    bar.style.cssText =
      'position:absolute;top:10px;left:10px;right:10px;display:flex;justify-content:space-between;align-items:center;padding:6px 10px;border-radius:8px;background:rgba(11,13,18,0.78);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,0.14);opacity:0;transition:opacity 0.15s;font-size:12px;';
    const titleSpan = doc.createElement('strong');
    titleSpan.textContent = entry.title;

    const actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;';

    let pinned = true;
    const mkBtn = (label: string, onClick: () => void) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText =
        'background:#1e2331;color:#eef2f9;border:1px solid rgba(255,255,255,0.18);border-radius:6px;padding:4px 9px;font-size:11px;font-weight:600;cursor:pointer;';
      b.onclick = onClick;
      return b;
    };

    const pinBtn = mkBtn('Pinned: ON', () => {
      pinned = !pinned;
      pinBtn.textContent = pinned ? 'Pinned: ON' : 'Pinned: OFF';
      void window.nullmeshAPI?.setPopoutPin(frameName, pinned);
    });
    const fsBtn = mkBtn('Fullscreen', () => {
      if (doc.fullscreenElement) {
        void doc.exitFullscreen().catch(() => {});
      } else {
        void doc.documentElement.requestFullscreen?.().catch(() => {});
      }
    });
    const dockBtn = mkBtn('Dock Back', () => {
      child.close();
    });

    video.ondblclick = () => fsBtn.click();
    actions.append(pinBtn, fsBtn, dockBtn);
    bar.append(titleSpan, actions);
    doc.body.append(video, bar);

    doc.body.onmouseenter = () => {
      bar.style.opacity = '1';
    };
    doc.body.onmouseleave = () => {
      bar.style.opacity = '0';
    };

    const closedPoll = window.setInterval(() => {
      if (child.closed) {
        window.clearInterval(closedPoll);
        popoutWinRef.current = null;
        popoutVideoRef.current = null;
        setIsPoppedOut(false);
      }
    }, 400);

    child.addEventListener('beforeunload', () => {
      window.clearInterval(closedPoll);
      popoutWinRef.current = null;
      popoutVideoRef.current = null;
      setIsPoppedOut(false);
    });

    setIsPoppedOut(true);
  };

  const toNormalizedPoint = (ev: React.PointerEvent): { x: number; y: number } | null => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
    };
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

  const showOverlay =
    drawMode ||
    isPoppedOut ||
    barHovered ||
    selectFocused ||
    ((hovered || isFullscreen) && !controlsHidden);

  return (
    <div
      ref={tileRef}
      className={`stream-tile${showOverlay ? ' controls-visible' : ''}${isFullscreen && !showOverlay ? ' controls-hidden' : ''}`}
      onMouseEnter={() => {
        hoveredRef.current = true;
        setHovered(true);
        revealControls();
      }}
      onMouseMove={revealControls}
      onMouseLeave={() => {
        clearHideTimer();
        hoveredRef.current = false;
        barHoveredRef.current = false;
        setBarHovered(false);
        setHovered(false);
        setControlsHidden(true);
      }}
    >
      <div
        ref={surfaceRef}
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          cursor: drawMode ? 'crosshair' : undefined,
        }}
        onPointerDown={(ev) => {
          if (!drawMode || ev.button !== 0 || isPoppedOut) return;
          const pt = toNormalizedPoint(ev);
          if (!pt) return;
          ev.currentTarget.setPointerCapture(ev.pointerId);
          lastSampleMsRef.current = performance.now();
          draftStrokeRef.current = [pt];
          setDraftStroke([pt]);
        }}
        onPointerMove={(ev) => {
          if (!drawMode || !draftStrokeRef.current) return;
          const now = performance.now();
          if (now - lastSampleMsRef.current < 16) return;
          const pt = toNormalizedPoint(ev);
          if (!pt) return;
          lastSampleMsRef.current = now;
          const next = [...draftStrokeRef.current.slice(-120), pt];
          draftStrokeRef.current = next;
          setDraftStroke(next);
        }}
        onPointerUp={(ev) => {
          if (!drawMode || !draftStrokeRef.current) return;
          const pts = draftStrokeRef.current;
          draftStrokeRef.current = null;
          setDraftStroke(null);
          try {
            ev.currentTarget.releasePointerCapture(ev.pointerId);
          } catch {
            // ignore
          }
          if (!onSendOverlay || pts.length === 0) return;
          const first = pts[0]!;
          const maxDist = pts.reduce(
            (acc, p) => Math.max(acc, Math.hypot(p.x - first.x, p.y - first.y)),
            0
          );
          if (pts.length < 3 || maxDist < 0.015) {
            onSendOverlay(entry.peerId, 'ping', [first]);
          } else {
            onSendOverlay(entry.peerId, 'stroke', pts);
          }
        }}
      >
        {isPoppedOut ? (
          <div className="popout-placeholder">
            <ExternalLink size={28} color="#22d3ee" />
            <div style={{ fontWeight: 700, fontSize: 14 }}>{entry.title} is popped out</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-secondary" onClick={openPopout}>
                Focus Window
              </button>
              <button type="button" className="btn btn-primary" onClick={dockPopout}>
                Dock Back Here
              </button>
            </div>
          </div>
        ) : (
          <VideoSurface
            stream={entry.stream}
            muted
            className="stream-video"
            onDoubleClick={drawMode ? undefined : toggleFullscreen}
          />
        )}

        {!isPoppedOut && (overlays.length > 0 || (draftStroke && draftStroke.length > 1)) && (
          <svg
            className="telestrator-layer"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {overlays.map((ov) =>
              ov.overlayType === 'ping' && ov.points[0] ? (
                <g key={ov.id}>
                  <circle
                    cx={ov.points[0].x * 100}
                    cy={ov.points[0].y * 100}
                    r="2.4"
                    fill="none"
                    stroke={ov.color}
                    strokeWidth="0.6"
                    className="telestrator-ping"
                  />
                  <circle
                    cx={ov.points[0].x * 100}
                    cy={ov.points[0].y * 100}
                    r="0.7"
                    fill={ov.color}
                  />
                  <text
                    x={Math.min(92, ov.points[0].x * 100 + 2.2)}
                    y={Math.max(4, ov.points[0].y * 100 - 1.5)}
                    fill={ov.color}
                    fontSize="2.8"
                    fontWeight="700"
                  >
                    {ov.senderName}
                  </text>
                </g>
              ) : (
                <polyline
                  key={ov.id}
                  fill="none"
                  stroke={ov.color}
                  strokeWidth="0.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={ov.points.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                />
              )
            )}
            {draftStroke && draftStroke.length > 1 && (
              <polyline
                fill="none"
                stroke="#22d3ee"
                strokeWidth="0.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={draftStroke.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
              />
            )}
          </svg>
        )}
      </div>
      {!isPoppedOut && <div className="stream-owner-badge">{entry.ownerName}</div>}
      <div
        className="stream-overlay-bar"
        onMouseEnter={() => {
          barHoveredRef.current = true;
          setBarHovered(true);
          setControlsHidden(false);
          clearHideTimer();
        }}
        onMouseLeave={() => {
          barHoveredRef.current = false;
          setBarHovered(false);
          scheduleHideControls();
        }}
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
                  onClick={() => onStreamMuteToggle(entry.streamId, !streamMuted)}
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
                  onChange={(e) => onStreamVolumeChange(entry.streamId, Number(e.target.value))}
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
                onFocus={() => {
                  selectFocusedRef.current = true;
                  setSelectFocused(true);
                  setControlsHidden(false);
                  clearHideTimer();
                }}
                onBlur={() => {
                  selectFocusedRef.current = false;
                  setSelectFocused(false);
                  scheduleHideControls();
                }}
                onChange={(e) => {
                  onRequestViewerQuality(
                    entry.peerId,
                    e.target.value as VideoPresetId | 'auto',
                    entry.streamId
                  );
                  e.currentTarget.blur();
                }}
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
          {entry.isLocal && onStopLocalStream && (
            <button
              type="button"
              className="btn btn-danger"
              style={{ padding: '4px 8px', fontSize: 11 }}
              title="Stop this stream"
              onClick={() => onStopLocalStream(entry.streamId)}
            >
              Stop
            </button>
          )}
          {!entry.isLocal && onHideStream && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '4px 8px', fontSize: 11 }}
              title="Stop watching this stream (stay in voice)"
              onClick={() => onHideStream(entry.streamId)}
            >
              <EyeOff size={12} />
              Hide
            </button>
          )}
          <button
            type="button"
            className={`btn ${drawMode ? 'btn-primary' : 'btn-secondary'}`}
            style={{ padding: '4px 8px', fontSize: 11 }}
            title="Click to ping or drag to draw live on this stream (fades after 3s)"
            onClick={() => setDrawMode((v) => !v)}
          >
            <Crosshair size={12} />
            {drawMode ? 'Drawing' : 'Ping/Draw'}
          </button>
          <button
            type="button"
            className={`btn ${isPoppedOut ? 'btn-primary' : 'btn-secondary'}`}
            style={{ padding: '4px 8px', fontSize: 11 }}
            title="Pop out into a floating Always-on-Top window"
            onClick={isPoppedOut ? dockPopout : openPopout}
          >
            <ExternalLink size={12} />
            {isPoppedOut ? 'Dock' : 'Pop Out'}
          </button>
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
  voiceHudOpen?: boolean;
  voiceHudClickThrough?: boolean;
  onToggleVoiceHud?: () => void;
  onToggleVoiceHudClickThrough?: () => void;
  onRequestViewerQuality: (
    peerId: string,
    preset: VideoPresetId | 'auto',
    streamId?: string
  ) => void;
  onStreamVolumeChange: (streamKey: string, volumePct: number) => void;
  onStreamMuteToggle: (streamKey: string, muted: boolean) => void;
  onWatchingStreamsChange: (broadcasterIds: string[], hiddenIds: string[]) => void;
  onStartScreenShare: () => void;
  onAddScreenShare?: () => void;
  onStopLocalStream?: (streamId: string) => void;
  onSwitchCodec?: (codec: VideoCodecPreference) => void;
  onReconnect?: () => void;
  onSendStreamOverlay?: (
    broadcasterPeerId: string,
    overlayType: 'ping' | 'stroke',
    points: Array<{ x: number; y: number }>
  ) => void;
  onStartSupernode?: () => void;
  onStopSupernode?: () => void;
}

export const StageView: React.FC<StageViewProps> = ({
  state,
  chatOpen,
  onToggleChat,
  voiceHudOpen = false,
  voiceHudClickThrough = false,
  onToggleVoiceHud,
  onToggleVoiceHudClickThrough,
  onRequestViewerQuality,
  onStreamVolumeChange,
  onStreamMuteToggle,
  onWatchingStreamsChange,
  onStartScreenShare,
  onAddScreenShare,
  onStopLocalStream,
  onSwitchCodec,
  onReconnect,
  onSendStreamOverlay,
  onStartSupernode,
  onStopSupernode,
}) => {
  const [showHud, setShowHud] = useState(false);
  const [showSelfPreview, setShowSelfPreview] = useState(false);
  const [spotlightId, setSpotlightId] = useState<string | null>(null);
  const [hiddenStreamIds, setHiddenStreamIds] = useState<string[]>([]);

  const activeRemoteLiveIds = state.remoteScreenStreams.map((s) => s.streamId);

  useEffect(() => {
    setHiddenStreamIds((prev) => {
      const next = prev.filter((id) => activeRemoteLiveIds.includes(id));
      return next.length === prev.length ? prev : next;
    });
  }, [activeRemoteLiveIds.join(',')]);

  const stageStreams: StageStreamEntry[] = [];
  if (showSelfPreview) {
    for (const localEntry of state.localScreenStreams) {
      stageStreams.push({
        id: `local-${localEntry.streamId}`,
        streamId: localEntry.streamId,
        peerId: state.localPeerId,
        ownerName: `${state.displayName} (You)`,
        isLocal: true,
        title:
          state.localScreenStreams.length > 1
            ? `${state.displayName} · ${localEntry.label}`
            : `${state.displayName} (Your Screen)`,
        stream: localEntry.stream,
      });
    }
  }
  const remoteCountByPeer = new Map<string, number>();
  for (const rs of state.remoteScreenStreams) {
    remoteCountByPeer.set(rs.peerId, (remoteCountByPeer.get(rs.peerId) ?? 0) + 1);
  }
  for (const rs of state.remoteScreenStreams) {
    if (hiddenStreamIds.includes(rs.streamId)) continue;
    const peerName = state.peers.find((p) => p.peerId === rs.peerId)?.displayName ?? 'Peer';
    const multiCount = remoteCountByPeer.get(rs.peerId) ?? 1;
    const title =
      multiCount > 1 || (rs.label && rs.label !== `${peerName}'s Screen`)
        ? `${peerName} · ${rs.label}`
        : `${peerName}'s Screen`;
    stageStreams.push({
      id: rs.streamId,
      streamId: rs.streamId,
      peerId: rs.peerId,
      ownerName: peerName,
      isLocal: false,
      title,
      stream: rs.stream,
    });
  }

  const visibleStreams =
    spotlightId && stageStreams.some((s) => s.id === spotlightId)
      ? stageStreams.filter((s) => s.id === spotlightId)
      : stageStreams.slice(0, 6);

  const watchedRemoteIds = visibleStreams.filter((s) => !s.isLocal).map((s) => s.streamId);
  const watchedKey = `${watchedRemoteIds.join(',')}|${hiddenStreamIds.join(',')}`;

  useEffect(() => {
    onWatchingStreamsChange(watchedRemoteIds, hiddenStreamIds);
  }, [watchedKey]);

  const hiddenLiveStreams = state.remoteScreenStreams.filter((rs) =>
    hiddenStreamIds.includes(rs.streamId)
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
                title="Switch to GPU hardware H.264 to offload CPU software libaom encoding"
                onClick={() => onSwitchCodec('h264')}
              >
                Switch to GPU H.264
              </button>
            )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {hiddenLiveStreams.map((hs) => {
            const pName = state.peers.find((p) => p.peerId === hs.peerId)?.displayName ?? 'Peer';
            return (
              <button
                key={hs.streamId}
                type="button"
                className="btn btn-primary"
                style={{ padding: '6px 10px', fontSize: 12 }}
                onClick={() =>
                  setHiddenStreamIds((prev) => prev.filter((id) => id !== hs.streamId))
                }
              >
                <Eye size={14} />
                Watch {pName} · {hs.label}
              </button>
            );
          })}
          {state.localScreenSharing &&
            onAddScreenShare &&
            state.activeScreenSlots.length < state.maxScreenSlots &&
            state.localScreenStreams.length < 3 && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '6px 10px', fontSize: 12 }}
                title="Add another simultaneous screen or application stream"
                onClick={onAddScreenShare}
              >
                + Add Stream
              </button>
            )}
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
          {onToggleVoiceHud && (
            <button
              type="button"
              className={`btn ${voiceHudOpen ? 'btn-primary' : 'btn-secondary'}`}
              style={{ padding: '6px 10px', fontSize: 12 }}
              title={
                voiceHudOpen
                  ? 'Hide Floating Mini Voice HUD'
                  : 'Show Floating Mini Voice HUD overlay (always on top)'
              }
              onClick={onToggleVoiceHud}
            >
              <PictureInPicture2 size={14} />
              Mini HUD
            </button>
          )}
          {voiceHudOpen && onToggleVoiceHudClickThrough && (
            <button
              type="button"
              className={`btn ${voiceHudClickThrough ? 'btn-primary' : 'btn-secondary'}`}
              style={{ padding: '6px 10px', fontSize: 12 }}
              title={
                voiceHudClickThrough
                  ? 'Unlock Mini HUD (currently click-through)'
                  : 'Lock Mini HUD click-through so mouse clicks go to your game'
              }
              onClick={onToggleVoiceHudClickThrough}
            >
              {voiceHudClickThrough ? <Lock size={14} /> : <Unlock size={14} />}
              {voiceHudClickThrough ? 'HUD Locked' : ''}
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
          {state.supernode.active && state.supernode.hostPeerId === state.localPeerId ? (
            <button
              type="button"
              className="btn"
              style={{
                padding: '6px 10px',
                fontSize: 12,
                background: 'rgba(35, 165, 89, 0.2)',
                border: '1px solid rgba(35, 165, 89, 0.5)',
                color: '#7ef2a9',
              }}
              title="Hosting RAM-only E2EE screen-share relay (voice & chat stay Direct P2P). Click to stop and fall back to Direct P2P."
              onClick={onStopSupernode}
            >
              <Zap size={14} />
              Supernode Host · {state.supernode.relayedStreams} stream
              {state.supernode.relayedStreams === 1 ? '' : 's'} ·{' '}
              {(state.supernode.relayOutboundKbps / 1000).toFixed(1)} Mbps
            </button>
          ) : state.supernode.active ? (
            <span
              className="pill pill-green"
              style={{ fontSize: 11, padding: '5px 10px' }}
              title="Screen shares are relayed E2EE via the Supernode host (1× upload). Voice, camera, and chat stay Direct P2P."
            >
              <Zap size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
              Supernode: {state.supernode.hostDisplayName ?? 'Host'} (1× Upload)
            </span>
          ) : (
            onStartSupernode && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '6px 10px', fontSize: 12 }}
                title="Host a RAM-only E2EE screen-share Supernode relay so everyone uploads 1× instead of N× (voice & chat stay Direct P2P)."
                onClick={onStartSupernode}
              >
                <Zap size={14} />
                Host Supernode
              </button>
            )
          )}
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
                selectedPreset={
                  state.viewerQualitySelections[entry.streamId] ??
                  state.viewerQualitySelections[entry.peerId] ??
                  'auto'
                }
                isSpotlight={spotlightId === entry.id}
                viewers={state.streamViewers[entry.streamId] ?? state.streamViewers[entry.peerId] ?? []}
                hasStreamAudio={Boolean(
                  state.remoteHasStreamAudio[entry.streamId] ??
                    state.remoteHasStreamAudio[entry.peerId]
                )}
                streamVolume={
                  state.remoteStreamVolumes[entry.streamId] ??
                  state.remoteStreamVolumes[entry.peerId] ??
                  100
                }
                streamMuted={Boolean(
                  state.remoteStreamMuted[entry.streamId] ??
                    state.remoteStreamMuted[entry.peerId]
                )}
                overlays={state.streamOverlays[entry.peerId] ?? []}
                onToggleSpotlight={(id) => setSpotlightId((prev) => (prev === id ? null : id))}
                onRequestViewerQuality={onRequestViewerQuality}
                onStreamVolumeChange={onStreamVolumeChange}
                onStreamMuteToggle={onStreamMuteToggle}
                onStopLocalStream={onStopLocalStream}
                onSendOverlay={onSendStreamOverlay}
                onHideStream={(sid) =>
                  setHiddenStreamIds((prev) => (prev.includes(sid) ? prev : [...prev, sid]))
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
                        {' · '}
                        {p.codecName ?? 'AV1'}{' '}
                        {p.actualWidth && p.actualHeight
                          ? `${p.actualWidth}x${p.actualHeight}@${Math.round(p.actualFps ?? p.viewerCapFps)}`
                          : `${p.viewerCapHeight}p@${p.viewerCapFps}`}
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
