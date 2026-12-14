import type { EncryptedEnvelope } from '../crypto/e2ee.js';
import type { VideoPresetId } from '../media/codecNegotiator.js';
import type { ScreenShareSlotClaim } from '../media/slotGuard.js';
import type { MusicBotRoomState } from '../media/musicBotCommands.js';
import type { LiveGameSnapshot, TrackedParlay } from '../parlay/parlayTypes.js';

export interface SupernodeTrackDescriptor {
  streamId: string;
  mediaStreamId: string;
  broadcasterPeerId: string;
  label: string;
  videoMid?: string;
  audioMid?: string;
}

export interface SupernodeRoomState {
  active: boolean;
  hostPeerId: string | null;
  hostDisplayName: string | null;
  sessionId: string | null;
  relayedStreams: number;
  connectedSubscribers: number;
  relayOutboundKbps: number;
  error: string | null;
}

/**
 * Plaintext signaling payloads BEFORE encryption with the room's AES-256-GCM
 * signaling key. The signaling server never sees any of these fields.
 */
export type BlindSignalingPayload =
  | {
      kind: 'hello';
      displayName: string;
      x25519PublicKey: string;
      epoch: number;
      requestReply?: boolean;
      totpCode?: string;
      clientInstanceId?: string;
      guestSframeKey?: {
        epoch: number;
        keyB64: string;
        saltB64: string;
      };
    }
  | {
      kind: 'sdp';
      sdpType: 'offer' | 'answer';
      sdp: string;
      x25519PublicKey: string;
      epoch?: number;
    }
  | {
      kind: 'ice';
      candidate: {
        candidate?: string;
        sdpMid?: string | null;
        sdpMLineIndex?: number | null;
        usernameFragment?: string | null;
      } | null;
    }
  | {
      kind: 'guest-epoch-key';
      epoch: number;
      keyB64: string;
      saltB64: string;
    }
  | {
      kind: 'bye';
    };

/**
 * Wire frames sent over the stateless WebSocket signaling server.
 * Only `roomToken` (SHA-256 hash) and opaque `envelope` are visible to the server.
 */
export type ClientToServerSignal =
  | {
      type: 'join';
      roomToken: string;
      peerId: string;
    }
  | {
      type: 'relay';
      to: string; // peerId or '*' for room broadcast
      envelope: EncryptedEnvelope;
    }
  | {
      type: 'leave';
    }
  | {
      type: 'ping';
    };

export type ServerToClientSignal =
  | {
      type: 'joined';
      peerId: string;
      peers: string[];
      maxPeers: number;
    }
  | {
      type: 'pong';
    }
  | {
      type: 'peer-joined';
      peerId: string;
    }
  | {
      type: 'peer-left';
      peerId: string;
    }
  | {
      type: 'relay';
      from: string;
      envelope: EncryptedEnvelope;
    }
  | {
      type: 'room-full';
      maxPeers: number;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    };

/**
 * Messages exchanged strictly peer-to-peer over WebRTC DataChannels, encrypted
 * inside pairwise X25519 + AES-256-GCM envelopes with ReplayGuard.
 */
