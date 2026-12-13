import React, { useEffect, useRef, useState } from 'react';
import {
  Headphones,
  Lock,
  Mic,
  MicOff,
  Music,
  Unlock,
  Users,
  AudioLines,
  VolumeX,
  X,
} from 'lucide-react';
import {
  clampVoiceHudHeight,
  filterVoiceHudPeers,
  type VoiceHudAction,
  type VoiceHudStatePayload,
} from '../webrtc/voiceHud.js';

const INITIAL_HUD_STATE: VoiceHudStatePayload = {
  roomName: 'Voice Stage',
  connected: true,
  localMuted: false,
  localDeafened: false,
  clickThrough: false,
  speakersOnly: false,
  musicBotTitle: null,
  peers: [],
};

export const FloatingVoiceHud: React.FC = () => {
  const [hudState, setHudState] = useState<VoiceHudStatePayload>(INITIAL_HUD_STATE);
  const shellRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const api = window.nullmeshAPI;
    if (!api?.isElectron) return;
    return api.onVoiceHudState((next) => {
      setHudState(next);
    });
  }, []);

  useEffect(() => {
    const el = shellRef.current;
    const api = window.nullmeshAPI;
    if (!el || !api?.isElectron) return;

    const pushSize = () => {
      const rect = el.getBoundingClientRect();
      const targetHeight = clampVoiceHudHeight(rect.height + 6);
      api.resizeVoiceHud(targetHeight);
    };

    pushSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      pushSize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hudState.peers.length, hudState.speakersOnly, hudState.musicBotTitle, hudState.clickThrough]);

  const emitAction = (action: VoiceHudAction) => {
    window.nullmeshAPI?.sendVoiceHudAction(action);
  };

  const visiblePeers = filterVoiceHudPeers(hudState.peers, hudState.speakersOnly);

  return (
    <div className="voice-hud-root">
      <div
        ref={shellRef}
        className={`voice-hud-shell ${hudState.clickThrough ? 'click-through' : ''}`}
      >
        <div className="voice-hud-header">
          <div className="voice-hud-title-wrap" title="Drag to reposition Mini Voice HUD">
            <span className="voice-hud-status-dot" />
            <span className="voice-hud-room">{hudState.roomName}</span>
            <span className="voice-hud-count">{hudState.peers.length}</span>
          </div>

          {hudState.clickThrough ? (
            <span
              className="voice-hud-locked-badge"
              title="Click-through locked — unlock from NullMesh Stage bar"
            >
              <Lock size={10} />
              LOCKED
            </span>
          ) : (
            <div className="voice-hud-controls">
              <button
                type="button"
                className={`voice-hud-btn ${hudState.speakersOnly ? 'active' : ''}`}
                title={
                  hudState.speakersOnly
                    ? 'Showing active speakers only (click for all peers)'
                    : 'Compact mode: show active speakers only'
                }
                onClick={() => emitAction({ type: 'toggle-speakers-only' })}
              >
                {hudState.speakersOnly ? <AudioLines size={12} /> : <Users size={12} />}
              </button>
              <button
                type="button"
                className={`voice-hud-btn ${hudState.localMuted ? 'danger' : ''}`}
                title={hudState.localMuted ? 'Unmute Mic' : 'Mute Mic'}
                onClick={() => emitAction({ type: 'toggle-mute' })}
              >
                {hudState.localMuted ? <MicOff size={12} /> : <Mic size={12} />}
              </button>
              <button
                type="button"
                className={`voice-hud-btn ${hudState.localDeafened ? 'danger' : ''}`}
                title={hudState.localDeafened ? 'Undeafen' : 'Deafen'}
                onClick={() => emitAction({ type: 'toggle-deafen' })}
              >
                {hudState.localDeafened ? <VolumeX size={12} /> : <Headphones size={12} />}
              </button>
              <button
                type="button"
                className="voice-hud-btn"
                title="Lock click-through for games (unlock from NullMesh)"
                onClick={() => emitAction({ type: 'toggle-click-through' })}
              >
                <Unlock size={12} />
              </button>
              <button
                type="button"
                className="voice-hud-btn"
                title="Close Mini HUD"
                onClick={() => emitAction({ type: 'close' })}
              >
                <X size={12} />
              </button>
            </div>
          )}
        </div>

        <div className="voice-hud-list">
          {visiblePeers.length === 0 ? (
            <div className="voice-hud-quiet">
              {hudState.peers.length === 0
                ? 'Waiting for voice state...'
                : `Quiet · ${hudState.peers.length} in voice`}
            </div>
          ) : (
            visiblePeers.map((peer) => {
              const initials = peer.displayName.trim().slice(0, 2).toUpperCase() || 'NM';
              return (
                <div
                  key={peer.peerId}
                  className={`voice-hud-row ${peer.speaking ? 'speaking' : ''}`}
                >
                  <div className="voice-hud-avatar">{initials}</div>
                  <span className="voice-hud-name">
                    {peer.displayName}
                    {peer.isLocal ? ' (You)' : ''}
                  </span>
                  <div className="voice-hud-badges">
                    {peer.live && <span className="voice-hud-live">LIVE</span>}
                    {peer.muted && <MicOff size={11} color="#ff8e92" />}
                    {peer.deafened && <VolumeX size={11} color="#ff8e92" />}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {hudState.musicBotTitle && (
          <div className="voice-hud-music" title={hudState.musicBotTitle}>
            <Music size={11} color="#38bdf8" style={{ flexShrink: 0 }} />
            <span>{hudState.musicBotTitle}</span>
          </div>
        )}
      </div>
    </div>
  );
};
