import type { EncryptedEnvelope } from '../crypto/e2ee.js';
import type { VideoPresetId } from '../media/codecNegotiator.js';
import type { ScreenShareSlotClaim } from '../media/slotGuard.js';
import type { MusicBotRoomState } from '../media/musicBotCommands.js';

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
    }
  | {
      kind: 'slot-limit';
      maxSlots: number;
    }
  | {
      kind: 'viewer-quality';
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
    default:
      return false;
  }
}