export type PeerDataChannelPayload =
  | {
      kind: 'chat';
      id: string;
      text: string;
      timestampMs: number;
    }
  | {
      kind: 'presence';
      displayName: string;
      muted: boolean;
      deafened: boolean;
      cameraActive: boolean;
      screenSharing: boolean;
    }
  | {
      kind: 'slot-claim';
      claim: ScreenShareSlotClaim;
    }
  | {
      kind: 'slot-release';
      peerId: string;
      streamId?: string;
    }
  | {
      kind: 'slot-limit';
      maxSlots: number;
    }
  | {
      kind: 'viewer-quality';
      streamId?: string;
      presetId: VideoPresetId | 'auto';
      maxWidth: number;
      maxHeight: number;
      maxFps: number;
      maxBitrateKbps: number;
    }
  | {
      kind: 'epoch-sync';
      epoch: number;
    }
  | {
      kind: 'watching-streams';
      broadcasterPeerIds: string[];
    }
  | {
      kind: 'music-state';
      state: MusicBotRoomState;
    }
  | {
      kind: 'music-notice';
      id: string;
      text: string;
      timestampMs: number;
    }
  | {
      kind: 'chat-img-chunk';
      id: string;
      caption: string;
      chunkIndex: number;
      totalChunks: number;
      data: string;
      timestampMs: number;
    }
  | {
      kind: 'stream-overlay';
      broadcasterPeerId: string;
      overlayType: 'ping' | 'stroke';
      color: string;
      points: Array<{ x: number; y: number }>;
      timestampMs: number;
    }
  | {
      kind: 'soundboard-play';
      clipId: string;
      name: string;
      timestampMs: number;
    }
  | {
      kind: 'soundboard-chunk';
      clipId: string;
      name: string;
      chunkIndex: number;
      totalChunks: number;
      data: string;
      timestampMs: number;
    }
  | {
      kind: 'file-offer';
      transferId: string;
      fileName: string;
      fileSize: number;
      mimeType: string;
      totalChunks: number;
      chunkSize: number;
      caption?: string;
      timestampMs: number;
    }
  | {
      kind: 'file-accept';
      transferId: string;
    }
  | {
      kind: 'file-complete';
      transferId: string;
      sha256?: string;
    }
  | {
      kind: 'file-cancel';
      transferId: string;
      reason?: string;
    }
  | {
      kind: 'parlay-upsert';
      parlay: TrackedParlay;
    }
  | {
      kind: 'parlay-remove';
      parlayId: string;
    }
  | {
      kind: 'parlay-feed-state';
      active: boolean;
      hostPeerId: string | null;
      hostDisplayName: string | null;
      games: LiveGameSnapshot[];
      fetchedAtMs: number | null;
    }
  | {
      kind: 'parlay-feed-refresh-req';
    }
  | {
      kind: 'supernode-state';
      active: boolean;
      hostPeerId: string | null;
      hostDisplayName: string | null;
      sessionId: string | null;
    }
  | {
      kind: 'supernode-signal';
      sessionId: string;
      channel: 'pub' | 'sub';
      signalType: 'offer' | 'answer' | 'ice';
      sdp?: string;
      candidate?: {
        candidate?: string;
        sdpMid?: string | null;
        sdpMLineIndex?: number | null;
        usernameFragment?: string | null;
      } | null;
      streams?: SupernodeTrackDescriptor[];
    }
  | {
      kind: 'supernode-watch';
      sessionId: string;
      hiddenStreamIds: string[];
    };

export function isValidRoomToken(token: unknown): token is string {
  return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
}

export function isValidPeerId(peerId: unknown): peerId is string {
  return typeof peerId === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(peerId);
}

