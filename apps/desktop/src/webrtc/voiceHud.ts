import type {
  VoiceHudAction,
  VoiceHudPeerItem,
  VoiceHudStatePayload,
} from '../../electron/voiceHudTypes.js';
import type { MeshUiState } from './peerMesh.js';

export type { VoiceHudAction, VoiceHudPeerItem, VoiceHudStatePayload };

export function buildVoiceHudPayload(
  state: Pick<
    MeshUiState,
    | 'connected'
    | 'roomMode'
    | 'permanentRoomName'
    | 'localPeerId'
    | 'displayName'
    | 'localSpeaking'
    | 'localMuted'
    | 'localPtmMuted'
    | 'localDeafened'
    | 'localScreenSharing'
    | 'peers'
    | 'musicBot'
  >,
  opts: { clickThrough: boolean; speakersOnly: boolean }
): VoiceHudStatePayload {
  const roomName =
    state.permanentRoomName?.trim() ||
    (state.roomMode === 'permanent' ? 'Permanent Room' : 'Voice Stage');

  const effectiveLocalMuted = Boolean(state.localMuted || state.localPtmMuted);

  const peers: VoiceHudPeerItem[] = [
    {
      peerId: state.localPeerId || 'local',
      displayName: state.displayName || 'You',
      isLocal: true,
      speaking: Boolean(state.localSpeaking && !effectiveLocalMuted),
      muted: effectiveLocalMuted,
      deafened: state.localDeafened,
      live: state.localScreenSharing,
    },
    ...state.peers.map((p) => ({
      peerId: p.peerId,
      displayName: p.displayName,
      isLocal: false,
      speaking: Boolean(p.speaking && !p.muted),
      muted: Boolean(p.muted),
      deafened: Boolean(p.deafened),
      live: Boolean(p.screenSharing),
    })),
  ];

  const musicBotTitle =
    state.musicBot.active && state.musicBot.nowPlaying && !state.musicBot.paused
      ? state.musicBot.nowPlaying.title
      : null;

  return {
    roomName,
    connected: state.connected,
    localMuted: effectiveLocalMuted,
    localDeafened: state.localDeafened,
    clickThrough: opts.clickThrough,
    speakersOnly: opts.speakersOnly,
    musicBotTitle,
    peers,
  };
}

export function filterVoiceHudPeers(
  peers: VoiceHudPeerItem[],
  speakersOnly: boolean
): VoiceHudPeerItem[] {
  if (!speakersOnly) return peers;
  return peers.filter((p) => p.speaking);
}

export function clampVoiceHudHeight(height: number): number {
  if (!Number.isFinite(height)) return 120;
  return Math.max(64, Math.min(460, Math.round(height)));
}
