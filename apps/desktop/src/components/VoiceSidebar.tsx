import React, { useState } from 'react';
import {
  Copy,
  Check,
  Mic,
  MicOff,
  Headphones,
  VolumeX,
  MonitorUp,
  MonitorOff,
  Video,
  VideoOff,
  Settings,
  ShieldAlert,
  LogOut,
  Volume2,
} from 'lucide-react';
import type { MeshUiState } from '../webrtc/peerMesh.js';

interface VoiceSidebarProps {
  state: MeshUiState;
  transmissionMode: 'vad' | 'ptt';
  onToggleMute: () => void;
  onToggleDeafen: () => void;
  onToggleScreenShare: () => void;
  onToggleCamera: () => void;
  onOpenSettings: () => void;
  onPeerVolumeChange: (peerId: string, volumePct: number) => void;
  onLeave: () => void;
  onPanicWipe: () => void;
}

export const VoiceSidebar: React.FC<VoiceSidebarProps> = ({
  state,
  transmissionMode,
  onToggleMute,
  onToggleDeafen,
  onToggleScreenShare,
  onToggleCamera,
  onOpenSettings,
  onPeerVolumeChange,
  onLeave,
  onPanicWipe,
}) => {
  const [copied, setCopied] = useState(false);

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
                background: 'var(--green)',
                boxShadow: '0 0 8px var(--green)',
              }}
            />
            Voice Stage
            <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)' }}>
              v{__NULLMESH_VERSION__}
            </span>
          </div>
          <span className="pill pill-green">
            {totalPeers} / {state.maxPeers} Peers
          </span>
        </div>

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
              <div className="peer-name">{state.displayName} (You)</div>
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

      <div className="sidebar-controls">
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
            onClick={onToggleScreenShare}
            title={
              slotsFull
                ? `Screen share slots full (${state.activeScreenSlots.length}/${state.maxScreenSlots})`
                : 'Share Screen / Window (Unrestricted)'
            }
          >
            {state.localScreenSharing ? <MonitorOff size={16} /> : <MonitorUp size={16} />}
            {state.localScreenSharing ? 'Stop' : 'Share'}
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
            Media &amp; Hotkeys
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
          className="btn btn-panic"
          style={{ width: '100%', padding: '9px 12px', fontSize: 12 }}
          onClick={onPanicWipe}
          title="Shortcut: Ctrl+Shift+Backspace — Zeroes all keys, RAM chat, and drops all sockets"
        >
          <ShieldAlert size={15} />
          PANIC WIPE &amp; DROP
        </button>
      </div>
    </aside>
  );
};