export function isValidDataChannelPayload(msg: unknown): msg is PeerDataChannelPayload {
  if (!msg || typeof msg !== 'object') return false;
  const candidate = msg as Record<string, unknown>;
  switch (candidate.kind) {
    case 'chat':
      return (
        typeof candidate.id === 'string' &&
        typeof candidate.text === 'string' &&
        typeof candidate.timestampMs === 'number'
      );
    case 'presence':
      return (
        typeof candidate.displayName === 'string' &&
        typeof candidate.muted === 'boolean' &&
        typeof candidate.deafened === 'boolean' &&
        typeof candidate.cameraActive === 'boolean' &&
        typeof candidate.screenSharing === 'boolean'
      );
    case 'slot-claim':
      return Boolean(candidate.claim && typeof candidate.claim === 'object');
    case 'slot-release':
      return typeof candidate.peerId === 'string';
    case 'slot-limit':
      return typeof candidate.maxSlots === 'number';
    case 'viewer-quality':
      return (
        typeof candidate.presetId === 'string' &&
        typeof candidate.maxHeight === 'number' &&
        typeof candidate.maxFps === 'number' &&
        typeof candidate.maxBitrateKbps === 'number'
      );
    case 'epoch-sync':
      return typeof candidate.epoch === 'number';
    case 'watching-streams':
      return (
        Array.isArray(candidate.broadcasterPeerIds) &&
        candidate.broadcasterPeerIds.every((id) => typeof id === 'string')
      );
    case 'music-state': {
      const st = candidate.state as Record<string, unknown> | undefined;
      return Boolean(
        st &&
          typeof st === 'object' &&
          typeof st.active === 'boolean' &&
          typeof st.paused === 'boolean' &&
          Array.isArray(st.queue)
      );
    }
    case 'music-notice':
      return (
        typeof candidate.id === 'string' &&
        typeof candidate.text === 'string' &&
        typeof candidate.timestampMs === 'number'
      );
    case 'chat-img-chunk':
      return (
        typeof candidate.id === 'string' &&
        typeof candidate.caption === 'string' &&
        Number.isInteger(candidate.chunkIndex) &&
        Number(candidate.chunkIndex) >= 0 &&
        Number.isInteger(candidate.totalChunks) &&
        Number(candidate.totalChunks) >= 1 &&
        Number(candidate.totalChunks) <= 40 &&
        Number(candidate.chunkIndex) < Number(candidate.totalChunks) &&
        typeof candidate.data === 'string' &&
        candidate.data.length <= 48_000 &&
        typeof candidate.timestampMs === 'number'
      );
    case 'stream-overlay':
      return (
        typeof candidate.broadcasterPeerId === 'string' &&
        (candidate.overlayType === 'ping' || candidate.overlayType === 'stroke') &&
        typeof candidate.color === 'string' &&
        candidate.color.length <= 32 &&
        Array.isArray(candidate.points) &&
        candidate.points.length >= 1 &&
        candidate.points.length <= 160 &&
        candidate.points.every(
          (pt) =>
            Boolean(pt) &&
            typeof pt === 'object' &&
            typeof (pt as { x?: unknown }).x === 'number' &&
            typeof (pt as { y?: unknown }).y === 'number' &&
            Number.isFinite((pt as { x: number }).x) &&
            Number.isFinite((pt as { y: number }).y) &&
            (pt as { x: number }).x >= 0 &&
            (pt as { x: number }).x <= 1 &&
            (pt as { y: number }).y >= 0 &&
            (pt as { y: number }).y <= 1
        ) &&
        typeof candidate.timestampMs === 'number'
      );
    case 'soundboard-play':
      return (
        typeof candidate.clipId === 'string' &&
        candidate.clipId.length >= 1 &&
        candidate.clipId.length <= 80 &&
        typeof candidate.name === 'string' &&
        candidate.name.length <= 64 &&
        typeof candidate.timestampMs === 'number'
      );
    case 'soundboard-chunk':
      return (
        typeof candidate.clipId === 'string' &&
        candidate.clipId.length >= 1 &&
        candidate.clipId.length <= 80 &&
        typeof candidate.name === 'string' &&
        candidate.name.length <= 64 &&
        Number.isInteger(candidate.chunkIndex) &&
        Number(candidate.chunkIndex) >= 0 &&
        Number.isInteger(candidate.totalChunks) &&
        Number(candidate.totalChunks) >= 1 &&
        Number(candidate.totalChunks) <= 36 &&
        Number(candidate.chunkIndex) < Number(candidate.totalChunks) &&
        typeof candidate.data === 'string' &&
        candidate.data.length <= 48_000 &&
        typeof candidate.timestampMs === 'number'
      );
    case 'file-offer':
      return (
        typeof candidate.transferId === 'string' &&
        /^[a-f0-9]{32}$/.test(candidate.transferId) &&
        typeof candidate.fileName === 'string' &&
        candidate.fileName.length >= 1 &&
        candidate.fileName.length <= 255 &&
        typeof candidate.fileSize === 'number' &&
        Number.isInteger(candidate.fileSize) &&
        candidate.fileSize >= 0 &&
        typeof candidate.mimeType === 'string' &&
        candidate.mimeType.length <= 128 &&
        typeof candidate.totalChunks === 'number' &&
        Number.isInteger(candidate.totalChunks) &&
        candidate.totalChunks >= 1 &&
        typeof candidate.chunkSize === 'number' &&
        Number.isInteger(candidate.chunkSize) &&
        candidate.chunkSize >= 1024 &&
        candidate.chunkSize <= 131_072 &&
        (candidate.caption === undefined ||
          (typeof candidate.caption === 'string' && candidate.caption.length <= 1024)) &&
        typeof candidate.timestampMs === 'number'
      );
    case 'file-accept':
      return typeof candidate.transferId === 'string' && /^[a-f0-9]{32}$/.test(candidate.transferId);
    case 'file-complete':
      return (
        typeof candidate.transferId === 'string' &&
        /^[a-f0-9]{32}$/.test(candidate.transferId) &&
        (candidate.sha256 === undefined ||
          (typeof candidate.sha256 === 'string' && /^[a-f0-9]{64}$/.test(candidate.sha256)))
      );
    case 'file-cancel':
      return (
        typeof candidate.transferId === 'string' &&
        /^[a-f0-9]{32}$/.test(candidate.transferId) &&
        (candidate.reason === undefined ||
          (typeof candidate.reason === 'string' && candidate.reason.length <= 200))
      );
    case 'parlay-upsert': {
      const p = candidate.parlay as Record<string, unknown> | undefined;
      return Boolean(
        p &&
          typeof p === 'object' &&
          typeof p.id === 'string' &&
          p.id.length >= 1 &&
          p.id.length <= 80 &&
          typeof p.ownerPeerId === 'string' &&
          typeof p.ownerName === 'string' &&
          typeof p.title === 'string' &&
          p.title.length <= 120 &&
          typeof p.sport === 'string' &&
          Array.isArray(p.legs) &&
          p.legs.length <= 30 &&
          p.legs.every(
            (leg) =>
              Boolean(leg) &&
              typeof leg === 'object' &&
              typeof (leg as { id?: unknown }).id === 'string' &&
              typeof (leg as { statType?: unknown }).statType === 'string' &&
              typeof (leg as { target?: unknown }).target === 'number' &&
              Number.isFinite((leg as { target: number }).target)
          ) &&
          typeof p.createdAtMs === 'number'
      );
    }
    case 'parlay-remove':
      return (
        typeof candidate.parlayId === 'string' &&
        candidate.parlayId.length >= 1 &&
        candidate.parlayId.length <= 80
      );
    case 'parlay-feed-state':
      return (
        typeof candidate.active === 'boolean' &&
        (candidate.hostPeerId === null || typeof candidate.hostPeerId === 'string') &&
        (candidate.hostDisplayName === null || typeof candidate.hostDisplayName === 'string') &&
        Array.isArray(candidate.games) &&
        candidate.games.length <= 120 &&
        (candidate.fetchedAtMs === null || typeof candidate.fetchedAtMs === 'number')
      );
    case 'parlay-feed-refresh-req':
      return true;
    case 'supernode-state':
      return (
        typeof candidate.active === 'boolean' &&
        (candidate.hostPeerId === null ||
          (typeof candidate.hostPeerId === 'string' && candidate.hostPeerId.length <= 64)) &&
        (candidate.hostDisplayName === null ||
          (typeof candidate.hostDisplayName === 'string' &&
            candidate.hostDisplayName.length <= 64)) &&
        (candidate.sessionId === null ||
          (typeof candidate.sessionId === 'string' && candidate.sessionId.length <= 80))
      );
    case 'supernode-signal': {
      const validChannel = candidate.channel === 'pub' || candidate.channel === 'sub';
      const validSignalType =
        candidate.signalType === 'offer' ||
        candidate.signalType === 'answer' ||
        candidate.signalType === 'ice';
      if (
        typeof candidate.sessionId !== 'string' ||
        candidate.sessionId.length < 1 ||
        candidate.sessionId.length > 80 ||
        !validChannel ||
        !validSignalType
      ) {
        return false;
      }
      if (candidate.sdp !== undefined && typeof candidate.sdp !== 'string') {
        return false;
      }
      if (candidate.streams !== undefined) {
        if (!Array.isArray(candidate.streams) || candidate.streams.length > 18) {
          return false;
        }
        for (const s of candidate.streams) {
          if (
            !s ||
            typeof s !== 'object' ||
            typeof (s as SupernodeTrackDescriptor).streamId !== 'string' ||
            (s as SupernodeTrackDescriptor).streamId.length > 96 ||
            typeof (s as SupernodeTrackDescriptor).mediaStreamId !== 'string' ||
            (s as SupernodeTrackDescriptor).mediaStreamId.length > 96 ||
            typeof (s as SupernodeTrackDescriptor).broadcasterPeerId !== 'string' ||
            (s as SupernodeTrackDescriptor).broadcasterPeerId.length > 64 ||
            typeof (s as SupernodeTrackDescriptor).label !== 'string' ||
            (s as SupernodeTrackDescriptor).label.length > 64
          ) {
            return false;
          }
        }
      }
      return true;
    }
    case 'supernode-watch':
      return (
        typeof candidate.sessionId === 'string' &&
        candidate.sessionId.length >= 1 &&
        candidate.sessionId.length <= 80 &&
        Array.isArray(candidate.hiddenStreamIds) &&
        candidate.hiddenStreamIds.length <= 24 &&
        candidate.hiddenStreamIds.every((id) => typeof id === 'string' && id.length <= 96)
      );
    default:
      return false;
  }
}
