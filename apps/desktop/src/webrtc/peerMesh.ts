import {
  AUDIO_PROFILES,
  DEFAULT_GUEST_PASS_TTL_MS,
  DEFAULT_NOSTR_RELAYS,
  DiagnosticLogStore,
  EphemeralChatStore,
  EphemeralIdentity,
  FILE_CHUNK_SIZE,
  MAX_RAM_FILE_BYTES,
  MAX_ROOM_PEERS,
  MeshBandwidthController,
  PanicWipeRegistry,
  ReplayGuard,
  RoomController,
  SFrameCryptoEngine,
  ScreenShareSlotGuard,
  VIDEO_PRESETS,
  ZeroizeBuffer,
  computeSmartStreamBitrateBps,
  computeTotpCode,
  createInitialMusicBotState,
  createPermanentGuestPassUri,
  decryptEnvelope,
  decryptFileChunk,
  decryptVideoFrame,
  deriveRendezvousToken,
  deriveRoomMediaKeyMaterial,
  deriveRoomSignalingKey,
  deriveSecretFromPassphrase,
  encryptEnvelope,
  encryptFileChunk,
  encryptVideoFrame,
  filterLiveGamesForParlays,
  formatDurationSec,
  formatRoomInviteUri,
  fromBase64Url,
  generateRoomInvite,
  generateTransferId,
  getSlotKey,
  isGuestPassUri,
  isPolitePeer,
  isValidDataChannelPayload,
  optimizeOpusSdp,
  orderVideoCodecs,
  parseMusicCommand,
  parsePermanentGuestPassUri,
  parseRoomInviteDetails,
  prioritizeVideoCodecInSdp,
  toBase64Url,
  verifyTotpCode,
  type AudioProfileId,
  type BlindSignalingPayload,
  type ClientToServerSignal,
  type EncryptedEnvelope,
  type EphemeralChatView,
  type IceRouteType,
  type LiveGameSnapshot,
  type MeshBandwidthSummary,
  type MusicBotRoomState,
  type MusicTrackInfo,
  type PanicWipeReport,
  type ParlayFeedState,
  type ParsedMusicCommand,
  type PeerDataChannelPayload,
  type PeerState,
  type PlatformCaptureInfo,
  type ScreenShareSlotClaim,
  type ServerToClientSignal,
  type SupernodeRoomState,
  type SupernodeTrackDescriptor,
  type TrackedParlay,
  type VideoCodecPreference,
  type VideoPresetId,
} from '@nullmesh/core';
import { AudioPipeline, type AudioPipelineConfig, type RemoteAudioKind } from './audioPipeline.js';
import { MediaCaptureManager } from './mediaCapture.js';
import { MusicBotAudioTrack } from './musicBotAudio.js';
import { SoundCuePlayer, type SoundCueType } from './soundCues.js';
import { SoundboardPlayer } from './soundboard.js';
import { NostrSignalingTransport } from './nostrSignaling.js';
import { doesMessageMentionUser } from './chatMentions.js';
import { detectDefaultVideoCodec } from './codecHardwareDetect.js';
import SFrameWorker from './sframeWorker.ts?worker&inline';
import type { SFrameWorkerCommand } from './sframeWorker.js';

export interface PeerMediaStreams {
  peerId: string;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
}

export interface ActiveLocalStreamInfo {
  streamId: string;
  label: string;
  presetId: VideoPresetId;
  stream: MediaStream;
  sourceName: string | null;
}

export interface RemoteScreenStreamInfo {
  streamId: string;
  mediaStreamId: string;
  peerId: string;
  label: string;
  stream: MediaStream;
  hasAudio: boolean;
}

export interface StreamOverlayItem {
  id: string;
  broadcasterPeerId: string;
  senderId: string;
  senderName: string;
  overlayType: 'ping' | 'stroke';
  color: string;
  points: Array<{ x: number; y: number }>;
  timestampMs: number;
}

export type FileTransferStatus =
  | 'offered'
  | 'transferring'
  | 'completed-ram'
  | 'completed-disk'
  | 'completed-sent'
  | 'declined'
  | 'cancelled'
  | 'error';

export interface FileTransferView {
  transferId: string;
  direction: 'send' | 'receive';
  senderId: string;
  senderName: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  totalChunks: number;
  chunkSize: number;
  caption: string;
  timestampMs: number;
  mode: 'ram' | 'disk-stream' | null;
  status: FileTransferStatus;
  bytesTransferred: number;
  speedBytesPerSec: number;
  activePeerCount: number;
  completedPeerCount: number;
  verifiedSha256: boolean;
  errorMessage: string | null;
  savedFileName: string | null;
  canReceiveToRam: boolean;
  canStreamToDisk: boolean;
}

export interface MeshUiState {
  connected: boolean;
  joining: boolean;
  signalingState: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  reconnectAttempt: number;
  error: string | null;
  roomMode: 'ephemeral' | 'permanent';
  isGuestSession: boolean;
  permanentRoomName: string | null;
  permanentHasTotp: boolean;
  permanentTotpSecret: string | null;
  nostrRelaysConnected: number;
  nostrRelaysTotal: number;
  localPeerId: string;
  displayName: string;
  inviteUri: string;
  rendezvousToken: string;
  signalingUrl: string;
  publicSignalingUrl: string | null;
  mediaEpoch: number;
  maxPeers: number;
  peers: PeerState[];
  messages: EphemeralChatView[];
  chatCapacity: number;
  activeScreenSlots: ScreenShareSlotClaim[];
  maxScreenSlots: number;
  localScreenSharing: boolean;
  localCameraActive: boolean;
  localMuted: boolean;
  localPtmMuted: boolean;
  localDeafened: boolean;
  localSpeaking: boolean;
  localMicDb: number;
  localScreenStream: MediaStream | null;
  localScreenStreams: ActiveLocalStreamInfo[];
  localCameraStream: MediaStream | null;
  remoteStreams: Record<string, PeerMediaStreams>;
  remoteScreenStreams: RemoteScreenStreamInfo[];
  remoteStreamVolumes: Record<string, number>;
  remoteStreamMuted: Record<string, boolean>;
  remoteHasStreamAudio: Record<string, boolean>;
  streamViewers: Record<string, Array<{ peerId: string; displayName: string }>>;
  viewerQualitySelections: Record<string, VideoPresetId | 'auto'>;
  bandwidthSummary: MeshBandwidthSummary;
  preferredCodec: VideoCodecPreference;
  screenPresetId: VideoPresetId;
  audioProfileId: AudioProfileId;
  e2eeFramesActive: boolean;
  musicBot: MusicBotRoomState;
  musicBotVolumePct: number;
  musicBotMuted: boolean;
  musicBotBusy: boolean;
  soundCuesEnabled: boolean;
  soundboardVolumePct: number;
  soundboardMuted: boolean;
  lastSoundboardNotice: { clipName: string; senderName: string; timestampMs: number } | null;
  streamOverlays: Record<string, StreamOverlayItem[]>;
  fileTransfers: FileTransferView[];
  parlays: TrackedParlay[];
  parlayFeed: ParlayFeedState;
  supernode: SupernodeRoomState;
}

export interface ResumeRoomPayload {
  roomMode: 'permanent' | 'ephemeral';
  displayName: string;
  permanentRoomName?: string;
  permanentPassphrase?: string;
  permanentTotpSecret?: string;
  permanentRelays?: string[];
  inviteUri?: string;
  muted?: boolean;
  deafened?: boolean;
  inputDeviceId?: string;
  inputDeviceLabel?: string;
  outputDeviceId?: string;
  outputDeviceLabel?: string;
  preferredCodec?: VideoCodecPreference;
  screenPresetId?: VideoPresetId;
  audioProfileId?: AudioProfileId;
  maxScreenSlots?: number;
  uplinkCapKbps?: number;
  noiseSuppression?: boolean;
  voiceIsolation?: boolean;
  smartNoiseGate?: boolean;
  echoCancellation?: boolean;
  autoGainControl?: boolean;
  voiceCompressorEnabled?: boolean;
  transmissionMode?: 'vad' | 'ptt';
  vadThresholdDb?: number;
  resumeScreenShare?: {
    presetId: VideoPresetId;
    captureSystemAudio: boolean;
    sourceId?: string | null;
    sourceKind?: 'screen' | 'window';
    sourceName?: string | null;
    appAudioName?: string | null;
    appAudioPid?: number | null;
  };
  resumeCamera?: boolean;
  resumeMusicBot?: {
    trackUrls: string[];
  };
  chatOpen?: boolean;
  voiceHudOpen?: boolean;
  voiceHudSpeakersOnly?: boolean;
  recentMessages?: Array<{
    id: string;
    senderId: string;
    senderName: string;
    text: string;
    timestampMs: number;
    channel?: 'chat' | 'music';
  }>;
}

export interface JoinRoomConfig {
  displayName: string;
  signalingUrl: string;
  roomMode?: 'ephemeral' | 'permanent';
  permanentRoomName?: string;
  permanentPassphrase?: string;
  permanentTotpSecret?: string;
  permanentRelays?: string[];
  guestPassUri?: string;
  inviteInput?: string; // Omit to create a brand-new room
  publicOnline?: boolean; // Automatically open hidden WSS tunnel for 1-click friend invites
  iceServers: RTCIceServer[];
  maxScreenSlots?: number;
  preferredCodec?: VideoCodecPreference;
  screenPresetId?: VideoPresetId;
  audioProfileId?: AudioProfileId;
  uplinkCapKbps?: number;
  inputDeviceId?: string;
  outputDeviceId?: string;
  noiseSuppression?: boolean;
  voiceIsolation?: boolean;
  smartNoiseGate?: boolean;
  echoCancellation?: boolean;
  autoGainControl?: boolean;
  voiceCompressorEnabled?: boolean;
  transmissionMode?: 'vad' | 'ptt';
  vadThresholdDb?: number;
  resumeScreenShare?: {
    presetId: VideoPresetId;
    captureSystemAudio: boolean;
    sourceId?: string | null;
    sourceKind?: 'screen' | 'window';
    sourceName?: string | null;
    appAudioName?: string | null;
    appAudioPid?: number | null;
  };
  resumeCamera?: boolean;
  resumeMusicBot?: {
    trackUrls: string[];
  };
  chatOpen?: boolean;
  voiceHudOpen?: boolean;
  voiceHudSpeakersOnly?: boolean;
  recentMessages?: Array<{
    id: string;
    senderId: string;
    senderName: string;
    text: string;
    timestampMs: number;
    channel?: 'chat' | 'music';
  }>;
}

interface RemoteScreenSenderState {
  streamId: string;
  mediaStreamId: string;
  videoSender: RTCRtpSender;
  audioSender: RTCRtpSender | null;
  lastAppliedEncoding: {
    maxBitrate: number;
    maxFramerate: number;
    scaleResolutionDownBy: number;
    active: boolean;
  } | null;
}

interface FileTransferInternalState {
  transferId: string;
  direction: 'send' | 'receive';
  senderId: string;
  senderName: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  totalChunks: number;
  chunkSize: number;
  caption: string;
  timestampMs: number;
  mode: 'ram' | 'disk-stream' | null;
  status: FileTransferStatus;
  bytesTransferred: number;
  speedBytesPerSec: number;
  verifiedSha256: boolean;
  errorMessage: string | null;
  savedFileName: string | null;
  file: File | null;
  revoked: boolean;
  activeReceivers: Map<
    string,
    { abortController: AbortController; bytesSent: number; startedAtMs: number }
  >;
  completedPeers: Set<string>;
  expectedChunkIndex: number;
  startedAtMs: number;
  diskStreamId: string | null;
  ramChunks: Uint8Array[] | null;
  pendingCompleteSha256?: string;
  actualSha256?: string;
  finalizing: boolean;
}

interface PeerConnectionContext {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  fileDc: RTCDataChannel | null;
  fileRxChain: Promise<void>;
  pairwiseKey: CryptoKey | null;
  remoteX25519PubKey: string | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  readyToNegotiate: boolean;
  initialNegotiationDone: boolean;
  negotiationQueued: boolean;
  extraMediaAttached: boolean;
  consecutiveRollbacks: number;
  sdpChain: Promise<void>;
  negotiationBackoffTimer: number | null;
  extraMediaAttachTimer: number | null;
  helloNudgeTimer: number | null;
  pendingOfferFallbackTimer: number | null;
  iceRestartTimer: number | null;
  lastIceRestartMs: number;
  negotiationStats: {
    offersSent: number;
    offersRecv: number;
    answersSent: number;
    answersRecv: number;
    rollbacks: number;
  };
  pendingIceCandidates: RTCIceCandidateInit[];
  audioSender: RTCRtpSender | null;
  cameraSender: RTCRtpSender | null;
  screenSenders: Map<string, RemoteScreenSenderState>;
  musicSender: RTCRtpSender | null;
  remoteCameraStream: MediaStream;
  remoteScreenStreams: Map<string, MediaStream>;
  remoteScreenAudioByMediaStreamId: Map<string, Set<string>>;
  remoteAudioStream: MediaStream;
  remoteStreamAudioTrackIds: Set<string>;
  remoteMusicTrackIds: Set<string>;
  prevOutboundBytes: number;
  prevInboundBytes: number;
  prevStatsTimestampMs: number;
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex}`;
}

function peerOverlayColor(peerId: string): string {
  const palette = ['#22d3ee', '#f472b6', '#a3e635', '#fbbf24', '#c084fc', '#fb7185'];
  let hash = 0;
  for (let i = 0; i < peerId.length; i++) {
    hash = (hash * 31 + peerId.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length]!;
}

export class NullMeshClient {
  readonly audio = new AudioPipeline();
  readonly capture = new MediaCaptureManager();
  readonly diagLog = new DiagnosticLogStore(2000);
  readonly soundCues = new SoundCuePlayer();
  readonly soundboard = new SoundboardPlayer();
  private readonly musicAudio = new MusicBotAudioTrack();

  private readonly listeners = new Set<(state: MeshUiState) => void>();
  private readonly registry = new PanicWipeRegistry();
  private readonly chatStore = new EphemeralChatStore(250);
  private readonly bandwidth = new MeshBandwidthController({ uplinkCapKbps: 25000 });
  private readonly slotGuard = new ScreenShareSlotGuard(2);
  private readonly replayGuard = new ReplayGuard();

  private room: RoomController | null = null;
  private roomSecret: ZeroizeBuffer | null = null;
  private signalingKey: CryptoKey | null = null;
  private identity: EphemeralIdentity | null = null;
  private ws: WebSocket | null = null;
  private roomMode: 'ephemeral' | 'permanent' = 'ephemeral';
  private isGuestSession = false;
  private hostedEmbeddedSignaling = false;
  private readonly guestPeerIds = new Set<string>();
  private activeScreenShareOptions: ResumeRoomPayload['resumeScreenShare'] | null = null;
  private activePermanentRelays: string[] = [...DEFAULT_NOSTR_RELAYS];
  private permanentRoomName: string | null = null;
  private permanentPassphrase: string | null = null;
  private permanentTotpSecret: string | null = null;
  private nostrTransport: NostrSignalingTransport | null = null;
  private nostrRelaysConnected = 0;
  private nostrRelaysTotal = 0;
  private nostrHelloRetryTimer: number | null = null;
  private readonly clientInstanceId = randomId('cli');
  private readonly peerClientInstanceIds = new Map<string, string>();
  private readonly peerFailureEvictTimers = new Map<string, number>();
  private readonly peerConnectTimeoutTimers = new Map<string, number>();
  private sframeWorker: Worker | null = null;
  private localSframeEngine: SFrameCryptoEngine | null = null;
  private useEncodedStreamsFallback = false;
  private activeSFrameEpoch = 0;
  private readonly installedSFrameEpochs = new Set<number>();
  private readonly transformedEndpoints = new WeakSet<RTCRtpSender | RTCRtpReceiver>();
  private sframeStats = {
    mode: 'none' as 'script-transform' | 'worker-encoded-streams' | 'encoded-streams' | 'none',
    encOk: 0,
    encErr: 0,
    decOk: 0,
    decErr: 0,
    lastEncErr: null as string | null,
    lastDecErr: null as string | null,
  };
  private lastStatsLogMs = 0;
  private firstStatsLogged = false;
  private lastEmittedLocalSpeaking = false;
  private lastEmittedLocalDb = -100;
  private lastMeterEmitMs = 0;

  private readonly peerCtx = new Map<string, PeerConnectionContext>();
  private readonly viewerQualitySelections = new Map<string, VideoPresetId | 'auto'>();
  private readonly streamVolumes = new Map<string, number>();
  private readonly streamMuted = new Map<string, boolean>();
  private readonly remoteWatching = new Map<string, Set<string>>();
  private readonly remoteWatchingUpdatedAt = new Map<string, number>();
  private nextFallbackTransformId = 0;
  private lastFileEmitMs = 0;
  private readonly fileTransfers = new Map<string, FileTransferInternalState>();
  private readonly trackedParlays = new Map<string, TrackedParlay>();
  private parlayFeedState: ParlayFeedState = {
    active: false,
    hostPeerId: null,
    hostDisplayName: null,
    games: [],
    fetchedAtMs: null,
    refreshing: false,
    error: null,
  };
  private parlayRawGames: LiveGameSnapshot[] = [];
  private parlayFeedTimer: number | null = null;
  private parlayFeedFetchInFlight = false;
  private lastParlayRemoteRefreshMs = 0;
  private localScreenStartedAtMs = 0;
  private localStreamSeq = 0;
  private localWatchingIds = new Set<string>();
  private hiddenStreamPeers = new Set<string>();
  private readonly pendingImageChunks = new Map<
    string,
    {
      senderId: string;
      senderName: string;
      caption: string;
      totalChunks: number;
      timestampMs: number;
      received: number;
      chunks: Array<string | undefined>;
      createdAtMs: number;
    }
  >();

  private localPeerId = randomId('nm');
  private displayName = 'Peer';
  private inviteUri = '';
  private rendezvousToken = '';
  private signalingUrl = 'ws://127.0.0.1:8443';
  private publicSignalingUrl: string | null = null;
  private iceServers: RTCIceServer[] = [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun.cloudflare.com:3478',
      ],
    },
  ];
  private signalQueue: Promise<void> = Promise.resolve();

  private preferredCodec: VideoCodecPreference = 'h264';
  private screenPresetId: VideoPresetId = '1440p60-high';
  private audioProfileId: AudioProfileId = 'voice-clean';
  private e2eeFramesActive = false;

  private connected = false;
  private joining = false;
  private signalingState: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' =
    'disconnected';
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private wsKeepaliveTimer: number | null = null;
  private lastSignalingActivityMs = 0;
  private intentionalLeave = false;
  private onlineHandler: (() => void) | null = null;
  private error: string | null = null;
  private txSignalSeq = 1;
  private txDataSeq = 1;

  private statsTimer: number | null = null;
  private meterTimer: number | null = null;

  private soundboardVolumePct = 80;
  private soundboardMuted = false;
  private lastSoundboardNotice: { clipName: string; senderName: string; timestampMs: number } | null =
    null;
  private readonly remoteSoundboardCache = new Map<string, string>();
  private readonly sentSoundboardByPeer = new Map<string, Set<string>>();
  private readonly pendingSoundboardChunks = new Map<
    string,
    {
      senderId: string;
      senderName: string;
      clipId: string;
      name: string;
      totalChunks: number;
      timestampMs: number;
      received: number;
      chunks: Array<string | undefined>;
      createdAtMs: number;
    }
  >();
  private readonly streamOverlayMap = new Map<string, StreamOverlayItem[]>();
  private readonly overlayExpiryTimers = new Set<number>();

  private musicBotState: MusicBotRoomState = createInitialMusicBotState();
  private musicBotVolumePct = 65;
  private musicBotMuted = false;
  private musicBotBusy = false;
  private unsubscribeMusicEvent: (() => void) | null = null;
  private musicCommandChain: Promise<void> = Promise.resolve();

  private supernodeState: SupernodeRoomState = {
    active: false,
    hostPeerId: null,
    hostDisplayName: null,
    sessionId: null,
    relayedStreams: 0,
    connectedSubscribers: 0,
    relayOutboundKbps: 0,
    error: null,
  };
  private sfuPubPc: RTCPeerConnection | null = null;
  private readonly sfuPubSenders = new Map<string, RemoteScreenSenderState>();
  private sfuPubChain: Promise<void> = Promise.resolve();
  private readonly sfuPubPendingIce: RTCIceCandidateInit[] = [];
  private sfuPubPrevOutboundBytes = 0;
  private sfuPubPrevStatsMs = 0;
  private sfuSubPc: RTCPeerConnection | null = null;
  private sfuSubChain: Promise<void> = Promise.resolve();
  private readonly sfuSubPendingIce: RTCIceCandidateInit[] = [];
  private readonly sfuSubTrackMetaByMid = new Map<
    string,
    {
      broadcasterPeerId: string;
      streamId: string;
      mediaStreamId: string;
      label: string;
      kind: 'video' | 'audio';
    }
  >();
  private readonly sfuRemoteScreenStreams = new Map<
    string,
    {
      streamId: string;
      mediaStreamId: string;
      peerId: string;
      label: string;
      stream: MediaStream;
      audioTrackIds: Set<string>;
    }
  >();
  private unsubscribeSupernodeSignal: (() => void) | null = null;

  constructor() {
    this.registry.registerStore(this.chatStore);
    this.registry.registerStore(this.diagLog);
  }

  subscribe(listener: (state: MeshUiState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  getSnapshot(): MeshUiState {
    const remoteStreams: Record<string, PeerMediaStreams> = {};
    const remoteScreenStreams: RemoteScreenStreamInfo[] = [];
    const remoteStreamVolumes: Record<string, number> = {};
    const remoteStreamMuted: Record<string, boolean> = {};
    const remoteHasStreamAudio: Record<string, boolean> = {};
    const streamViewers: Record<string, Array<{ peerId: string; displayName: string }>> = {};

    for (const [peerId, ctx] of this.peerCtx.entries()) {
      const firstRemoteScreen = ctx.remoteScreenStreams.values().next().value ?? null;
      remoteStreams[peerId] = {
        peerId,
        cameraStream: ctx.remoteCameraStream.getVideoTracks().length > 0 ? ctx.remoteCameraStream : null,
        screenStream: firstRemoteScreen && firstRemoteScreen.getVideoTracks().length > 0 ? firstRemoteScreen : null,
      };
      remoteStreamVolumes[peerId] = this.streamVolumes.get(peerId) ?? 100;
      remoteStreamMuted[peerId] = Boolean(this.streamMuted.get(peerId));
      remoteHasStreamAudio[peerId] = ctx.remoteStreamAudioTrackIds.size > 0;

      const peerSlots = this.slotGuard.getSlotsForPeer(peerId);
      const peerDisplay = this.room?.getPeer(peerId)?.displayName ?? 'Peer';
      for (const [mediaStreamId, rStream] of ctx.remoteScreenStreams.entries()) {
        if (rStream.getVideoTracks().length === 0) continue;
        const matchedClaim =
          peerSlots.find((c) => c.mediaStreamId === mediaStreamId) ??
          (peerSlots.length === 1 && ctx.remoteScreenStreams.size === 1
            ? peerSlots[0]
            : undefined);
        const streamId = matchedClaim ? getSlotKey(matchedClaim) : `${peerId}:${mediaStreamId}`;
        const label = matchedClaim?.label || `${peerDisplay}'s Screen`;
        const audioTrackCount = ctx.remoteScreenAudioByMediaStreamId.get(mediaStreamId)?.size ?? 0;
        const hasAudio =
          audioTrackCount > 0 ||
          (ctx.remoteScreenStreams.size === 1 && ctx.remoteStreamAudioTrackIds.size > 0);
        remoteScreenStreams.push({
          streamId,
          mediaStreamId,
          peerId,
          label,
          stream: rStream,
          hasAudio,
        });
        remoteStreamVolumes[streamId] =
          this.streamVolumes.get(streamId) ?? this.streamVolumes.get(peerId) ?? 100;
        remoteStreamMuted[streamId] = Boolean(
          this.streamMuted.get(streamId) ?? this.streamMuted.get(peerId)
        );
        remoteHasStreamAudio[streamId] = hasAudio;
      }
    }

    for (const sfuEntry of this.sfuRemoteScreenStreams.values()) {
      if (sfuEntry.stream.getVideoTracks().length === 0) continue;
      if (remoteScreenStreams.some((s) => s.streamId === sfuEntry.streamId)) continue;
      const hasAudio = sfuEntry.audioTrackIds.size > 0;
      remoteScreenStreams.push({
        streamId: sfuEntry.streamId,
        mediaStreamId: sfuEntry.mediaStreamId,
        peerId: sfuEntry.peerId,
        label: sfuEntry.label,
        stream: sfuEntry.stream,
        hasAudio,
      });
      remoteStreamVolumes[sfuEntry.streamId] =
        this.streamVolumes.get(sfuEntry.streamId) ?? this.streamVolumes.get(sfuEntry.peerId) ?? 100;
      remoteStreamMuted[sfuEntry.streamId] = Boolean(
        this.streamMuted.get(sfuEntry.streamId) ?? this.streamMuted.get(sfuEntry.peerId)
      );
      remoteHasStreamAudio[sfuEntry.streamId] = hasAudio;
      if (!remoteStreams[sfuEntry.peerId]?.screenStream) {
        remoteStreams[sfuEntry.peerId] = {
          peerId: sfuEntry.peerId,
          cameraStream: remoteStreams[sfuEntry.peerId]?.cameraStream ?? null,
          screenStream: sfuEntry.stream,
        };
      }
    }

    const allBroadcasterIds = new Set<string>([this.localPeerId, ...this.peerCtx.keys()]);
    for (const broadcasterId of allBroadcasterIds) {
      const viewers: Array<{ peerId: string; displayName: string }> = [];
      if (broadcasterId !== this.localPeerId && this.localWatchingIds.has(broadcasterId)) {
        viewers.push({ peerId: this.localPeerId, displayName: `${this.displayName} (You)` });
      }
      for (const [viewerId, watchedSet] of this.remoteWatching.entries()) {
        if (viewerId !== broadcasterId && watchedSet.has(broadcasterId)) {
          const viewerName = this.room?.getPeer(viewerId)?.displayName ?? viewerId.slice(0, 8);
          viewers.push({ peerId: viewerId, displayName: viewerName });
        }
      }
      streamViewers[broadcasterId] = viewers;
    }

    for (const rStream of remoteScreenStreams) {
      const viewers: Array<{ peerId: string; displayName: string }> = [];
      if (
        this.localWatchingIds.has(rStream.streamId) ||
        this.localWatchingIds.has(rStream.peerId)
      ) {
        viewers.push({ peerId: this.localPeerId, displayName: `${this.displayName} (You)` });
      }
      for (const [viewerId, watchedSet] of this.remoteWatching.entries()) {
        if (
          viewerId !== rStream.peerId &&
          (watchedSet.has(rStream.streamId) || watchedSet.has(rStream.peerId))
        ) {
          const viewerName = this.room?.getPeer(viewerId)?.displayName ?? viewerId.slice(0, 8);
          viewers.push({ peerId: viewerId, displayName: viewerName });
        }
      }
      streamViewers[rStream.streamId] = viewers;
    }

    for (const localEntry of this.capture.getScreenStreams()) {
      const viewers: Array<{ peerId: string; displayName: string }> = [];
      for (const [viewerId, watchedSet] of this.remoteWatching.entries()) {
        if (
          viewerId !== this.localPeerId &&
          (watchedSet.has(localEntry.streamId) || watchedSet.has(this.localPeerId))
        ) {
          const viewerName = this.room?.getPeer(viewerId)?.displayName ?? viewerId.slice(0, 8);
          viewers.push({ peerId: viewerId, displayName: viewerName });
        }
      }
      streamViewers[localEntry.streamId] = viewers;
    }

    const localScreenStreams: ActiveLocalStreamInfo[] = this.capture
      .getScreenStreams()
      .map((entry) => ({
        streamId: entry.streamId,
        label: entry.label,
        presetId: entry.presetId,
        stream: entry.stream,
        sourceName: entry.options.sourceName ?? null,
      }));

    const viewerSelections: Record<string, VideoPresetId | 'auto'> = {};
    for (const [pid, sel] of this.viewerQualitySelections.entries()) {
      viewerSelections[pid] = sel;
    }

    return {
      connected: this.connected,
      joining: this.joining,
      signalingState: this.signalingState,
      reconnectAttempt: this.reconnectAttempt,
      error: this.error,
      roomMode: this.roomMode,
      isGuestSession: this.isGuestSession,
      permanentRoomName: this.permanentRoomName,
      permanentHasTotp: Boolean(this.permanentTotpSecret),
      permanentTotpSecret: this.permanentTotpSecret,
      nostrRelaysConnected: this.nostrRelaysConnected,
      nostrRelaysTotal: this.nostrRelaysTotal,
      localPeerId: this.localPeerId,
      displayName: this.displayName,
      inviteUri: this.inviteUri,
      rendezvousToken: this.rendezvousToken,
      signalingUrl: this.signalingUrl,
      publicSignalingUrl: this.publicSignalingUrl,
      mediaEpoch: this.room?.currentEpoch ?? 1,
      maxPeers: MAX_ROOM_PEERS,
      peers: this.room ? this.room.listPeers() : [],
      messages: this.chatStore.listMessages(),
      chatCapacity: this.chatStore.capacity,
      activeScreenSlots: this.slotGuard.getActiveSlots(),
      maxScreenSlots: this.slotGuard.limit,
      localScreenSharing: this.slotGuard.isHoldingSlot(this.localPeerId),
      localCameraActive: Boolean(this.capture.getCameraStream()),
      localMuted: this.audio.isMuted(),
      localPtmMuted: this.audio.isPtmMuted(),
      localDeafened: this.audio.isDeafened(),
      localSpeaking: this.audio.isSpeaking(),
      localMicDb: this.audio.getLocalLevelDb(),
      localScreenStream: this.capture.getScreenStream(),
      localScreenStreams,
      localCameraStream: this.capture.getCameraStream(),
      remoteStreams,
      remoteScreenStreams,
      remoteStreamVolumes,
      remoteStreamMuted,
      remoteHasStreamAudio,
      streamViewers,
      viewerQualitySelections: viewerSelections,
      bandwidthSummary: this.bandwidth.getSummary(),
      preferredCodec: this.preferredCodec,
      screenPresetId: this.screenPresetId,
      audioProfileId: this.audioProfileId,
      e2eeFramesActive: this.e2eeFramesActive,
      musicBot: {
        ...this.musicBotState,
        queue: [...this.musicBotState.queue],
      },
      musicBotVolumePct: this.musicBotVolumePct,
      musicBotMuted: this.musicBotMuted,
      musicBotBusy: this.musicBotBusy,
      soundCuesEnabled: this.soundCues.isEnabled(),
      soundboardVolumePct: this.soundboardVolumePct,
      soundboardMuted: this.soundboardMuted,
      lastSoundboardNotice: this.lastSoundboardNotice,
      streamOverlays: Object.fromEntries(
        Array.from(this.streamOverlayMap.entries()).map(([k, list]) => [k, [...list]])
      ),
      fileTransfers: this.buildFileTransferViews(),
      parlays: Array.from(this.trackedParlays.values()).sort((a, b) => b.createdAtMs - a.createdAtMs),
      parlayFeed: {
        ...this.parlayFeedState,
      },
      supernode: {
        ...this.supernodeState,
      },
    };
  }

  private buildFileTransferViews(): FileTransferView[] {
    const canStreamToDisk = Boolean(window.nullmeshAPI?.isElectron);
    return Array.from(this.fileTransfers.values()).map((ft) => ({
      transferId: ft.transferId,
      direction: ft.direction,
      senderId: ft.senderId,
      senderName: ft.senderName,
      fileName: ft.fileName,
      fileSize: ft.fileSize,
      mimeType: ft.mimeType,
      totalChunks: ft.totalChunks,
      chunkSize: ft.chunkSize,
      caption: ft.caption,
      timestampMs: ft.timestampMs,
      mode: ft.mode,
      status: ft.status,
      bytesTransferred: ft.bytesTransferred,
      speedBytesPerSec: ft.speedBytesPerSec,
      activePeerCount: ft.activeReceivers.size,
      completedPeerCount: ft.completedPeers.size,
      verifiedSha256: ft.verifiedSha256,
      errorMessage: ft.errorMessage,
      savedFileName: ft.savedFileName,
      canReceiveToRam: ft.fileSize <= MAX_RAM_FILE_BYTES,
      canStreamToDisk,
    }));
  }

  private emitFileProgressThrottled(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastFileEmitMs < 150) return;
    this.lastFileEmitMs = now;
    this.emit();
  }

  setSoundboardVolume(volumePct: number): void {
    const clamped = Math.max(0, Math.min(200, Math.round(volumePct)));
    this.soundboardVolumePct = clamped;
    if (clamped > 0) this.soundboardMuted = false;
    this.soundboard.setVolume(this.soundboardVolumePct, this.soundboardMuted, this.audio.isDeafened());
    this.emit();
  }

  setSoundboardMuted(muted: boolean): void {
    this.soundboardMuted = muted;
    this.soundboard.setVolume(this.soundboardVolumePct, this.soundboardMuted, this.audio.isDeafened());
    this.emit();
  }

  private pushStreamOverlayItem(item: StreamOverlayItem): void {
    const existing = this.streamOverlayMap.get(item.broadcasterPeerId) ?? [];
    const next = [...existing.slice(-24), item];
    this.streamOverlayMap.set(item.broadcasterPeerId, next);
    const timer = window.setTimeout(() => {
      this.overlayExpiryTimers.delete(timer);
      const cur = this.streamOverlayMap.get(item.broadcasterPeerId);
      if (!cur) return;
      const filtered = cur.filter((x) => x.id !== item.id);
      if (filtered.length === 0) {
        this.streamOverlayMap.delete(item.broadcasterPeerId);
      } else {
        this.streamOverlayMap.set(item.broadcasterPeerId, filtered);
      }
      this.emit();
    }, 3200);
    this.overlayExpiryTimers.add(timer);
    this.emit();
  }

  private isLocalParlayFeedHost(): boolean {
    return this.parlayFeedState.active && this.parlayFeedState.hostPeerId === this.localPeerId;
  }

  private async broadcastParlayFeedState(): Promise<void> {
    await this.broadcastDataChannel({
      kind: 'parlay-feed-state',
      active: this.parlayFeedState.active,
      hostPeerId: this.parlayFeedState.hostPeerId,
      hostDisplayName: this.parlayFeedState.hostDisplayName,
      games: this.parlayFeedState.games,
      fetchedAtMs: this.parlayFeedState.fetchedAtMs,
    });
  }

  private syncFilteredParlayGamesIfHost(addedSport?: string): void {
    if (!this.isLocalParlayFeedHost()) return;
    const parlaysList = Array.from(this.trackedParlays.values());
    if (parlaysList.length === 0) {
      this.parlayRawGames = [];
      this.parlayFeedState = {
        ...this.parlayFeedState,
        games: [],
        error: null,
      };
      this.emit();
      if (this.connected) {
        void this.broadcastParlayFeedState();
      }
      return;
    }

    const hasSportCached =
      this.parlayRawGames.length > 0 &&
      (!addedSport || this.parlayRawGames.some((g) => g.sport === addedSport));
    if (hasSportCached) {
      this.parlayFeedState = {
        ...this.parlayFeedState,
        games: filterLiveGamesForParlays(this.parlayRawGames, parlaysList),
      };
      this.emit();
      if (this.connected) {
        void this.broadcastParlayFeedState();
      }
    }
    if (!hasSportCached && addedSport) {
      void this.refreshParlayFeedAsHost();
    }
  }

  isLocalSupernodeHost(): boolean {
    return this.supernodeState.active && this.supernodeState.hostPeerId === this.localPeerId;
  }

  private getSupernodeIceServers(): Array<{
    urls: string | string[];
    username?: string;
    credential?: string;
  }> {
    return this.iceServers.map((s) => ({
      urls: s.urls,
      ...(s.username ? { username: s.username } : {}),
      ...(s.credential ? { credential: s.credential } : {}),
    }));
  }

  private sendSupernodeSignal(
    toPeerId: string,
    signal: {
      sessionId: string;
      channel: 'pub' | 'sub';
      signalType: 'offer' | 'answer' | 'ice';
      sdp?: string;
      candidate?: RTCIceCandidateInit | null;
      streams?: SupernodeTrackDescriptor[];
    }
  ): void {
    if (this.isLocalSupernodeHost() && window.nullmeshAPI?.supernodeSignal) {
      void window.nullmeshAPI.supernodeSignal({ fromPeerId: this.localPeerId, signal });
      return;
    }
    const hostId = this.supernodeState.hostPeerId;
    if (!hostId) return;
    const targetId = toPeerId === this.localPeerId ? hostId : toPeerId;
    const hostCtx = this.peerCtx.get(targetId);
    if (!hostCtx) return;
    void this.sendDataChannelMessage(hostCtx, {
      kind: 'supernode-signal',
      sessionId: signal.sessionId,
      channel: signal.channel,
      signalType: signal.signalType,
      sdp: signal.sdp,
      candidate: signal.candidate,
      streams: signal.streams,
    });
  }

  private sendSupernodeWatchUpdate(): void {
    const sessionId = this.supernodeState.sessionId;
    if (!this.supernodeState.active || !sessionId) return;
    const hiddenStreamIds = Array.from(this.hiddenStreamPeers);
    if (this.isLocalSupernodeHost() && window.nullmeshAPI?.supernodeSetWatch) {
      void window.nullmeshAPI.supernodeSetWatch({ peerId: this.localPeerId, hiddenStreamIds });
      return;
    }
    const hostCtx = this.supernodeState.hostPeerId
      ? this.peerCtx.get(this.supernodeState.hostPeerId)
      : null;
    if (hostCtx) {
      void this.sendDataChannelMessage(hostCtx, {
        kind: 'supernode-watch',
        sessionId,
        hiddenStreamIds,
      });
    }
  }

  private clearDirectScreenSenders(): void {
    for (const ctx of this.peerCtx.values()) {
      for (const senderState of ctx.screenSenders.values()) {
        try {
          ctx.pc.removeTrack(senderState.videoSender);
        } catch {
          // ignore
        }
        if (senderState.audioSender) {
          try {
            ctx.pc.removeTrack(senderState.audioSender);
          } catch {
            // ignore
          }
        }
      }
      ctx.screenSenders.clear();
      ctx.remoteScreenStreams.clear();
      ctx.remoteScreenAudioByMediaStreamId.clear();
      for (const oldTrackId of Array.from(ctx.remoteStreamAudioTrackIds)) {
        ctx.remoteStreamAudioTrackIds.delete(oldTrackId);
        const oldTrack = ctx.remoteAudioStream
          .getAudioTracks()
          .find((t) => t.id === oldTrackId);
        if (oldTrack) {
          ctx.remoteAudioStream.removeTrack(oldTrack);
        }
        this.audio.detachRemotePeerTrack(ctx.peerId, oldTrackId);
      }
    }
  }

  private clearSfuRemoteStreams(): void {
    for (const entry of this.sfuRemoteScreenStreams.values()) {
      for (const trackId of entry.audioTrackIds) {
        this.audio.detachRemotePeerTrack(entry.peerId, trackId);
      }
    }
    this.sfuRemoteScreenStreams.clear();
    this.sfuSubTrackMetaByMid.clear();
  }

  private teardownSfuPeerConnections(): void {
    this.clearSfuRemoteStreams();
    this.bandwidth.removePeer('__supernode_pub__');
    this.sfuPubPrevOutboundBytes = 0;
    this.sfuPubPrevStatsMs = 0;
    this.sfuPubSenders.clear();
    this.sfuPubPendingIce.length = 0;
    this.sfuSubPendingIce.length = 0;
    if (this.sfuPubPc) {
      try {
        this.sfuPubPc.close();
      } catch {
        // ignore
      }
      this.sfuPubPc = null;
    }
    if (this.sfuSubPc) {
      try {
        this.sfuSubPc.close();
      } catch {
        // ignore
      }
      this.sfuSubPc = null;
    }
    this.sfuPubChain = Promise.resolve();
    this.sfuSubChain = Promise.resolve();
  }

  private async syncDirectScreenSendersFromCapture(): Promise<void> {
    const captured = this.capture.getScreenStreams();
    if (captured.length === 0) return;
    for (const ctx of this.peerCtx.values()) {
      for (const entry of captured) {
        if (ctx.screenSenders.has(entry.streamId)) continue;
        const videoTrack = entry.stream.getVideoTracks()[0];
        if (!videoTrack) continue;
        const videoSender = ctx.pc.addTransceiver(videoTrack, {
          direction: 'sendonly',
          streams: [entry.stream],
        }).sender;
        this.applyCodecPreferences(videoSender, ctx.pc);
        this.attachSFrameTransform(videoSender, 'encrypt', 'video', ctx.peerId);

        let audioSender: RTCRtpSender | null = null;
        const sysAudio = entry.stream.getAudioTracks()[0];
        if (sysAudio) {
          audioSender = ctx.pc.addTransceiver(sysAudio, {
            direction: 'sendonly',
            streams: [entry.stream],
          }).sender;
          this.attachSFrameTransform(audioSender, 'encrypt', 'audio', ctx.peerId);
        }

        ctx.screenSenders.set(entry.streamId, {
          streamId: entry.streamId,
          mediaStreamId: entry.stream.id,
          videoSender,
          audioSender,
          lastAppliedEncoding: null,
        });
      }
      await this.applySenderBitrateForPeer(ctx.peerId);
    }
  }

  private async syncSfuPublisherTracks(forceRenegotiate = false): Promise<void> {
    const activeSessionId = this.supernodeState.sessionId;
    if (!this.supernodeState.active || !activeSessionId) return;

    this.sfuPubChain = this.sfuPubChain
      .then(async () => {
        if (!this.supernodeState.active || this.supernodeState.sessionId !== activeSessionId) {
          return;
        }
        const captured = this.capture.getScreenStreams();
        if (captured.length === 0 && (!this.sfuPubPc || this.sfuPubSenders.size === 0)) {
          return;
        }

        if (!this.sfuPubPc) {
          const pc = new RTCPeerConnection({ iceServers: this.iceServers });
          pc.onicecandidate = (ev) => {
            if (ev.candidate && this.supernodeState.sessionId === activeSessionId) {
              this.sendSupernodeSignal(this.supernodeState.hostPeerId ?? this.localPeerId, {
                sessionId: activeSessionId,
                channel: 'pub',
                signalType: 'ice',
                candidate: ev.candidate.toJSON(),
              });
            }
          };
          pc.onconnectionstatechange = () => {
            this.diagLog.log('webrtc', `Supernode pub PC state: ${pc.connectionState}`);
          };
          this.sfuPubPc = pc;
        }

        const pc = this.sfuPubPc;
        const desiredIds = new Set(captured.map((c) => c.streamId));
        let structureChanged = forceRenegotiate;

        for (const [streamId, existing] of Array.from(this.sfuPubSenders.entries())) {
          if (!desiredIds.has(streamId)) {
            try {
              pc.removeTrack(existing.videoSender);
            } catch {
              // ignore
            }
            if (existing.audioSender) {
              try {
                pc.removeTrack(existing.audioSender);
              } catch {
                // ignore
              }
            }
            this.sfuPubSenders.delete(streamId);
            structureChanged = true;
          }
        }

        for (const entry of captured) {
          const videoTrack = entry.stream.getVideoTracks()[0];
          const sysAudio = entry.stream.getAudioTracks()[0];
          let senderState = this.sfuPubSenders.get(entry.streamId);

          if (!senderState && videoTrack) {
            const videoSender = pc.addTransceiver(videoTrack, {
              direction: 'sendonly',
              streams: [entry.stream],
            }).sender;
            this.applyCodecPreferences(videoSender, pc);
            this.attachSFrameTransform(
              videoSender,
              'encrypt',
              'video',
              this.supernodeState.hostPeerId ?? this.localPeerId
            );

            let audioSender: RTCRtpSender | null = null;
            if (sysAudio) {
              audioSender = pc.addTransceiver(sysAudio, {
                direction: 'sendonly',
                streams: [entry.stream],
              }).sender;
              this.attachSFrameTransform(
                audioSender,
                'encrypt',
                'audio',
                this.supernodeState.hostPeerId ?? this.localPeerId
              );
            }

            senderState = {
              streamId: entry.streamId,
              mediaStreamId: entry.stream.id,
              videoSender,
              audioSender,
              lastAppliedEncoding: null,
            };
            this.sfuPubSenders.set(entry.streamId, senderState);
            structureChanged = true;
          } else if (senderState && videoTrack) {
            if (senderState.videoSender.track !== videoTrack) {
              await senderState.videoSender.replaceTrack(videoTrack);
            }
            if (sysAudio) {
              if (senderState.audioSender) {
                if (senderState.audioSender.track !== sysAudio) {
                  await senderState.audioSender.replaceTrack(sysAudio);
                }
              } else {
                senderState.audioSender = pc.addTransceiver(sysAudio, {
                  direction: 'sendonly',
                  streams: [entry.stream],
                }).sender;
                this.attachSFrameTransform(
                  senderState.audioSender,
                  'encrypt',
                  'audio',
                  this.supernodeState.hostPeerId ?? this.localPeerId
                );
                structureChanged = true;
              }
            } else if (senderState.audioSender) {
              try {
                pc.removeTrack(senderState.audioSender);
              } catch {
                // ignore
              }
              senderState.audioSender = null;
              structureChanged = true;
            }
          }
        }

        await this.applySupernodePubBitrates();

        if (!structureChanged) return;

        const rawOffer = await pc.createOffer();
        const mungedSdp = this.mungeSdp(rawOffer.sdp ?? '', true);
        await pc.setLocalDescription({ type: 'offer', sdp: mungedSdp });

        const transceivers = pc.getTransceivers();
        const descriptors: SupernodeTrackDescriptor[] = [];
        for (const entry of captured) {
          const s = this.sfuPubSenders.get(entry.streamId);
          if (!s) continue;
          const vTr = transceivers.find((t) => t.sender === s.videoSender);
          const aTr = s.audioSender
            ? transceivers.find((t) => t.sender === s.audioSender)
            : undefined;
          descriptors.push({
            streamId: entry.streamId,
            mediaStreamId: entry.stream.id,
            broadcasterPeerId: this.localPeerId,
            label: entry.label,
            ...(vTr?.mid ? { videoMid: vTr.mid } : {}),
            ...(aTr?.mid ? { audioMid: aTr.mid } : {}),
          });
        }

        this.sendSupernodeSignal(this.supernodeState.hostPeerId ?? this.localPeerId, {
          sessionId: activeSessionId,
          channel: 'pub',
          signalType: 'offer',
          sdp: pc.localDescription?.sdp ?? mungedSdp,
          streams: descriptors,
        });
      })
      .catch((err) => {
        this.diagLog.log('error', 'Supernode pub sync failed', {
          message: err instanceof Error ? err.message : String(err),
        });
      });
    await this.sfuPubChain;
  }

  private async applySupernodePubBitrates(): Promise<void> {
    if (!this.sfuPubPc || this.sfuPubSenders.size === 0) return;
    const streamDivisor = Math.max(1, this.sfuPubSenders.size);
    const target = this.bandwidth.computePeerEncodingParams('__supernode_pub__', 1);
    const captured = this.capture.getScreenStreams();

    for (const senderState of this.sfuPubSenders.values()) {
      try {
        const streamEntry = captured.find((s) => s.streamId === senderState.streamId);
        const streamPresetId = streamEntry?.presetId ?? this.screenPresetId;
        const trackSettings = senderState.videoSender.track?.getSettings?.();
        const smartBps = computeSmartStreamBitrateBps(
          Math.round(target.maxBitrateBps / streamDivisor),
          VIDEO_PRESETS[streamPresetId],
          trackSettings?.width,
          trackSettings?.height,
          this.preferredCodec
        );
        const perStreamBitrate = Math.max(250_000, smartBps);
        const prev = senderState.lastAppliedEncoding;
        if (
          prev &&
          prev.active &&
          prev.maxFramerate === target.maxFramerate &&
          prev.scaleResolutionDownBy === target.scaleResolutionDownBy &&
          Math.abs(prev.maxBitrate - perStreamBitrate) < prev.maxBitrate * 0.05
        ) {
          continue;
        }
        const params = senderState.videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0]!.active = true;
        params.encodings[0]!.maxBitrate = perStreamBitrate;
        params.encodings[0]!.maxFramerate = target.maxFramerate;
        params.encodings[0]!.scaleResolutionDownBy = target.scaleResolutionDownBy;
        await senderState.videoSender.setParameters(params);
        senderState.lastAppliedEncoding = {
          maxBitrate: perStreamBitrate,
          maxFramerate: target.maxFramerate,
          scaleResolutionDownBy: target.scaleResolutionDownBy,
          active: true,
        };
      } catch {
        // Ignore transient parameter error
      }
    }
  }

  private async handleIncomingSupernodeSignal(signal: {
    sessionId: string;
    channel: 'pub' | 'sub';
    signalType: 'offer' | 'answer' | 'ice';
    sdp?: string;
    candidate?: RTCIceCandidateInit | null;
    streams?: SupernodeTrackDescriptor[];
  }): Promise<void> {
    if (!this.supernodeState.active || signal.sessionId !== this.supernodeState.sessionId) {
      return;
    }

    if (signal.channel === 'pub') {
      this.sfuPubChain = this.sfuPubChain
        .then(async () => {
          const pc = this.sfuPubPc;
          if (!pc || this.supernodeState.sessionId !== signal.sessionId) return;
          if (signal.signalType === 'answer' && signal.sdp) {
            await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
            const queued = this.sfuPubPendingIce.splice(0, this.sfuPubPendingIce.length);
            for (const cand of queued) {
              await pc.addIceCandidate(cand).catch(() => {});
            }
          } else if (signal.signalType === 'ice' && signal.candidate?.candidate) {
            if (!pc.remoteDescription) {
              this.sfuPubPendingIce.push(signal.candidate);
            } else {
              await pc.addIceCandidate(signal.candidate).catch(() => {});
            }
          }
        })
        .catch(() => {});
      await this.sfuPubChain;
      return;
    }

    if (signal.channel === 'sub') {
      this.sfuSubChain = this.sfuSubChain
        .then(async () => {
          if (!this.supernodeState.active || this.supernodeState.sessionId !== signal.sessionId) {
            return;
          }
          if (!this.sfuSubPc) {
            const pc = new RTCPeerConnection({ iceServers: this.iceServers });
            pc.onicecandidate = (ev) => {
              if (ev.candidate && this.supernodeState.sessionId === signal.sessionId) {
                this.sendSupernodeSignal(this.supernodeState.hostPeerId ?? this.localPeerId, {
                  sessionId: signal.sessionId,
                  channel: 'sub',
                  signalType: 'ice',
                  candidate: ev.candidate.toJSON(),
                });
              }
            };
            pc.ontrack = (ev) => {
              const mid = ev.transceiver.mid ?? '';
              const meta = this.sfuSubTrackMetaByMid.get(mid);
              if (!meta) return;
              const kind = ev.track.kind === 'audio' ? 'audio' : 'video';
              this.attachSFrameTransform(ev.receiver, 'decrypt', kind, meta.broadcasterPeerId);

              let entry = this.sfuRemoteScreenStreams.get(meta.streamId);
              if (!entry) {
                entry = {
                  streamId: meta.streamId,
                  mediaStreamId: meta.mediaStreamId,
                  peerId: meta.broadcasterPeerId,
                  label: meta.label,
                  stream: new MediaStream(),
                  audioTrackIds: new Set<string>(),
                };
                this.sfuRemoteScreenStreams.set(meta.streamId, entry);
              }

              if (kind === 'video') {
                entry.stream = new MediaStream([ev.track]);
                ev.track.onended = () => {
                  const cur = this.sfuRemoteScreenStreams.get(meta.streamId);
                  if (cur && cur.stream.getVideoTracks().some((t) => t.id === ev.track.id)) {
                    const remaining = cur.stream
                      .getVideoTracks()
                      .filter((t) => t.id !== ev.track.id && t.readyState === 'live');
                    cur.stream = new MediaStream(remaining);
                    if (remaining.length === 0 && cur.audioTrackIds.size === 0) {
                      this.sfuRemoteScreenStreams.delete(meta.streamId);
                    }
                    this.emit();
                  }
                };
              } else {
                entry.audioTrackIds.add(ev.track.id);
                const vol = this.getEffectiveStreamVolume(meta.streamId, meta.broadcasterPeerId);
                this.audio.attachRemotePeerTrack(
                  meta.broadcasterPeerId,
                  ev.track,
                  vol,
                  'stream',
                  meta.streamId
                );
                ev.track.onended = () => {
                  const cur = this.sfuRemoteScreenStreams.get(meta.streamId);
                  if (cur) {
                    cur.audioTrackIds.delete(ev.track.id);
                    if (cur.stream.getVideoTracks().length === 0 && cur.audioTrackIds.size === 0) {
                      this.sfuRemoteScreenStreams.delete(meta.streamId);
                    }
                  }
                  this.audio.detachRemotePeerTrack(meta.broadcasterPeerId, ev.track.id);
                  this.emit();
                };
              }
              this.emit();
            };
            this.sfuSubPc = pc;
          }

          const pc = this.sfuSubPc;
          if (signal.signalType === 'offer' && signal.sdp) {
            const incomingStreams = signal.streams ?? [];
            const incomingIds = new Set(incomingStreams.map((s) => s.streamId));
            for (const [streamId, oldEntry] of Array.from(this.sfuRemoteScreenStreams.entries())) {
              if (!incomingIds.has(streamId)) {
                for (const tid of oldEntry.audioTrackIds) {
                  this.audio.detachRemotePeerTrack(oldEntry.peerId, tid);
                }
                this.sfuRemoteScreenStreams.delete(streamId);
              }
            }
            this.sfuSubTrackMetaByMid.clear();
            for (const s of incomingStreams) {
              if (s.videoMid) {
                this.sfuSubTrackMetaByMid.set(s.videoMid, {
                  broadcasterPeerId: s.broadcasterPeerId,
                  streamId: s.streamId,
                  mediaStreamId: s.mediaStreamId,
                  label: s.label,
                  kind: 'video',
                });
              }
              if (s.audioMid) {
                this.sfuSubTrackMetaByMid.set(s.audioMid, {
                  broadcasterPeerId: s.broadcasterPeerId,
                  streamId: s.streamId,
                  mediaStreamId: s.mediaStreamId,
                  label: s.label,
                  kind: 'audio',
                });
              }
            }

            await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
            const queued = this.sfuSubPendingIce.splice(0, this.sfuSubPendingIce.length);
            for (const cand of queued) {
              await pc.addIceCandidate(cand).catch(() => {});
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            this.sendSupernodeSignal(this.supernodeState.hostPeerId ?? this.localPeerId, {
              sessionId: signal.sessionId,
              channel: 'sub',
              signalType: 'answer',
              sdp: pc.localDescription?.sdp ?? answer.sdp,
            });
            this.emit();
          } else if (signal.signalType === 'ice' && signal.candidate?.candidate) {
            if (!pc.remoteDescription) {
              this.sfuSubPendingIce.push(signal.candidate);
            } else {
              await pc.addIceCandidate(signal.candidate).catch(() => {});
            }
          }
        })
        .catch((err) => {
          this.diagLog.log('error', 'Supernode sub signal failed', {
            message: err instanceof Error ? err.message : String(err),
          });
        });
      await this.sfuSubChain;
    }
  }

  async startSupernode(): Promise<{ ok: boolean; error?: string }> {
    if (!window.nullmeshAPI?.startSupernode) {
      return { ok: false, error: 'Hybrid Supernode requires the NullMesh desktop app.' };
    }
    if (this.supernodeState.active && !this.isLocalSupernodeHost()) {
      return {
        ok: false,
        error: `${this.supernodeState.hostDisplayName ?? 'Another peer'} is already hosting Supernode.`,
      };
    }
    if (this.isLocalSupernodeHost()) {
      return { ok: true };
    }

    const sessionId = randomId('sn');
    this.unsubscribeSupernodeSignal?.();
    this.unsubscribeSupernodeSignal = window.nullmeshAPI.onSupernodeOutSignal((payload) => {
      if (!this.isLocalSupernodeHost() || payload.signal.sessionId !== sessionId) return;
      if (payload.toPeerId === this.localPeerId) {
        void this.handleIncomingSupernodeSignal(payload.signal);
        return;
      }
      const targetCtx = this.peerCtx.get(payload.toPeerId);
      if (targetCtx) {
        void this.sendDataChannelMessage(targetCtx, {
          kind: 'supernode-signal',
          sessionId: payload.signal.sessionId,
          channel: payload.signal.channel,
          signalType: payload.signal.signalType,
          sdp: payload.signal.sdp,
          candidate: payload.signal.candidate,
          streams: payload.signal.streams,
        });
      }
    });

    await window.nullmeshAPI.startSupernode({
      sessionId,
      hostPeerId: this.localPeerId,
      iceServers: this.getSupernodeIceServers(),
    });

    this.supernodeState = {
      active: true,
      hostPeerId: this.localPeerId,
      hostDisplayName: this.displayName,
      sessionId,
      relayedStreams: 0,
      connectedSubscribers: 0,
      relayOutboundKbps: 0,
      error: null,
    };

    this.clearDirectScreenSenders();

    if (this.connected) {
      await this.broadcastDataChannel({
        kind: 'supernode-state',
        active: true,
        hostPeerId: this.localPeerId,
        hostDisplayName: this.displayName,
        sessionId,
      });
    }

    await window.nullmeshAPI.supernodeEnsureSubscriber(this.localPeerId);
    for (const peerId of this.peerCtx.keys()) {
      await window.nullmeshAPI.supernodeEnsureSubscriber(peerId);
    }

    await this.syncSfuPublisherTracks(true);
    this.sendSupernodeWatchUpdate();
    this.diagLog.log('webrtc', 'Started Hybrid Supernode SFU host', { sessionId });
    this.emit();
    return { ok: true };
  }

  private async handleSupernodeEnded(systemNotice?: string): Promise<void> {
    if (!this.supernodeState.active) return;
    if (this.unsubscribeSupernodeSignal) {
      this.unsubscribeSupernodeSignal();
      this.unsubscribeSupernodeSignal = null;
    }
    this.teardownSfuPeerConnections();
    this.supernodeState = {
      active: false,
      hostPeerId: null,
      hostDisplayName: null,
      sessionId: null,
      relayedStreams: 0,
      connectedSubscribers: 0,
      relayOutboundKbps: 0,
      error: null,
    };
    await this.syncDirectScreenSendersFromCapture();
    if (systemNotice) {
      this.diagLog.log('webrtc', systemNotice);
    }
    this.emit();
  }

  async stopSupernode(broadcast = true): Promise<void> {
    const wasLocal = this.isLocalSupernodeHost();
    if (this.unsubscribeSupernodeSignal) {
      this.unsubscribeSupernodeSignal();
      this.unsubscribeSupernodeSignal = null;
    }
    if (wasLocal && window.nullmeshAPI?.stopSupernode) {
      await window.nullmeshAPI.stopSupernode().catch(() => {});
    }
    this.teardownSfuPeerConnections();
    this.supernodeState = {
      active: false,
      hostPeerId: null,
      hostDisplayName: null,
      sessionId: null,
      relayedStreams: 0,
      connectedSubscribers: 0,
      relayOutboundKbps: 0,
      error: null,
    };
    if (broadcast && this.connected) {
      await this.broadcastDataChannel({
        kind: 'supernode-state',
        active: false,
        hostPeerId: null,
        hostDisplayName: null,
        sessionId: null,
      });
    }
    await this.syncDirectScreenSendersFromCapture();
    this.emit();
  }

  async startParlayFeedHost(): Promise<{ ok: boolean; error?: string }> {
    if (!window.nullmeshAPI?.fetchLiveSports) {
      return { ok: false, error: 'Live sports feed requires the NullMesh desktop app.' };
    }
    if (this.parlayFeedState.active && !this.isLocalParlayFeedHost()) {
      return {
        ok: false,
        error: `${this.parlayFeedState.hostDisplayName ?? 'Another peer'} is already hosting the live score feed.`,
      };
    }
    if (this.isLocalParlayFeedHost()) {
      return { ok: true };
    }

    if (this.parlayFeedTimer !== null) {
      clearInterval(this.parlayFeedTimer);
      this.parlayFeedTimer = null;
    }

    this.parlayFeedState = {
      active: true,
      hostPeerId: this.localPeerId,
      hostDisplayName: this.displayName,
      games: this.parlayFeedState.games,
      fetchedAtMs: this.parlayFeedState.fetchedAtMs,
      refreshing: false,
      error: null,
    };

    this.parlayFeedTimer = window.setInterval(() => {
      void this.refreshParlayFeedAsHost();
    }, 20_000);

    this.emit();
    if (this.connected) {
      await this.broadcastParlayFeedState();
    }
    void this.refreshParlayFeedAsHost();
    return { ok: true };
  }

  async stopParlayFeedHost(broadcast = true): Promise<void> {
    if (this.parlayFeedTimer !== null) {
      clearInterval(this.parlayFeedTimer);
      this.parlayFeedTimer = null;
    }
    this.parlayFeedFetchInFlight = false;
    this.parlayRawGames = [];
    this.parlayFeedState = {
      active: false,
      hostPeerId: null,
      hostDisplayName: null,
      games: [],
      fetchedAtMs: null,
      refreshing: false,
      error: null,
    };
    if (broadcast && this.connected) {
      await this.broadcastParlayFeedState();
    }
    this.emit();
  }

  async requestParlayFeedRefresh(): Promise<void> {
    if (this.isLocalParlayFeedHost()) {
      await this.refreshParlayFeedAsHost();
      return;
    }
    if (this.parlayFeedState.active && this.parlayFeedState.hostPeerId) {
      const hostCtx = this.peerCtx.get(this.parlayFeedState.hostPeerId);
      if (hostCtx) {
        await this.sendDataChannelMessage(hostCtx, { kind: 'parlay-feed-refresh-req' });
      }
    }
  }

  private async refreshParlayFeedAsHost(): Promise<void> {
    if (
      !this.isLocalParlayFeedHost() ||
      this.parlayFeedFetchInFlight ||
      !window.nullmeshAPI?.fetchLiveSports
    ) {
      return;
    }
    const parlaysList = Array.from(this.trackedParlays.values());
    if (parlaysList.length === 0) {
      this.parlayRawGames = [];
      this.parlayFeedState = {
        ...this.parlayFeedState,
        games: [],
        error: null,
      };
      this.emit();
      if (this.connected) {
        await this.broadcastParlayFeedState();
      }
      return;
    }

    const sportsSet = new Set<TrackedParlay['sport']>();
    for (const p of parlaysList) {
      sportsSet.add(p.sport);
      for (const leg of p.legs) sportsSet.add(leg.sport);
    }
    const activeSports = Array.from(sportsSet).sort();

    this.parlayFeedFetchInFlight = true;
    this.parlayFeedState = {
      ...this.parlayFeedState,
      refreshing: true,
      error: null,
    };
    this.emit();

    try {
      const res = await window.nullmeshAPI.fetchLiveSports(activeSports);
      if (!this.isLocalParlayFeedHost()) return;
      this.parlayRawGames = res.games;
      const filtered = filterLiveGamesForParlays(res.games, Array.from(this.trackedParlays.values()));
      this.parlayFeedState = {
        active: true,
        hostPeerId: this.localPeerId,
        hostDisplayName: this.displayName,
        games: filtered,
        fetchedAtMs: res.fetchedAtMs,
        refreshing: false,
        error: res.errors.length > 0 ? res.errors.join(' · ') : null,
      };
      if (this.connected) {
        await this.broadcastParlayFeedState();
      }
      this.emit();
    } catch (err) {
      if (!this.isLocalParlayFeedHost()) return;
      this.parlayFeedState = {
        ...this.parlayFeedState,
        refreshing: false,
        error: err instanceof Error ? err.message : 'Scoreboard refresh failed',
      };
      this.emit();
    } finally {
      this.parlayFeedFetchInFlight = false;
    }
  }

  async upsertParlay(parlay: TrackedParlay): Promise<void> {
    this.trackedParlays.set(parlay.id, parlay);
    this.emit();
    if (this.connected) {
      await this.broadcastDataChannel({ kind: 'parlay-upsert', parlay });
    }
    this.syncFilteredParlayGamesIfHost(parlay.sport);
  }

  async removeParlay(parlayId: string): Promise<void> {
    const existing = this.trackedParlays.get(parlayId);
    if (!existing) return;
    this.trackedParlays.delete(parlayId);
    this.emit();
    if (this.connected) {
      await this.broadcastDataChannel({ kind: 'parlay-remove', parlayId });
    }
    this.syncFilteredParlayGamesIfHost();
  }

  async sendStreamOverlay(
    broadcasterPeerId: string,
    overlayType: 'ping' | 'stroke',
    points: Array<{ x: number; y: number }>
  ): Promise<void> {
    if (!this.connected || points.length === 0) return;
    const clamped = points.slice(0, 140).map((pt) => ({
      x: Math.max(0, Math.min(1, Number(pt.x.toFixed(4)))),
      y: Math.max(0, Math.min(1, Number(pt.y.toFixed(4)))),
    }));
    const color = peerOverlayColor(this.localPeerId);
    const timestampMs = Date.now();
    this.pushStreamOverlayItem({
      id: randomId('ov'),
      broadcasterPeerId,
      senderId: this.localPeerId,
      senderName: this.displayName,
      overlayType,
      color,
      points: clamped,
      timestampMs,
    });
    await this.broadcastDataChannel({
      kind: 'stream-overlay',
      broadcasterPeerId,
      overlayType,
      color,
      points: clamped,
      timestampMs,
    });
  }

  async playSoundboardClip(clip: { id: string; name: string; dataUrl?: string }): Promise<void> {
    this.soundboard.setVolume(this.soundboardVolumePct, this.soundboardMuted, this.audio.isDeafened());
    const dataUrl = clip.dataUrl ?? this.remoteSoundboardCache.get(clip.id);
    const playRes = await this.soundboard.play(clip.id, dataUrl);
    if (!playRes.ok) {
      this.diagLog.log('audio', `Soundboard clip failed: ${clip.name}`, {
        clipId: clip.id,
        error: playRes.error ?? 'Unknown error',
      });
    }
    if (!this.connected) return;

    const timestampMs = Date.now();
    this.lastSoundboardNotice = {
      clipName: clip.name,
      senderName: this.displayName,
      timestampMs,
    };
    this.emit();

    if (clip.id.startsWith('builtin:') || !dataUrl) {
      await this.broadcastDataChannel({
        kind: 'soundboard-play',
        clipId: clip.id,
        name: clip.name,
        timestampMs,
      });
      return;
    }

    const chunkSize = 32_000;
    const totalChunks = Math.max(1, Math.ceil(dataUrl.length / chunkSize));
    for (const ctx of this.peerCtx.values()) {
      if (!ctx.dc || ctx.dc.readyState !== 'open' || !ctx.pairwiseKey) continue;
      let sentSet = this.sentSoundboardByPeer.get(ctx.peerId);
      if (!sentSet) {
        sentSet = new Set<string>();
        this.sentSoundboardByPeer.set(ctx.peerId, sentSet);
      }
      if (sentSet.has(clip.id)) {
        await this.sendDataChannelMessage(ctx, {
          kind: 'soundboard-play',
          clipId: clip.id,
          name: clip.name,
          timestampMs,
        });
        continue;
      }
      sentSet.add(clip.id);
      for (let i = 0; i < totalChunks; i++) {
        await this.sendDataChannelMessage(ctx, {
          kind: 'soundboard-chunk',
          clipId: clip.id,
          name: clip.name,
          chunkIndex: i,
          totalChunks,
          data: dataUrl.slice(i * chunkSize, (i + 1) * chunkSize),
          timestampMs,
        });
      }
    }
  }

  private playSoundCue(cue: SoundCueType, alwaysPlay = false): void {
    if (!this.connected) return;
    if (this.audio.isDeafened() && !alwaysPlay) return;
    this.soundCues.play(cue);
  }

  setSoundCuesEnabled(enabled: boolean): void {
    this.soundCues.setEnabled(enabled);
    this.emit();
  }

  getPermanentPassphraseForCopy(): string | null {
    return this.isGuestSession ? null : this.permanentPassphrase;
  }

  getResumeRoomPayload(extra?: {
    chatOpen?: boolean;
    voiceHudOpen?: boolean;
    voiceHudSpeakersOnly?: boolean;
    inputDeviceLabel?: string;
    outputDeviceLabel?: string;
  }): ResumeRoomPayload | null {
    if (!this.connected) return null;
    const audioCfg = this.audio.getConfig();

    const rawMsgs = this.chatStore
      .listMessages()
      .filter((m) => !m.system && !m.imageDataUrl && Boolean(m.text?.trim()));
    const recentMessages: NonNullable<ResumeRoomPayload['recentMessages']> = [];
    let totalChars = 0;
    for (let i = rawMsgs.length - 1; i >= 0 && recentMessages.length < 25; i--) {
      const m = rawMsgs[i]!;
      const len = m.text.length;
      if (totalChars + len > 4000) break;
      totalChars += len;
      recentMessages.unshift({
        id: m.id,
        senderId: m.senderId,
        senderName: m.senderName,
        text: m.text,
        timestampMs: m.timestampMs,
        ...(m.channel ? { channel: m.channel } : {}),
      });
    }

    const resumeScreenShare =
      this.slotGuard.isHoldingSlot(this.localPeerId) && this.activeScreenShareOptions
        ? { ...this.activeScreenShareOptions }
        : undefined;
    const resumeCamera = Boolean(this.capture.getCameraStream());
    const resumeMusicBot = this.isLocalMusicBotHost()
      ? {
          trackUrls: [
            ...(this.musicBotState.nowPlaying ? [this.musicBotState.nowPlaying.url] : []),
            ...this.musicBotState.queue.map((t) => t.url),
          ].slice(0, 10),
        }
      : undefined;

    const resolvedInputLabel =
      extra?.inputDeviceLabel?.trim() || this.audio.getLocalTrack()?.label || undefined;
    const resolvedOutputLabel = extra?.outputDeviceLabel?.trim() || undefined;

    const common: Omit<ResumeRoomPayload, 'roomMode'> = {
      displayName: this.displayName,
      muted: this.audio.isEffectivelyMuted(),
      deafened: this.audio.isDeafened(),
      inputDeviceId: audioCfg.inputDeviceId,
      ...(resolvedInputLabel ? { inputDeviceLabel: resolvedInputLabel } : {}),
      outputDeviceId: audioCfg.outputDeviceId,
      ...(resolvedOutputLabel ? { outputDeviceLabel: resolvedOutputLabel } : {}),
      preferredCodec: this.preferredCodec,
      screenPresetId: this.screenPresetId,
      audioProfileId: this.audioProfileId,
      maxScreenSlots: this.slotGuard.limit,
      uplinkCapKbps: this.bandwidth.getSummary().uplinkCapKbps,
      noiseSuppression: audioCfg.noiseSuppression,
      voiceIsolation: audioCfg.voiceIsolation,
      smartNoiseGate: audioCfg.smartNoiseGate,
      echoCancellation: audioCfg.echoCancellation,
      autoGainControl: audioCfg.autoGainControl,
      voiceCompressorEnabled: audioCfg.voiceCompressorEnabled,
      transmissionMode: audioCfg.transmissionMode,
      vadThresholdDb: audioCfg.vadThresholdDb,
      ...(resumeScreenShare ? { resumeScreenShare } : {}),
      ...(resumeCamera ? { resumeCamera: true } : {}),
      ...(resumeMusicBot ? { resumeMusicBot } : {}),
      ...(extra?.chatOpen !== undefined ? { chatOpen: extra.chatOpen } : {}),
      ...(extra?.voiceHudOpen !== undefined ? { voiceHudOpen: extra.voiceHudOpen } : {}),
      ...(extra?.voiceHudSpeakersOnly !== undefined
        ? { voiceHudSpeakersOnly: extra.voiceHudSpeakersOnly }
        : {}),
      ...(recentMessages.length > 0 ? { recentMessages } : {}),
    };
    if (this.roomMode === 'permanent') {
      if (this.isGuestSession || !this.permanentPassphrase) {
        return null;
      }
      return {
        roomMode: 'permanent',
        permanentRoomName: this.permanentRoomName || 'Permanent Room',
        permanentPassphrase: this.permanentPassphrase,
        ...(this.permanentTotpSecret ? { permanentTotpSecret: this.permanentTotpSecret } : {}),
        permanentRelays: [...this.activePermanentRelays],
        ...common,
      };
    }
    if (this.hostedEmbeddedSignaling || !this.inviteUri) {
      return null;
    }
    return {
      roomMode: 'ephemeral',
      inviteUri: this.inviteUri,
      ...common,
    };
  }

  restoreLocalChatMessages(messages: NonNullable<ResumeRoomPayload['recentMessages']>): void {
    for (const m of messages) {
      this.chatStore.push({
        id: m.id,
        senderId: m.senderId,
        senderName: m.senderName,
        text: m.text,
        timestampMs: m.timestampMs,
        channel: m.channel ?? 'chat',
      });
    }
    this.emit();
  }

  async createPermanentGuestPass(
    ttlMs = DEFAULT_GUEST_PASS_TTL_MS
  ): Promise<{ uri: string; expiresAtMs: number } | null> {
    if (this.roomMode !== 'permanent' || this.isGuestSession || !this.roomSecret) {
      return null;
    }
    const { uri, pass } = await createPermanentGuestPassUri({
      roomSecret: this.roomSecret,
      roomName: this.permanentRoomName || 'Permanent Room',
      ttlMs,
      relays: this.activePermanentRelays,
    });
    this.chatStore.push({
      id: randomId('sys'),
      senderId: 'system',
      senderName: 'NullMesh',
      channel: 'chat',
      text: '1-Time Guest Pass copied — valid 15 min to join for a single session (does not share your room key).',
      system: true,
    });
    this.diagLog.log('signaling', 'Created 1-time guest pass', {
      passId: pass.id,
      expiresAtMs: pass.exp,
    });
    this.emit();
    return { uri, expiresAtMs: pass.exp };
  }

  async createOrJoinRoom(config: JoinRoomConfig): Promise<void> {
    await this.leaveRoom();

    this.intentionalLeave = false;
    this.joining = true;
    this.signalingState = 'connecting';
    this.reconnectAttempt = 0;
    this.error = null;
    if (typeof window !== 'undefined') {
      this.onlineHandler = () => {
        if (this.connected && this.signalingState === 'reconnecting') {
          void this.reconnectNow();
        }
      };
      window.addEventListener('online', this.onlineHandler);
    }
    this.localPeerId = randomId('nm');
    this.displayName =
      config.displayName.trim() || `Peer-${this.localPeerId.slice(-4).toUpperCase()}`;
    this.signalingUrl = config.signalingUrl.trim();
    this.iceServers = config.iceServers;
    this.preferredCodec = config.preferredCodec ?? (await detectDefaultVideoCodec());
    this.screenPresetId = config.screenPresetId ?? '1440p60-high';
    this.audioProfileId = config.audioProfileId ?? 'voice-clean';
    this.slotGuard.setMaxSlots(config.maxScreenSlots ?? 2);
    this.bandwidth.setUplinkCapKbps(config.uplinkCapKbps ?? 25000);
    this.bandwidth.setSourcePreset(this.screenPresetId);
    this.emit();

    try {
      const rawGuestUri =
        config.guestPassUri?.trim() ||
        (config.inviteInput && isGuestPassUri(config.inviteInput) ? config.inviteInput.trim() : '');
      const isGuestJoin = rawGuestUri.length > 0;
      const isPermanent = config.roomMode === 'permanent' || isGuestJoin;
      const isCreatingRoom =
        !isPermanent && (!config.inviteInput || config.inviteInput.trim().length === 0);
      let tunnelWarning: string | null = null;
      let parsedGuestPass: ReturnType<typeof parsePermanentGuestPassUri> | null = null;

      if (isGuestJoin) {
        parsedGuestPass = parsePermanentGuestPassUri(rawGuestUri);
        if (Date.now() > parsedGuestPass.exp) {
          throw new Error(
            'This 1-time Guest Pass has expired. Ask someone in the room for a fresh pass.'
          );
        }
        this.roomMode = 'permanent';
        this.isGuestSession = true;
        this.permanentRoomName = parsedGuestPass.n || 'Guest Room';
        this.permanentPassphrase = null;
        this.permanentTotpSecret = null;
        this.roomSecret = null;
        this.signalingKey = null;
        this.rendezvousToken = parsedGuestPass.id;
        this.inviteUri = '';
        this.publicSignalingUrl = null;
      } else if (isPermanent) {
        const passphrase = config.permanentPassphrase?.trim() ?? '';
        const totpSecret = config.permanentTotpSecret?.trim() || undefined;
        this.roomMode = 'permanent';
        this.isGuestSession = false;
        this.permanentRoomName = config.permanentRoomName?.trim() || 'Permanent Room';
        this.permanentPassphrase = passphrase;
        this.permanentTotpSecret = totpSecret ?? null;
        this.roomSecret = await deriveSecretFromPassphrase(passphrase, totpSecret);
        this.rendezvousToken = await deriveRendezvousToken(this.roomSecret);
        this.inviteUri = '';
        this.publicSignalingUrl = null;
      } else if (!isCreatingRoom) {
        this.roomMode = 'ephemeral';
        this.isGuestSession = false;
        const parsed = parseRoomInviteDetails(config.inviteInput!);
        this.roomSecret = parsed.secret;
        this.rendezvousToken = await deriveRendezvousToken(this.roomSecret);
        if (parsed.signalingUrl) {
          this.signalingUrl = parsed.signalingUrl;
        }
        this.publicSignalingUrl = parsed.signalingUrl;
        this.inviteUri = formatRoomInviteUri(this.roomSecret, this.signalingUrl);
      } else {
        this.roomMode = 'ephemeral';
        this.isGuestSession = false;
        const created = await generateRoomInvite(this.signalingUrl);
        this.roomSecret = created.secret;
        this.rendezvousToken = created.rendezvousToken;
        this.inviteUri = created.uri;
      }

      if (this.roomSecret) {
        this.registry.registerBuffer(this.roomSecret);
        this.signalingKey = await deriveRoomSignalingKey(this.roomSecret);
      }
      this.identity = await EphemeralIdentity.create();
      this.room = new RoomController(this.localPeerId, MAX_ROOM_PEERS);

      this.initSFrameWorker();
      if (!isGuestJoin) {
        await this.syncSFrameEpoch(this.room.currentEpoch, false);
      }

      this.diagLog.log(
        'lifecycle',
        isPermanent ? 'Joining permanent room' : isCreatingRoom ? 'Creating room' : 'Joining room',
        {
          roomMode: this.roomMode,
          localPeerId: this.localPeerId,
          displayName: this.displayName,
          preferredCodec: this.preferredCodec,
          audioProfileId: this.audioProfileId,
          inputDeviceId: config.inputDeviceId || 'default',
          outputDeviceId: config.outputDeviceId || 'default',
          sframeMode: this.sframeStats.mode,
        }
      );

      // Start local microphone pipeline gracefully (allow listen-only if no mic is attached)
      let micNotice: string | null = null;
      try {
        const currentAudioCfg = this.audio.getConfig();
        await this.audio.startMicrophone({
          profileId: this.audioProfileId,
          inputDeviceId: config.inputDeviceId,
          outputDeviceId: config.outputDeviceId,
          noiseSuppression:
            config.noiseSuppression ?? AUDIO_PROFILES[this.audioProfileId].defaultNoiseSuppression,
          voiceIsolation: config.voiceIsolation ?? currentAudioCfg.voiceIsolation,
          smartNoiseGate: config.smartNoiseGate ?? currentAudioCfg.smartNoiseGate,
          echoCancellation:
            config.echoCancellation ?? AUDIO_PROFILES[this.audioProfileId].defaultEchoCancellation,
          autoGainControl:
            config.autoGainControl ?? AUDIO_PROFILES[this.audioProfileId].defaultAutoGainControl,
          voiceCompressorEnabled:
            config.voiceCompressorEnabled ?? currentAudioCfg.voiceCompressorEnabled,
          transmissionMode: config.transmissionMode ?? currentAudioCfg.transmissionMode,
          vadThresholdDb: config.vadThresholdDb ?? currentAudioCfg.vadThresholdDb,
        });
        this.diagLog.log('audio', 'Local microphone initialized', this.audio.getDiagnostics());
      } catch (micErr) {
        this.audio.setMuted(true);
        micNotice =
          micErr instanceof Error
            ? micErr.message || micErr.name || 'Microphone unavailable'
            : 'No microphone input detected; joined muted.';
        this.diagLog.log('error', 'Local microphone init failed', { error: micNotice });
      }
      if (config.outputDeviceId) {
        void this.audio.setOutputDevice(config.outputDeviceId);
        void this.soundboard.setOutputDevice(config.outputDeviceId);
        void this.musicAudio.setOutputDevice(config.outputDeviceId);
      }

      // Connect signaling: permanent mode uses ephemeral Nostr relays, ephemeral mode uses WS/tunnel
      let autoCopiedInvite = false;
      if (isPermanent) {
        const relays = parsedGuestPass
          ? parsedGuestPass.r && parsedGuestPass.r.length > 0
            ? parsedGuestPass.r
            : [...DEFAULT_NOSTR_RELAYS]
          : config.permanentRelays && config.permanentRelays.length > 0
            ? config.permanentRelays
            : [...DEFAULT_NOSTR_RELAYS];
        this.activePermanentRelays = relays;
        this.nostrRelaysTotal = relays.length;
        this.nostrRelaysConnected = 0;

        const nostrCallbacks = {
          onSignal: (
            fromPeerId: string,
            payload: BlindSignalingPayload,
            meta?: { isGuest?: boolean; guestPassId?: string }
          ) => {
            this.signalQueue = this.signalQueue
              .then(async () => {
                await this.handleDecryptedBlindSignal(fromPeerId, payload, meta);
              })
              .catch((err) => {
                this.diagLog.log('error', 'Permanent relay signal handle error', {
                  fromPeerId,
                  message: err instanceof Error ? err.message : String(err),
                });
              });
          },
          onRelayStatusChange: (connectedCount: number, totalCount: number) => {
            this.nostrRelaysConnected = connectedCount;
            this.nostrRelaysTotal = totalCount;
            if (this.connected && !this.intentionalLeave) {
              this.signalingState = connectedCount > 0 ? 'connected' : 'reconnecting';
              if (connectedCount > 0) {
                this.error = null;
                this.reconnectAttempt = 0;
              }
              this.emit();
            }
          },
          onLog: (message: string, details?: Record<string, unknown>) => {
            this.diagLog.log('signaling', message, details);
          },
        };

        this.nostrTransport = parsedGuestPass
          ? new NostrSignalingTransport({
              relayUrls: relays,
              guestPass: parsedGuestPass,
              localPeerId: this.localPeerId,
              callbacks: nostrCallbacks,
            })
          : new NostrSignalingTransport({
              relayUrls: relays,
              roomSecret: this.roomSecret!,
              rendezvousToken: this.rendezvousToken,
              signalingKey: this.signalingKey!,
              localPeerId: this.localPeerId,
              callbacks: nostrCallbacks,
            });

        await this.nostrTransport.connect();
        const relayStatus = this.nostrTransport.getStatus();
        this.nostrRelaysConnected = relayStatus.connected;
        this.nostrRelaysTotal = relayStatus.total;
        this.signalingState = relayStatus.connected > 0 ? 'connected' : 'reconnecting';

        const sendInitialHello = async () => {
          if (!this.nostrTransport || !this.identity || !this.room) return;
          const totpCode =
            !this.isGuestSession && this.permanentTotpSecret
              ? await computeTotpCode(this.permanentTotpSecret)
              : undefined;
          await this.sendBlindSignal('*', {
            kind: 'hello',
            displayName: this.displayName,
            x25519PublicKey: this.identity.publicKeyBase64Url,
            epoch: this.room.currentEpoch,
            requestReply: true,
            clientInstanceId: this.clientInstanceId,
            ...(totpCode ? { totpCode } : {}),
          });
        };

        await sendInitialHello();
        this.nostrHelloRetryTimer = window.setTimeout(() => {
          this.nostrHelloRetryTimer = null;
          if (this.connected && this.roomMode === 'permanent') {
            void sendInitialHello();
          }
        }, 1200);

        this.chatStore.push({
          id: randomId('sys'),
          senderId: 'system',
          senderName: 'NullMesh',
          text: this.isGuestSession
            ? 'Joined via 1-time Guest Pass (single session · no permanent access).'
            : 'Permanent zero-trace room active via ephemeral relays — no links or tunnels needed.',
          system: true,
        });
      } else {
        const isLocal8443 =
          this.signalingUrl === 'ws://127.0.0.1:8443' ||
          this.signalingUrl === 'ws://localhost:8443';
        if (window.nullmeshAPI?.isElectron && isCreatingRoom && isLocal8443) {
          const sig = await window.nullmeshAPI.startEmbeddedSignaling('0.0.0.0', 8443);
          this.hostedEmbeddedSignaling = true;
          this.signalingUrl = `ws://127.0.0.1:${sig.port}`;

          if (config.publicOnline !== false) {
            const tunnel = await window.nullmeshAPI.startPublicTunnel(sig.port);
            if (tunnel.active && tunnel.wssUrl && this.roomSecret) {
              this.publicSignalingUrl = tunnel.wssUrl;
              this.inviteUri = formatRoomInviteUri(this.roomSecret, tunnel.wssUrl);
              autoCopiedInvite = await window.nullmeshAPI.writeClipboardText(this.inviteUri);
            } else {
              tunnelWarning = tunnel.error ?? 'Public tunnel unavailable; LAN/local invite active.';
            }
          }
        }

        await this.connectSignaling();

        this.chatStore.push({
          id: randomId('sys'),
          senderId: 'system',
          senderName: 'NullMesh',
          text: this.publicSignalingUrl
            ? autoCopiedInvite
              ? `Online room ready! Invite link copied to clipboard — paste it to your friends for 1-click join (cap ${MAX_ROOM_PEERS} peers).`
              : `Online room ready! Click Copy Invite to share with up to ${MAX_ROOM_PEERS - 1} friends.`
            : `Local/LAN E2EE room active (cap ${MAX_ROOM_PEERS} peers).`,
          system: true,
        });
      }
      if (tunnelWarning) {
        this.chatStore.push({
          id: randomId('sys'),
          senderId: 'system',
          senderName: 'NullMesh',
          text: `Public tunnel skipped (${tunnelWarning})`,
          system: true,
        });
      }
      if (micNotice) {
        this.chatStore.push({
          id: randomId('sys'),
          senderId: 'system',
          senderName: 'NullMesh',
          text: `Listen-only audio fallback (${micNotice})`,
          system: true,
        });
      }

      this.lastStatsLogMs = performance.now();
      this.firstStatsLogged = false;
      this.startTimers();
      this.joining = false;
      this.connected = true;
      this.emit();
    } catch (err) {
      this.joining = false;
      this.error = err instanceof Error ? err.message : String(err);
      await this.leaveRoom();
      this.emit();
      throw err;
    }
  }

  private initSFrameWorker(): void {
    if (this.sframeWorker) {
      this.sframeWorker.terminate();
      this.sframeWorker = null;
    }
    if (this.localSframeEngine) {
      this.localSframeEngine.destroy();
      this.localSframeEngine = null;
    }
    this.activeSFrameEpoch = 0;
    this.installedSFrameEpochs.clear();
    this.sframeStats = {
      mode: 'none',
      encOk: 0,
      encErr: 0,
      decOk: 0,
      decErr: 0,
      lastEncErr: null,
      lastDecErr: null,
    };

    const hasScriptTransform = typeof globalThis.RTCRtpScriptTransform === 'function';
    const hasEncodedStreams =
      typeof RTCRtpSender !== 'undefined' &&
      typeof RTCRtpSender.prototype.createEncodedStreams === 'function';

    if (hasScriptTransform || hasEncodedStreams) {
      try {
        this.sframeWorker = new SFrameWorker({ name: 'nullmesh-sframe' });
        this.sframeWorker.onmessage = (
          ev: MessageEvent<{
            type?: string;
            mode?: string;
            kind?: string;
            peerId?: string;
            message?: string;
            encDelta?: number;
            decDelta?: number;
            encErrDelta?: number;
            decErrDelta?: number;
          }>
        ) => {
          if (ev.data?.type === 'sframe-counts') {
            this.sframeStats.encOk += ev.data.encDelta ?? 0;
            this.sframeStats.decOk += ev.data.decDelta ?? 0;
            this.sframeStats.encErr += ev.data.encErrDelta ?? 0;
            this.sframeStats.decErr += ev.data.decErrDelta ?? 0;
            return;
          }
          if (ev.data?.type === 'sframe-attached') {
            this.diagLog.log('sframe', `Worker transform attached (${ev.data.mode}/${ev.data.kind})`, {
              peerId: ev.data.peerId,
            });
            return;
          }
          if (ev.data?.type === 'sframe-error') {
            if (ev.data.mode === 'encrypt') {
              this.sframeStats.lastEncErr = ev.data.message ?? 'worker encrypt error';
            } else {
              this.sframeStats.lastDecErr = ev.data.message ?? 'worker decrypt error';
            }
            this.diagLog.log('sframe', `Worker ${ev.data.mode} error (${ev.data.kind})`, {
              peerId: ev.data.peerId,
              message: ev.data.message,
            });
          }
        };
        this.useEncodedStreamsFallback = !hasScriptTransform;
        this.e2eeFramesActive = true;
        this.sframeStats.mode = hasScriptTransform ? 'script-transform' : 'worker-encoded-streams';
        return;
      } catch {
        this.sframeWorker = null;
      }
    }

    if (hasEncodedStreams) {
      this.localSframeEngine = new SFrameCryptoEngine();
      this.useEncodedStreamsFallback = true;
      this.e2eeFramesActive = true;
      this.sframeStats.mode = 'encoded-streams';
      return;
    }

    this.useEncodedStreamsFallback = false;
    this.e2eeFramesActive = false;
    this.sframeStats.mode = 'none';
  }

  private async ensureSFrameEpochInstalled(
    epoch: number,
    makeActive: boolean,
    skipLookahead = false
  ): Promise<void> {
    if (!this.roomSecret) return;
    if (!this.sframeWorker && !this.localSframeEngine) return;
    if (!Number.isInteger(epoch) || epoch < 1 || epoch > 255) return;

    const alreadyInstalled = this.installedSFrameEpochs.has(epoch);
    const alreadyActive = this.activeSFrameEpoch === epoch;
    if (alreadyInstalled && (!makeActive || alreadyActive)) {
      if (makeActive && !skipLookahead) {
        void this.preinstallLookaheadEpochs(epoch);
      }
      return;
    }

    const mat = await deriveRoomMediaKeyMaterial(this.roomSecret, epoch);
    const keyView = mat.keyBytes.view();
    const saltView = mat.baseSalt.view();

    if (this.localSframeEngine) {
      if (makeActive || !this.localSframeEngine.hasEpoch(epoch)) {
        await this.localSframeEngine.setEpochKey(epoch, keyView, saltView, makeActive);
      }
    }

    if (this.sframeWorker) {
      const keyCopy = new Uint8Array(keyView);
      const saltCopy = new Uint8Array(saltView);
      const cmd: SFrameWorkerCommand = {
        type: 'set-key',
        epoch,
        keyBytes: keyCopy,
        baseSalt: saltCopy,
        makeActive,
      };
      this.sframeWorker.postMessage(cmd, [keyCopy.buffer, saltCopy.buffer]);
    }

    this.installedSFrameEpochs.add(epoch);
    if (makeActive) {
      this.activeSFrameEpoch = epoch;
    }
    this.diagLog.log('sframe', `Installed SFrame epoch ${epoch}`, {
      makeActive,
      activeEpoch: this.activeSFrameEpoch,
    });

    mat.keyBytes.zeroize();
    mat.baseSalt.zeroize();

    if (makeActive && !skipLookahead) {
      void this.preinstallLookaheadEpochs(epoch);
    }
  }

  private async preinstallLookaheadEpochs(baseEpoch: number): Promise<void> {
    if (this.isGuestSession || !this.roomSecret) return;
    if (!this.sframeWorker && !this.localSframeEngine) return;
    for (const offset of [1, 2]) {
      const nextEpoch = baseEpoch + offset;
      if (nextEpoch <= 255) {
        await this.ensureSFrameEpochInstalled(nextEpoch, false, true).catch(() => {});
      }
    }
  }

  private async installExplicitSFrameEpoch(
    epoch: number,
    keyBytes: Uint8Array,
    saltBytes: Uint8Array,
    makeActive: boolean
  ): Promise<void> {
    if (!this.sframeWorker && !this.localSframeEngine) return;
    if (!Number.isInteger(epoch) || epoch < 1 || epoch > 255) return;

    const alreadyInstalled = this.installedSFrameEpochs.has(epoch);
    const alreadyActive = this.activeSFrameEpoch === epoch;
    if (alreadyInstalled && (!makeActive || alreadyActive)) {
      return;
    }

    if (this.localSframeEngine) {
      if (makeActive || !this.localSframeEngine.hasEpoch(epoch)) {
        await this.localSframeEngine.setEpochKey(epoch, keyBytes, saltBytes, makeActive);
      }
    }

    if (this.sframeWorker) {
      const keyCopy = new Uint8Array(keyBytes);
      const saltCopy = new Uint8Array(saltBytes);
      const cmd: SFrameWorkerCommand = {
        type: 'set-key',
        epoch,
        keyBytes: keyCopy,
        baseSalt: saltCopy,
        makeActive,
      };
      this.sframeWorker.postMessage(cmd, [keyCopy.buffer, saltCopy.buffer]);
    }

    this.installedSFrameEpochs.add(epoch);
    if (makeActive) {
      this.activeSFrameEpoch = epoch;
    }
    this.diagLog.log('sframe', `Installed session SFrame epoch ${epoch} (guest)`, {
      makeActive,
      activeEpoch: this.activeSFrameEpoch,
    });
  }

  private async buildGuestSFrameKeyPayload(
    epoch: number
  ): Promise<{ epoch: number; keyB64: string; saltB64: string } | undefined> {
    if (!this.roomSecret || this.isGuestSession) return undefined;
    const mat = await deriveRoomMediaKeyMaterial(this.roomSecret, epoch);
    const payload = {
      epoch,
      keyB64: toBase64Url(mat.keyBytes.view()),
      saltB64: toBase64Url(mat.baseSalt.view()),
    };
    mat.keyBytes.zeroize();
    mat.baseSalt.zeroize();
    return payload;
  }

  private async syncSFrameEpoch(epoch: number, rotate: boolean): Promise<void> {
    if (!this.roomSecret) return;
    if (!this.sframeWorker && !this.localSframeEngine) return;

    if (!rotate) {
      await this.ensureSFrameEpochInstalled(epoch, true);
      return;
    }

    const mat = await deriveRoomMediaKeyMaterial(this.roomSecret, epoch);
    const keyView = mat.keyBytes.view();
    const saltView = mat.baseSalt.view();

    if (this.localSframeEngine) {
      await this.localSframeEngine.rotateEpoch(epoch, keyView, saltView, true);
    }

    if (this.sframeWorker) {
      const keyCopy = new Uint8Array(keyView);
      const saltCopy = new Uint8Array(saltView);
      const cmd: SFrameWorkerCommand = {
        type: 'rotate-key',
        epoch,
        keyBytes: keyCopy,
        baseSalt: saltCopy,
      };
      this.sframeWorker.postMessage(cmd, [keyCopy.buffer, saltCopy.buffer]);
    }

    const prevEpoch = this.activeSFrameEpoch;
    this.installedSFrameEpochs.clear();
    if (prevEpoch > 0) this.installedSFrameEpochs.add(prevEpoch);
    this.installedSFrameEpochs.add(epoch);
    this.activeSFrameEpoch = epoch;
    this.diagLog.log('sframe', `Rotated SFrame active epoch to ${epoch}`, {
      retainedPrevEpoch: prevEpoch,
    });

    if (!this.isGuestSession && this.roomMode === 'permanent' && this.guestPeerIds.size > 0) {
      const keyB64 = toBase64Url(keyView);
      const saltB64 = toBase64Url(saltView);
      for (const guestId of this.guestPeerIds) {
        if (!this.peerCtx.has(guestId)) continue;
        await this.sendBlindSignal(guestId, {
          kind: 'guest-epoch-key',
          epoch,
          keyB64,
          saltB64,
        }).catch(() => {});
      }
    }

    mat.keyBytes.zeroize();
    mat.baseSalt.zeroize();
    void this.preinstallLookaheadEpochs(epoch);
  }

  private stopWsKeepalive(): void {
    if (this.wsKeepaliveTimer !== null) {
      clearInterval(this.wsKeepaliveTimer);
      this.wsKeepaliveTimer = null;
    }
  }

  private startWsKeepalive(ws: WebSocket): void {
    this.stopWsKeepalive();
    this.lastSignalingActivityMs = performance.now();
    this.wsKeepaliveTimer = window.setInterval(() => {
      if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) {
        this.stopWsKeepalive();
        return;
      }
      if (performance.now() - this.lastSignalingActivityMs > 50_000) {
        this.diagLog.log('signaling', 'Signaling heartbeat timeout; forcing reconnect');
        this.stopWsKeepalive();
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }
      try {
        ws.send(JSON.stringify({ type: 'ping' } satisfies ClientToServerSignal));
      } catch {
        // Ignore transient send error; onclose handles reconnect
      }
    }, 20_000);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async resetRemotePeersForReconnect(): Promise<void> {
    const peerIds = Array.from(this.peerCtx.keys());
    for (const pid of peerIds) {
      await this.handlePeerDisconnected(pid);
    }
  }

  private scheduleSignalingReconnect(immediate = false): void {
    if (!this.connected || this.intentionalLeave || !this.rendezvousToken || !this.signalingKey) {
      return;
    }
    this.clearReconnectTimer();
    const backoffSchedule = [1000, 2000, 3000, 5000];
    const delayMs = immediate
      ? 0
      : backoffSchedule[Math.min(this.reconnectAttempt, backoffSchedule.length - 1)]!;

    this.reconnectTimer = window.setTimeout(async () => {
      this.reconnectTimer = null;
      if (!this.connected || this.intentionalLeave) return;
      this.reconnectAttempt++;
      this.signalingState = 'reconnecting';
      this.emit();
      try {
        await this.connectSignaling(true);
      } catch (err) {
        if (this.connected && !this.intentionalLeave) {
          this.diagLog.log('signaling', `Reconnect attempt #${this.reconnectAttempt} failed`, {
            message: err instanceof Error ? err.message : String(err),
          });
          this.scheduleSignalingReconnect(false);
        }
      }
    }, delayMs);
  }

  async reconnectNow(): Promise<void> {
    if (!this.connected || this.intentionalLeave) return;
    if (this.roomMode === 'permanent' && this.nostrTransport) {
      this.signalingState = 'reconnecting';
      this.reconnectAttempt = Math.max(1, this.reconnectAttempt + 1);
      this.error = 'Reconnecting to ephemeral relays...';
      this.emit();
      try {
        await this.nostrTransport.reconnectAll();
        const st = this.nostrTransport.getStatus();
        this.nostrRelaysConnected = st.connected;
        this.nostrRelaysTotal = st.total;
        this.signalingState = st.connected > 0 ? 'connected' : 'reconnecting';
        this.error = null;
        if (this.identity && this.room) {
          const totpCode = this.permanentTotpSecret
            ? await computeTotpCode(this.permanentTotpSecret)
            : undefined;
          await this.sendBlindSignal('*', {
            kind: 'hello',
            displayName: this.displayName,
            x25519PublicKey: this.identity.publicKeyBase64Url,
            epoch: this.room.currentEpoch,
            requestReply: true,
            clientInstanceId: this.clientInstanceId,
            ...(totpCode ? { totpCode } : {}),
          });
        }
        this.emit();
      } catch (err) {
        this.error = err instanceof Error ? err.message : String(err);
        this.emit();
      }
      return;
    }

    this.clearReconnectTimer();
    this.stopWsKeepalive();
    const oldWs = this.ws;
    this.ws = null;
    if (oldWs) {
      try {
        oldWs.close();
      } catch {
        // ignore
      }
    }
    this.signalingState = 'reconnecting';
    this.reconnectAttempt = Math.max(1, this.reconnectAttempt + 1);
    this.error = 'Reconnecting to room server...';
    this.emit();
    try {
      await this.connectSignaling(true);
    } catch (err) {
      if (this.connected && !this.intentionalLeave) {
        this.diagLog.log('signaling', 'Manual reconnect failed; resuming auto-retry', {
          message: err instanceof Error ? err.message : String(err),
        });
        this.scheduleSignalingReconnect(false);
      }
    }
  }

  private connectSignaling(isReconnect = false): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.signalingUrl);
      this.ws = ws;
      this.registry.registerConnection(ws);

      let settled = false;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.startWsKeepalive(ws);
        const joinFrame: ClientToServerSignal = {
          type: 'join',
          roomToken: this.rendezvousToken,
          peerId: this.localPeerId,
        };
        ws.send(JSON.stringify(joinFrame));
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        if (!settled) {
          settled = true;
          this.stopWsKeepalive();
          reject(new Error(`Unable to reach signaling server at ${this.signalingUrl}`));
        }
      };

      ws.onclose = (ev) => {
        if (this.ws !== ws) return;
        this.stopWsKeepalive();
        if (!settled) {
          settled = true;
          reject(new Error(ev.reason || 'Signaling socket closed during join'));
          return;
        }
        if (this.connected && !this.intentionalLeave) {
          this.signalingState = 'reconnecting';
          this.error = 'Connection to room server lost — reconnecting...';
          this.diagLog.log('signaling', 'Signaling socket closed unexpectedly; scheduling reconnect', {
            code: ev.code,
            reason: ev.reason,
          });
          this.scheduleSignalingReconnect(false);
          this.emit();
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        this.lastSignalingActivityMs = performance.now();
        this.signalQueue = this.signalQueue
          .then(async () => {
            if (this.ws !== ws) return;
            const msg = JSON.parse(String(event.data)) as ServerToClientSignal;
            if (msg.type === 'pong') {
              return;
            }
            if (msg.type === 'room-full') {
              if (!settled) {
                settled = true;
                reject(new Error(`Room is full (max ${msg.maxPeers} peers)`));
              }
              return;
            }
            if (msg.type === 'error') {
              if (!settled) {
                settled = true;
                reject(new Error(`${msg.code}: ${msg.message}`));
              }
              return;
            }
            if (msg.type === 'joined') {
              this.signalingState = 'connected';
              this.reconnectAttempt = 0;
              this.error = null;
              if (!settled) {
                settled = true;
                resolve();
              }
              this.diagLog.log('signaling', isReconnect ? 'Rejoined room' : 'Joined room', {
                existingPeers: msg.peers,
                epoch: this.room?.currentEpoch ?? 1,
              });
              if (isReconnect) {
                await this.resetRemotePeersForReconnect();
                this.chatStore.push({
                  id: randomId('sys'),
                  senderId: 'system',
                  senderName: 'NullMesh',
                  text: 'Reconnected to room signaling — resyncing peers.',
                  system: true,
                });
              }
              for (const remoteId of msg.peers) {
                await this.ensurePeerContext(remoteId);
              }
              await this.sendBlindSignal('*', {
                kind: 'hello',
                displayName: this.displayName,
                x25519PublicKey: this.identity!.publicKeyBase64Url,
                epoch: this.room!.currentEpoch,
                clientInstanceId: this.clientInstanceId,
              });
              this.emit();
              return;
            }
            if (msg.type === 'peer-joined') {
              this.diagLog.log('signaling', `Peer joined: ${msg.peerId}`, {
                epoch: this.room?.currentEpoch ?? 1,
              });
              this.playSoundCue('peer-join');
              await this.ensurePeerContext(msg.peerId);
              await this.sendBlindSignal(msg.peerId, {
                kind: 'hello',
                displayName: this.displayName,
                x25519PublicKey: this.identity!.publicKeyBase64Url,
                epoch: this.room!.currentEpoch,
                clientInstanceId: this.clientInstanceId,
              });
              return;
            }
            if (msg.type === 'peer-left') {
              this.diagLog.log('signaling', `Peer left: ${msg.peerId}`);
              await this.handlePeerDisconnected(msg.peerId);
              return;
            }
            if (msg.type === 'relay') {
              await this.handleBlindSignal(msg.from, msg.envelope);
            }
          })
          .catch((err) => {
            this.error = err instanceof Error ? err.message : String(err);
            this.emit();
          });
      };
    });
  }

  private async sendBlindSignal(to: string, payload: BlindSignalingPayload): Promise<void> {
    if (this.roomMode === 'permanent' && this.nostrTransport) {
      await this.nostrTransport.send(to, payload);
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.signalingKey) return;
    const envelope = await encryptEnvelope(
      this.signalingKey,
      payload,
      `sig:${this.rendezvousToken}:${this.localPeerId}:${to}`,
      this.txSignalSeq++
    );
    const frame: ClientToServerSignal = {
      type: 'relay',
      to,
      envelope,
    };
    this.ws.send(JSON.stringify(frame));
  }

  private async handleBlindSignal(fromPeerId: string, envelope: EncryptedEnvelope): Promise<void> {
    if (!this.signalingKey) return;
    // Try targeted AAD first, then broadcast '*' AAD
    let payload: BlindSignalingPayload;
    try {
      payload = await decryptEnvelope<BlindSignalingPayload>(
        this.signalingKey,
        envelope,
        `sig:${this.rendezvousToken}:${fromPeerId}:${this.localPeerId}`,
        { guard: this.replayGuard, streamKey: `sig:${fromPeerId}:${this.localPeerId}` }
      );
    } catch {
      payload = await decryptEnvelope<BlindSignalingPayload>(
        this.signalingKey,
        envelope,
        `sig:${this.rendezvousToken}:${fromPeerId}:*`,
        { guard: this.replayGuard, streamKey: `sig:${fromPeerId}:*` }
      );
    }

    await this.handleDecryptedBlindSignal(fromPeerId, payload);
  }

  private async handleDecryptedBlindSignal(
    fromPeerId: string,
    payload: BlindSignalingPayload,
    meta?: { isGuest?: boolean; guestPassId?: string }
  ): Promise<void> {
    if (payload.kind === 'bye') {
      await this.handlePeerDisconnected(fromPeerId);
      return;
    }

    if (payload.kind === 'guest-epoch-key') {
      if (this.isGuestSession) {
        const keyBytes = fromBase64Url(payload.keyB64);
        const saltBytes = fromBase64Url(payload.saltB64);
        await this.installExplicitSFrameEpoch(payload.epoch, keyBytes, saltBytes, true);
        keyBytes.fill(0);
        saltBytes.fill(0);
        this.room?.syncEpoch(payload.epoch);
        this.emit();
      }
      return;
    }

    if (payload.kind === 'hello') {
      if (payload.clientInstanceId && payload.clientInstanceId === this.clientInstanceId) {
        return;
      }
      if (meta?.isGuest) {
        this.guestPeerIds.add(fromPeerId);
      }
      if (
        this.roomMode === 'permanent' &&
        !this.isGuestSession &&
        !meta?.isGuest &&
        !this.guestPeerIds.has(fromPeerId) &&
        this.permanentTotpSecret
      ) {
        const valid = await verifyTotpCode(this.permanentTotpSecret, payload.totpCode ?? '');
        if (!valid) {
          this.diagLog.log('signaling', `Rejected hello from ${fromPeerId}: invalid or expired TOTP`);
          return;
        }
      }
      if (payload.clientInstanceId) {
        const staleIds: string[] = [];
        for (const [oldPeerId, instId] of this.peerClientInstanceIds.entries()) {
          if (oldPeerId !== fromPeerId && instId === payload.clientInstanceId) {
            staleIds.push(oldPeerId);
          }
        }
        for (const oldPeerId of staleIds) {
          this.diagLog.log('signaling', `Evicting replaced peer session ${oldPeerId} -> ${fromPeerId}`);
          await this.handlePeerDisconnected(oldPeerId);
        }
      }
    }

    const wasExisting = this.peerCtx.has(fromPeerId);
    const ctx = await this.ensurePeerContext(fromPeerId);
    if (!ctx) return;

    if (payload.kind === 'hello') {
      if (payload.clientInstanceId) {
        this.peerClientInstanceIds.set(fromPeerId, payload.clientInstanceId);
      }
      if (!wasExisting && this.roomMode === 'permanent') {
        this.playSoundCue('peer-join');
      }
      if (this.isGuestSession && payload.guestSframeKey) {
        const keyBytes = fromBase64Url(payload.guestSframeKey.keyB64);
        const saltBytes = fromBase64Url(payload.guestSframeKey.saltB64);
        await this.installExplicitSFrameEpoch(
          payload.guestSframeKey.epoch,
          keyBytes,
          saltBytes,
          true
        );
        keyBytes.fill(0);
        saltBytes.fill(0);
        this.room?.syncEpoch(payload.guestSframeKey.epoch);
      }
      await this.attachRemoteX25519Key(ctx, payload.x25519PublicKey, payload.displayName);
      const suppressDuplicateHello = this.roomMode === 'permanent' && Boolean(payload.requestReply);
      await this.reconcileRemoteEpoch(fromPeerId, payload.epoch, !suppressDuplicateHello);
      this.diagLog.log('signaling', `Received hello from ${fromPeerId}`, {
        displayName: payload.displayName,
        remoteEpoch: payload.epoch,
        localEpoch: this.room?.currentEpoch ?? 1,
        isGuest: Boolean(meta?.isGuest || this.guestPeerIds.has(fromPeerId)),
      });

      if (this.roomMode === 'permanent' && payload.requestReply && this.identity && this.room) {
        const totpCode =
          !this.isGuestSession && this.permanentTotpSecret
            ? await computeTotpCode(this.permanentTotpSecret)
            : undefined;
        const guestSframeKey =
          !this.isGuestSession && (meta?.isGuest || this.guestPeerIds.has(fromPeerId))
            ? await this.buildGuestSFrameKeyPayload(this.room.currentEpoch)
            : undefined;
        await this.sendBlindSignal(fromPeerId, {
          kind: 'hello',
          displayName: this.displayName,
          x25519PublicKey: this.identity.publicKeyBase64Url,
          epoch: this.room.currentEpoch,
          requestReply: false,
          clientInstanceId: this.clientInstanceId,
          ...(totpCode ? { totpCode } : {}),
          ...(guestSframeKey ? { guestSframeKey } : {}),
        });
      }

      this.emit();
      return;
    }

    if (payload.kind === 'sdp') {
      await this.attachRemoteX25519Key(ctx, payload.x25519PublicKey);
      if (typeof payload.epoch === 'number') {
        await this.reconcileRemoteEpoch(fromPeerId, payload.epoch, false);
      }

      ctx.sdpChain = ctx.sdpChain
        .then(async () => {
          if (this.peerCtx.get(fromPeerId) !== ctx || ctx.pc.signalingState === 'closed') {
            return;
          }
          const polite = isPolitePeer(this.localPeerId, fromPeerId);
          const desc: RTCSessionDescriptionInit = { type: payload.sdpType, sdp: payload.sdp };
          if (desc.type === 'offer') {
            ctx.negotiationStats.offersRecv++;
          } else {
            ctx.negotiationStats.answersRecv++;
            ctx.consecutiveRollbacks = 0;
          }

          const readyForOffer =
            !ctx.makingOffer &&
            (ctx.pc.signalingState === 'stable' || ctx.isSettingRemoteAnswerPending);
          const offerCollision = desc.type === 'offer' && !readyForOffer;

          ctx.ignoreOffer = !polite && offerCollision;
          if (ctx.ignoreOffer) {
            this.diagLog.log('webrtc', `Ignored colliding SDP offer from ${fromPeerId}`, {
              signalingState: ctx.pc.signalingState,
              makingOffer: ctx.makingOffer,
            });
            return;
          }

          if (offerCollision && polite && ctx.pc.signalingState !== 'stable') {
            ctx.negotiationStats.rollbacks++;
            ctx.consecutiveRollbacks++;
            this.diagLog.log('webrtc', `Rolling back colliding offer for ${fromPeerId}`);
            await ctx.pc.setLocalDescription({ type: 'rollback' });
            this.verifyPeerSFrameTransforms(ctx);
          }

          ctx.isSettingRemoteAnswerPending = desc.type === 'answer';
          await ctx.pc.setRemoteDescription(desc);
          ctx.isSettingRemoteAnswerPending = false;
          this.verifyPeerSFrameTransforms(ctx);

          // Flush any ICE candidates that arrived before remoteDescription was applied
          while (ctx.pendingIceCandidates.length > 0) {
            const cand = ctx.pendingIceCandidates.shift()!;
            try {
              await ctx.pc.addIceCandidate(cand);
            } catch {
              // Ignore stale candidate after renegotiation
            }
          }

          if (desc.type === 'offer') {
            const answer = await ctx.pc.createAnswer();
            answer.sdp = this.mungeSdp(answer.sdp ?? '', false);
            await ctx.pc.setLocalDescription(answer);
            ctx.negotiationStats.answersSent++;
            this.diagLog.log(
              'webrtc',
              `Sent SDP answer #${ctx.negotiationStats.answersSent} to ${fromPeerId}`,
              {
                epoch: this.room?.currentEpoch ?? 1,
                mSections: (ctx.pc.localDescription?.sdp ?? '')
                  .split(/\r?\n/)
                  .filter((l) => l.startsWith('m=')),
              }
            );
            await this.sendBlindSignal(fromPeerId, {
              kind: 'sdp',
              sdpType: 'answer',
              sdp: ctx.pc.localDescription?.sdp ?? '',
              x25519PublicKey: this.identity!.publicKeyBase64Url,
              epoch: this.room?.currentEpoch ?? 1,
            });
          }

          if (ctx.pc.signalingState === 'stable') {
            const wasInitial = !ctx.initialNegotiationDone;
            ctx.initialNegotiationDone = true;
            if (ctx.helloNudgeTimer !== null) {
              clearTimeout(ctx.helloNudgeTimer);
              ctx.helloNudgeTimer = null;
            }
            if (ctx.pendingOfferFallbackTimer !== null) {
              clearTimeout(ctx.pendingOfferFallbackTimer);
              ctx.pendingOfferFallbackTimer = null;
            }
            if (wasInitial && polite && !ctx.extraMediaAttached && ctx.extraMediaAttachTimer === null) {
              ctx.extraMediaAttachTimer = window.setTimeout(() => {
                ctx.extraMediaAttachTimer = null;
                if (this.peerCtx.get(ctx.peerId) === ctx && ctx.pc.signalingState !== 'closed') {
                  this.attachActiveExtraMedia(ctx);
                }
              }, 300);
            }
            if (ctx.negotiationQueued) {
              ctx.negotiationQueued = false;
              const backoffMs = polite
                ? Math.min(4000, 600 * Math.pow(2, Math.max(0, ctx.consecutiveRollbacks - 1))) +
                  Math.floor(Math.random() * 300)
                : 0;
              this.schedulePeerNegotiation(ctx, backoffMs);
            }
          }
        })
        .catch((err) => {
          ctx.isSettingRemoteAnswerPending = false;
          this.diagLog.log('error', `SDP handle error from ${fromPeerId}`, {
            sdpType: payload.sdpType,
            message: err instanceof Error ? err.message : String(err),
          });
        });
      await ctx.sdpChain;
      return;
    }

    if (payload.kind === 'ice') {
      if (!payload.candidate) return;
      const cand = payload.candidate;
      ctx.sdpChain = ctx.sdpChain
        .then(async () => {
          if (this.peerCtx.get(fromPeerId) !== ctx || ctx.pc.signalingState === 'closed') {
            return;
          }
          if (!ctx.pc.remoteDescription) {
            ctx.pendingIceCandidates.push(cand);
            return;
          }
          try {
            await ctx.pc.addIceCandidate(cand);
          } catch {
            // Ignore stale candidates after renegotiation
          }
        })
        .catch(() => {});
      await ctx.sdpChain;
      return;
    }
  }

  private async attachRemoteX25519Key(
    ctx: PeerConnectionContext,
    remotePubKey: string,
    displayName?: string
  ): Promise<void> {
    if (!this.identity || !this.room) return;
    if (ctx.remoteX25519PubKey !== remotePubKey) {
      ctx.remoteX25519PubKey = remotePubKey;
      ctx.pairwiseKey = await this.identity.derivePeerKey(
        remotePubKey,
        this.rendezvousToken,
        this.localPeerId,
        ctx.peerId
      );
    }
    this.room.updatePeer(ctx.peerId, {
      x25519PublicKey: remotePubKey,
      ...(displayName ? { displayName } : {}),
    });
  }

  private async ensurePeerContext(remotePeerId: string): Promise<PeerConnectionContext | null> {
    const existing = this.peerCtx.get(remotePeerId);
    if (existing) return existing;
    if (!this.room) return null;

    const addRes = this.room.tryAddPeer({
      peerId: remotePeerId,
      displayName: remotePeerId.slice(0, 10),
      x25519PublicKey: '',
    });
    if (!addRes.ok) {
      return null;
    }

    const rtcConfig: RTCConfiguration & { encodedInsertableStreams?: boolean } = {
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    };
    if (this.useEncodedStreamsFallback) {
      rtcConfig.encodedInsertableStreams = true;
    }
    const pc = new RTCPeerConnection(rtcConfig);
    this.registry.registerConnection(pc);

    const polite = isPolitePeer(this.localPeerId, remotePeerId);
    const ctx: PeerConnectionContext = {
      peerId: remotePeerId,
      pc,
      dc: null,
      fileDc: null,
      fileRxChain: Promise.resolve(),
      pairwiseKey: null,
      remoteX25519PubKey: null,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      readyToNegotiate: false,
      initialNegotiationDone: false,
      negotiationQueued: false,
      extraMediaAttached: false,
      consecutiveRollbacks: 0,
      sdpChain: Promise.resolve(),
      negotiationBackoffTimer: null,
      extraMediaAttachTimer: null,
      helloNudgeTimer: null,
      pendingOfferFallbackTimer: null,
      iceRestartTimer: null,
      lastIceRestartMs: 0,
      negotiationStats: {
        offersSent: 0,
        offersRecv: 0,
        answersSent: 0,
        answersRecv: 0,
        rollbacks: 0,
      },
      pendingIceCandidates: [],
      audioSender: null,
      cameraSender: null,
      screenSenders: new Map<string, RemoteScreenSenderState>(),
      musicSender: null,
      remoteCameraStream: new MediaStream(),
      remoteScreenStreams: new Map<string, MediaStream>(),
      remoteScreenAudioByMediaStreamId: new Map<string, Set<string>>(),
      remoteAudioStream: new MediaStream(),
      remoteStreamAudioTrackIds: new Set<string>(),
      remoteMusicTrackIds: new Set<string>(),
      prevOutboundBytes: 0,
      prevInboundBytes: 0,
      prevStatsTimestampMs: 0,
    };
    // Register synchronously before any await so concurrent signals never recreate/drop this peer
    this.peerCtx.set(remotePeerId, ctx);

    if (this.roomMode === 'permanent' && !this.peerConnectTimeoutTimers.has(remotePeerId)) {
      const connectTimer = window.setTimeout(() => {
        this.peerConnectTimeoutTimers.delete(remotePeerId);
        const cur = this.peerCtx.get(remotePeerId);
        if (!cur) return;
        const cState = cur.pc.connectionState;
        const iState = cur.pc.iceConnectionState;
        if (cState !== 'connected' && iState !== 'connected' && iState !== 'completed') {
          this.diagLog.log('webrtc', `Pruned stale unconnecting peer ${remotePeerId}`, {
            pc: cState,
            ice: iState,
          });
          void this.handlePeerDisconnected(remotePeerId);
        }
      }, 15_000);
      this.peerConnectTimeoutTimers.set(remotePeerId, connectTimer);
    }

    this.diagLog.log('webrtc', `Created PeerConnection for ${remotePeerId}`, {
      role: polite ? 'responder(polite)' : 'initiator(impolite)',
      mediaEpoch: addRes.mediaEpoch,
    });

    // Wire event handlers BEFORE creating DataChannel or adding tracks
    pc.onnegotiationneeded = () => {
      if (!ctx.readyToNegotiate) return;
      const delayMs =
        polite && ctx.consecutiveRollbacks > 0
          ? Math.min(4000, 600 * Math.pow(2, ctx.consecutiveRollbacks - 1)) +
            Math.floor(Math.random() * 350)
          : 0;
      this.schedulePeerNegotiation(ctx, delayMs);
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        void this.sendBlindSignal(remotePeerId, {
          kind: 'ice',
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    const syncConnState = () => {
      const st = pc.connectionState;
      const iceSt = pc.iceConnectionState;
      const mapped =
        st === 'connected' || iceSt === 'connected' || iceSt === 'completed'
          ? 'connected'
          : st === 'failed' || st === 'disconnected' || iceSt === 'failed' || iceSt === 'disconnected'
            ? 'reconnecting'
            : st === 'closed'
              ? 'disconnected'
              : 'connecting';
      this.room?.updatePeer(remotePeerId, { connectionState: mapped });
      this.diagLog.log('webrtc', `Peer ${remotePeerId} state: pc=${st} ice=${iceSt}`);

      if (mapped === 'connected' || st === 'closed') {
        if (ctx.iceRestartTimer !== null) {
          clearTimeout(ctx.iceRestartTimer);
          ctx.iceRestartTimer = null;
        }
        const evictTimer = this.peerFailureEvictTimers.get(remotePeerId);
        if (evictTimer !== undefined) {
          clearTimeout(evictTimer);
          this.peerFailureEvictTimers.delete(remotePeerId);
        }
        const connectTimer = this.peerConnectTimeoutTimers.get(remotePeerId);
        if (connectTimer !== undefined) {
          clearTimeout(connectTimer);
          this.peerConnectTimeoutTimers.delete(remotePeerId);
        }
      } else if (st === 'failed' || iceSt === 'failed') {
        if (ctx.iceRestartTimer !== null) {
          clearTimeout(ctx.iceRestartTimer);
          ctx.iceRestartTimer = null;
        }
        if (ctx.readyToNegotiate && performance.now() - ctx.lastIceRestartMs >= 5000) {
          ctx.lastIceRestartMs = performance.now();
          this.diagLog.log('webrtc', `Triggering ICE restart (failed) for ${remotePeerId}`);
          void this.runNegotiation(ctx, true, true);
        }
        if (
          this.roomMode === 'permanent' &&
          !this.peerFailureEvictTimers.has(remotePeerId)
        ) {
          const timer = window.setTimeout(() => {
            this.peerFailureEvictTimers.delete(remotePeerId);
            const cur = this.peerCtx.get(remotePeerId);
            if (!cur) return;
            const cState = cur.pc.connectionState;
            const iState = cur.pc.iceConnectionState;
            if (cState === 'failed' || iState === 'failed' || cState === 'closed') {
              this.diagLog.log('webrtc', `Evicting unresponsive peer ${remotePeerId}`);
              void this.handlePeerDisconnected(remotePeerId);
            }
          }, 15_000);
          this.peerFailureEvictTimers.set(remotePeerId, timer);
        }
      } else if (st === 'disconnected' || iceSt === 'disconnected') {
        if (ctx.iceRestartTimer === null && ctx.readyToNegotiate) {
          ctx.iceRestartTimer = window.setTimeout(() => {
            ctx.iceRestartTimer = null;
            if (this.peerCtx.get(remotePeerId) !== ctx) return;
            const curPc = ctx.pc.connectionState;
            const curIce = ctx.pc.iceConnectionState;
            if (
              (curPc === 'disconnected' || curPc === 'failed' || curIce === 'disconnected' || curIce === 'failed') &&
              performance.now() - ctx.lastIceRestartMs >= 5000
            ) {
              ctx.lastIceRestartMs = performance.now();
              this.diagLog.log('webrtc', `Triggering ICE restart (disconnected) for ${remotePeerId}`);
              void this.runNegotiation(ctx, true, true);
            }
          }, 3500);
        }
      }

      this.emit();
    };
    pc.onconnectionstatechange = syncConnState;
    pc.oniceconnectionstatechange = syncConnState;

    pc.ontrack = (ev) => {
      const kind = ev.track.kind === 'audio' ? 'audio' : 'video';
      this.attachSFrameTransform(ev.receiver, 'decrypt', kind, remotePeerId);
      this.diagLog.log('webrtc', `ontrack(${kind}) from ${remotePeerId}`, {
        trackId: ev.track.id,
        label: ev.track.label,
        muted: ev.track.muted,
        readyState: ev.track.readyState,
      });

      const stream = ev.streams[0];
      if (ev.track.kind === 'audio') {
        const isMusicTrack =
          this.musicBotState.active &&
          this.musicBotState.hostPeerId === remotePeerId &&
          ((this.musicBotState.musicTrackId !== null &&
            ev.track.id === this.musicBotState.musicTrackId) ||
            (this.musicBotState.musicStreamId !== null &&
              stream?.id === this.musicBotState.musicStreamId));
        const isStreamAudio =
          !isMusicTrack &&
          ev.transceiver.mid !== '0' &&
          (ev.transceiver.direction === 'recvonly' ||
            ev.transceiver.currentDirection === 'recvonly' ||
            ctx.remoteAudioStream.getAudioTracks().length > 0);
        const trackKind: RemoteAudioKind = isMusicTrack
          ? 'music'
          : isStreamAudio
            ? 'stream'
            : 'voice';
        const mediaStreamId = stream?.id || ev.track.id;
        let streamKey: string | undefined;
        if (isStreamAudio) {
          const existingTrackIds = ctx.remoteScreenAudioByMediaStreamId.get(mediaStreamId);
          if (existingTrackIds) {
            for (const oldTrackId of Array.from(existingTrackIds)) {
              if (oldTrackId === ev.track.id) continue;
              existingTrackIds.delete(oldTrackId);
              ctx.remoteStreamAudioTrackIds.delete(oldTrackId);
              const oldTrack = ctx.remoteAudioStream
                .getAudioTracks()
                .find((t) => t.id === oldTrackId);
              if (oldTrack) {
                ctx.remoteAudioStream.removeTrack(oldTrack);
              }
              this.audio.detachRemotePeerTrack(remotePeerId, oldTrackId);
            }
          }
          const trackSet = existingTrackIds ?? new Set<string>();
          trackSet.add(ev.track.id);
          ctx.remoteScreenAudioByMediaStreamId.set(mediaStreamId, trackSet);

          const peerSlots = this.slotGuard.getSlotsForPeer(remotePeerId);
          const matchingClaim =
            peerSlots.find((c) => c.mediaStreamId === mediaStreamId) ??
            (peerSlots.length === 1 ? peerSlots[0] : undefined);
          streamKey = matchingClaim
            ? getSlotKey(matchingClaim)
            : `${remotePeerId}:${mediaStreamId}`;
        }
        ctx.remoteAudioStream.addTrack(ev.track);
        if (isMusicTrack) {
          ctx.remoteMusicTrackIds.add(ev.track.id);
        } else if (isStreamAudio) {
          ctx.remoteStreamAudioTrackIds.add(ev.track.id);
        }
        const vol = isMusicTrack
          ? this.getEffectiveMusicVolume()
          : isStreamAudio
            ? this.getEffectiveStreamVolume(streamKey ?? remotePeerId, remotePeerId)
            : (this.room?.getPeer(remotePeerId)?.localVolumePct ?? 100);
        this.audio.attachRemotePeerTrack(remotePeerId, ev.track, vol, trackKind, streamKey);
        ev.track.onended = () => {
          ctx.remoteAudioStream.removeTrack(ev.track);
          ctx.remoteMusicTrackIds.delete(ev.track.id);
          ctx.remoteStreamAudioTrackIds.delete(ev.track.id);
          const mSet = ctx.remoteScreenAudioByMediaStreamId.get(mediaStreamId);
          if (mSet) {
            mSet.delete(ev.track.id);
            if (mSet.size === 0) {
              ctx.remoteScreenAudioByMediaStreamId.delete(mediaStreamId);
            }
          }
          this.audio.detachRemotePeerTrack(remotePeerId, ev.track.id);
          this.emit();
        };
      } else {
        const peer = this.room?.getPeer(remotePeerId);
        const mediaStreamId = stream?.id || ev.track.id;
        const labelLower = ev.track.label.toLowerCase();
        const matchesSlotClaim = this.slotGuard
          .getSlotsForPeer(remotePeerId)
          .some((c) => c.mediaStreamId === mediaStreamId);
        const isScreenTrack =
          matchesSlotClaim ||
          Boolean(peer?.screenSharing) ||
          !peer?.cameraActive ||
          labelLower.includes('screen') ||
          labelLower.includes('window') ||
          (stream && stream.id !== ctx.remoteCameraStream.id && ctx.remoteCameraStream.getVideoTracks().length > 0);

        if (isScreenTrack) {
          ctx.remoteScreenStreams.set(mediaStreamId, new MediaStream([ev.track]));
        } else {
          ctx.remoteCameraStream = new MediaStream([ev.track]);
        }

        ev.track.onended = () => {
          const existingScreen = ctx.remoteScreenStreams.get(mediaStreamId);
          if (existingScreen && existingScreen.getVideoTracks().some((t) => t.id === ev.track.id)) {
            const remaining = existingScreen
              .getVideoTracks()
              .filter((t) => t.id !== ev.track.id && t.readyState === 'live');
            if (remaining.length > 0) {
              ctx.remoteScreenStreams.set(mediaStreamId, new MediaStream(remaining));
            } else {
              ctx.remoteScreenStreams.delete(mediaStreamId);
            }
          }
          if (ctx.remoteCameraStream.getVideoTracks().some((t) => t.id === ev.track.id)) {
            ctx.remoteCameraStream = new MediaStream(
              ctx.remoteCameraStream.getVideoTracks().filter((t) => t.id !== ev.track.id && t.readyState === 'live')
            );
          }
          this.emit();
        };
      }
      this.emit();
    };

    // Ensure SFrame key is installed BEFORE attaching any media tracks
    await this.syncSFrameEpoch(addRes.mediaEpoch, false);

    if (!polite) {
      const dc = pc.createDataChannel('nullmesh-e2ee', { ordered: true });
      this.wireDataChannel(ctx, dc);
      const fileDc = pc.createDataChannel('nullmesh-file', { ordered: true });
      this.wireFileDataChannel(ctx, fileDc);
    } else {
      pc.ondatachannel = (ev) => {
        if (ev.channel.label === 'nullmesh-file') {
          this.wireFileDataChannel(ctx, ev.channel);
        } else {
          this.wireDataChannel(ctx, ev.channel);
        }
      };
    }

    // Attach local audio track if active
    const micTrack = this.audio.getLocalTrack();
    const micStream = this.audio.getLocalStream();
    if (micTrack && micStream) {
      ctx.audioSender = pc.addTrack(micTrack, micStream);
      this.attachSFrameTransform(ctx.audioSender, 'encrypt', 'audio', remotePeerId);
      // Attach receiver decrypt BEFORE SDP negotiation (required on Chromium 131+ RTCRtpScriptTransform)
      this.attachTransceiverReceiverDecrypt(pc, ctx.audioSender, 'audio', remotePeerId);
    }

    if (!polite) {
      this.attachActiveExtraMedia(ctx);
    }

    ctx.readyToNegotiate = true;
    if (!polite) {
      void this.runNegotiation(ctx);
    } else {
      ctx.helloNudgeTimer = window.setTimeout(() => {
        ctx.helloNudgeTimer = null;
        if (
          this.peerCtx.get(remotePeerId) === ctx &&
          !ctx.initialNegotiationDone &&
          ctx.negotiationStats.offersRecv === 0 &&
          this.identity &&
          this.room
        ) {
          void (async () => {
            const totpCode =
              this.roomMode === 'permanent' && this.permanentTotpSecret
                ? await computeTotpCode(this.permanentTotpSecret)
                : undefined;
            await this.sendBlindSignal(remotePeerId, {
              kind: 'hello',
              displayName: this.displayName,
              x25519PublicKey: this.identity!.publicKeyBase64Url,
              epoch: this.room!.currentEpoch,
              requestReply: false,
              clientInstanceId: this.clientInstanceId,
              ...(totpCode ? { totpCode } : {}),
            });
          })();
        }
      }, 3500);

      ctx.pendingOfferFallbackTimer = window.setTimeout(() => {
        ctx.pendingOfferFallbackTimer = null;
        if (
          this.peerCtx.get(remotePeerId) === ctx &&
          !ctx.initialNegotiationDone &&
          ctx.negotiationStats.offersRecv === 0 &&
          ctx.pc.signalingState === 'stable' &&
          !ctx.pc.remoteDescription
        ) {
          this.diagLog.log('webrtc', `Fallback offer triggered for ${remotePeerId}`);
          if (!ctx.dc) {
            const dc = ctx.pc.createDataChannel('nullmesh-e2ee', { ordered: true });
            this.wireDataChannel(ctx, dc);
          }
          if (!ctx.fileDc) {
            const fileDc = ctx.pc.createDataChannel('nullmesh-file', { ordered: true });
            this.wireFileDataChannel(ctx, fileDc);
          }
          void this.runNegotiation(ctx, true);
        }
      }, 10_000);
    }

    this.emit();
    return ctx;
  }

  private schedulePeerNegotiation(ctx: PeerConnectionContext, delayMs = 0): void {
    if (ctx.negotiationBackoffTimer !== null) {
      clearTimeout(ctx.negotiationBackoffTimer);
      ctx.negotiationBackoffTimer = null;
    }
    if (delayMs <= 0) {
      void this.runNegotiation(ctx);
      return;
    }
    ctx.negotiationBackoffTimer = window.setTimeout(() => {
      ctx.negotiationBackoffTimer = null;
      if (this.peerCtx.get(ctx.peerId) === ctx && ctx.pc.signalingState !== 'closed') {
        void this.runNegotiation(ctx);
      }
    }, delayMs);
  }

  private attachActiveExtraMedia(ctx: PeerConnectionContext): void {
    if (ctx.extraMediaAttached || ctx.pc.signalingState === 'closed') return;
    ctx.extraMediaAttached = true;

    const camStream = this.capture.getCameraStream();
    const camTrack = camStream?.getVideoTracks()[0];
    if (camTrack && camStream && !ctx.cameraSender) {
      ctx.cameraSender = ctx.pc.addTransceiver(camTrack, {
        direction: 'sendonly',
        streams: [camStream],
      }).sender;
      this.applyCodecPreferences(ctx.cameraSender, ctx.pc);
      this.attachSFrameTransform(ctx.cameraSender, 'encrypt', 'video', ctx.peerId);
    }

    if (!this.supernodeState.active) {
      for (const entry of this.capture.getScreenStreams()) {
        const screenTrack = entry.stream.getVideoTracks()[0];
        if (!screenTrack || ctx.screenSenders.has(entry.streamId)) continue;
        const videoSender = ctx.pc.addTransceiver(screenTrack, {
          direction: 'sendonly',
          streams: [entry.stream],
        }).sender;
        this.applyCodecPreferences(videoSender, ctx.pc);
        this.attachSFrameTransform(videoSender, 'encrypt', 'video', ctx.peerId);

        let audioSender: RTCRtpSender | null = null;
        const sysAudio = entry.stream.getAudioTracks()[0];
        if (sysAudio) {
          audioSender = ctx.pc.addTransceiver(sysAudio, {
            direction: 'sendonly',
            streams: [entry.stream],
          }).sender;
          this.attachSFrameTransform(audioSender, 'encrypt', 'audio', ctx.peerId);
        }

        ctx.screenSenders.set(entry.streamId, {
          streamId: entry.streamId,
          mediaStreamId: entry.stream.id,
          videoSender,
          audioSender,
          lastAppliedEncoding: null,
        });
      }
    }

    const musicTrack = this.musicAudio.getTrack();
    const musicStream = this.musicAudio.getStream();
    if (this.isLocalMusicBotHost() && musicTrack && musicStream && !ctx.musicSender) {
      ctx.musicSender = ctx.pc.addTransceiver(musicTrack, {
        direction: 'sendonly',
        streams: [musicStream],
      }).sender;
      this.attachSFrameTransform(ctx.musicSender, 'encrypt', 'audio', ctx.peerId);
    }
  }

  private async reconcileRemoteEpoch(
    fromPeerId: string,
    remoteEpoch: number,
    canReplyHello: boolean
  ): Promise<void> {
    if (!Number.isInteger(remoteEpoch) || remoteEpoch < 1 || remoteEpoch > 255) return;
    const currentEpoch = this.room?.currentEpoch ?? 1;
    if (remoteEpoch > currentEpoch) {
      this.room?.syncEpoch(remoteEpoch);
      await this.ensureSFrameEpochInstalled(remoteEpoch, true);
      this.diagLog.log('sframe', `Synced to higher remote epoch from ${fromPeerId}`, {
        previousEpoch: currentEpoch,
        newEpoch: remoteEpoch,
      });
    } else if (remoteEpoch < currentEpoch) {
      await this.ensureSFrameEpochInstalled(remoteEpoch, false);
      if (canReplyHello && this.identity && this.room) {
        const totpCode =
          !this.isGuestSession && this.permanentTotpSecret
            ? await computeTotpCode(this.permanentTotpSecret)
            : undefined;
        const guestSframeKey =
          !this.isGuestSession && this.guestPeerIds.has(fromPeerId)
            ? await this.buildGuestSFrameKeyPayload(this.room.currentEpoch)
            : undefined;
        await this.sendBlindSignal(fromPeerId, {
          kind: 'hello',
          displayName: this.displayName,
          x25519PublicKey: this.identity.publicKeyBase64Url,
          epoch: this.room.currentEpoch,
          requestReply: false,
          clientInstanceId: this.clientInstanceId,
          ...(totpCode ? { totpCode } : {}),
          ...(guestSframeKey ? { guestSframeKey } : {}),
        });
      }
    }
  }

  private runNegotiation(
    ctx: PeerConnectionContext,
    forceFallback = false,
    iceRestart = false
  ): Promise<void> {
    ctx.sdpChain = ctx.sdpChain
      .then(async () => {
        if (this.peerCtx.get(ctx.peerId) !== ctx || ctx.pc.signalingState === 'closed') {
          return;
        }
        if (!ctx.readyToNegotiate) return;
        const polite = isPolitePeer(this.localPeerId, ctx.peerId);
        if (!forceFallback && !ctx.initialNegotiationDone && polite) {
          return;
        }
        if (ctx.pc.signalingState !== 'stable') {
          // Only queue a follow-up offer for mid-call changes; initial setup echo shouldn't loop
          if (ctx.initialNegotiationDone) {
            ctx.negotiationQueued = true;
          }
          return;
        }
        if (!ctx.initialNegotiationDone && ctx.negotiationStats.offersSent > 0 && !forceFallback) {
          return;
        }

        ctx.makingOffer = true;
        ctx.negotiationQueued = false;
        try {
          const offer = await ctx.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
          offer.sdp = this.mungeSdp(offer.sdp ?? '');
          await ctx.pc.setLocalDescription(offer);
          ctx.negotiationStats.offersSent++;
          this.diagLog.log(
            'webrtc',
            `Sent SDP offer #${ctx.negotiationStats.offersSent} to ${ctx.peerId}`,
            {
              epoch: this.room?.currentEpoch ?? 1,
              mSections: (ctx.pc.localDescription?.sdp ?? '')
                .split(/\r?\n/)
                .filter((l) => l.startsWith('m=')),
            }
          );
          await this.sendBlindSignal(ctx.peerId, {
            kind: 'sdp',
            sdpType: 'offer',
            sdp: ctx.pc.localDescription?.sdp ?? '',
            x25519PublicKey: this.identity!.publicKeyBase64Url,
            epoch: this.room?.currentEpoch ?? 1,
          });
        } catch (err) {
          this.diagLog.log('error', `SDP createOffer/SLD error for ${ctx.peerId}`, {
            message: err instanceof Error ? err.message : String(err),
            signalingState: ctx.pc.signalingState,
          });
        } finally {
          ctx.makingOffer = false;
        }
      })
      .catch((err) => {
        this.diagLog.log('error', `Negotiation chain error for ${ctx.peerId}`, {
          message: err instanceof Error ? err.message : String(err),
        });
      });
    return ctx.sdpChain;
  }

  private wireDataChannel(ctx: PeerConnectionContext, dc: RTCDataChannel): void {
    ctx.dc = dc;
    dc.onopen = () => {
      this.diagLog.log('webrtc', `DataChannel open with ${ctx.peerId}`);
      void this.sendDataChannelMessage(ctx, {
        kind: 'presence',
        displayName: this.displayName,
        muted: this.audio.isEffectivelyMuted(),
        deafened: this.audio.isDeafened(),
        cameraActive: Boolean(this.capture.getCameraStream()),
        screenSharing: this.slotGuard.isHoldingSlot(this.localPeerId),
      });
      if (this.room) {
        void this.sendDataChannelMessage(ctx, {
          kind: 'epoch-sync',
          epoch: this.room.currentEpoch,
        });
      }
      for (const activeLocalClaim of this.slotGuard.getSlotsForPeer(this.localPeerId)) {
        void this.sendDataChannelMessage(ctx, {
          kind: 'slot-claim',
          claim: activeLocalClaim,
        });
      }
      if (this.localWatchingIds.size > 0) {
        void this.sendDataChannelMessage(ctx, {
          kind: 'watching-streams',
          broadcasterPeerIds: Array.from(this.localWatchingIds),
        });
      }
      if (this.isLocalMusicBotHost()) {
        void this.sendDataChannelMessage(ctx, {
          kind: 'music-state',
          state: this.musicBotState,
        });
      }
      if (this.isLocalParlayFeedHost()) {
        void this.sendDataChannelMessage(ctx, {
          kind: 'parlay-feed-state',
          active: this.parlayFeedState.active,
          hostPeerId: this.parlayFeedState.hostPeerId,
          hostDisplayName: this.parlayFeedState.hostDisplayName,
          games: this.parlayFeedState.games,
          fetchedAtMs: this.parlayFeedState.fetchedAtMs,
        });
      }
      for (const parlay of this.trackedParlays.values()) {
        if (parlay.ownerPeerId === this.localPeerId) {
          void this.sendDataChannelMessage(ctx, {
            kind: 'parlay-upsert',
            parlay,
          });
        }
      }
      if (this.isLocalSupernodeHost() && this.supernodeState.sessionId) {
        void this.sendDataChannelMessage(ctx, {
          kind: 'supernode-state',
          active: true,
          hostPeerId: this.supernodeState.hostPeerId,
          hostDisplayName: this.supernodeState.hostDisplayName,
          sessionId: this.supernodeState.sessionId,
        }).then(() => {
          void window.nullmeshAPI?.supernodeEnsureSubscriber(ctx.peerId);
        });
      }
    };

    dc.onmessage = async (ev) => {
      if (!ctx.pairwiseKey) return;
      try {
        const envelope = JSON.parse(String(ev.data)) as EncryptedEnvelope;
        const payload = await decryptEnvelope<PeerDataChannelPayload>(
          ctx.pairwiseKey,
          envelope,
          `dc:${this.rendezvousToken}:${ctx.peerId}:${this.localPeerId}`,
          { guard: this.replayGuard, streamKey: `dc:${ctx.peerId}` }
        );
        if (!isValidDataChannelPayload(payload)) return;
        await this.handleDataChannelPayload(ctx.peerId, payload);
      } catch {
        // Reject tampered or replayed DataChannel payloads silently
      }
    };
  }

  private wireFileDataChannel(ctx: PeerConnectionContext, dc: RTCDataChannel): void {
    ctx.fileDc = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      this.diagLog.log('webrtc', `File DataChannel open with ${ctx.peerId}`);
    };
    dc.onclose = () => {
      this.handleFileDataChannelClosed(ctx.peerId);
    };
    dc.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      const frame = new Uint8Array(ev.data);
      ctx.fileRxChain = ctx.fileRxChain
        .then(async () => {
          await this.handleIncomingFileChunk(ctx, frame);
        })
        .catch(() => {});
    };
  }

  private async sendDataChannelMessage(
    ctx: PeerConnectionContext,
    payload: PeerDataChannelPayload
  ): Promise<void> {
    if (!ctx.dc || ctx.dc.readyState !== 'open' || !ctx.pairwiseKey) return;
    const envelope = await encryptEnvelope(
      ctx.pairwiseKey,
      payload,
      `dc:${this.rendezvousToken}:${this.localPeerId}:${ctx.peerId}`,
      this.txDataSeq++
    );
    ctx.dc.send(JSON.stringify(envelope));
  }

  private async broadcastDataChannel(payload: PeerDataChannelPayload): Promise<void> {
    await Promise.all(
      Array.from(this.peerCtx.values()).map((ctx) => this.sendDataChannelMessage(ctx, payload))
    );
  }

  private async handleDataChannelPayload(
    fromPeerId: string,
    payload: PeerDataChannelPayload
  ): Promise<void> {
    switch (payload.kind) {
      case 'chat': {
        const senderName = this.room?.getPeer(fromPeerId)?.displayName ?? fromPeerId;
        const parsedCmd = parseMusicCommand(payload.text);
        this.chatStore.push({
          id: payload.id,
          senderId: fromPeerId,
          senderName,
          text: payload.text,
          timestampMs: payload.timestampMs,
          channel: parsedCmd ? 'music' : 'chat',
        });
        if (!parsedCmd && doesMessageMentionUser(payload.text, this.displayName)) {
          this.playSoundCue('mention');
          void window.nullmeshAPI?.flashAttention().catch(() => {});
        } else if (!parsedCmd && !payload.text.trim().startsWith('!')) {
          this.playSoundCue('chat');
        }
        this.emit();
        if (this.isLocalMusicBotHost() && parsedCmd) {
          void this.enqueueMusicTask(() => this.handleMusicCommand(parsedCmd, senderName));
        }
        break;
      }
      case 'chat-img-chunk': {
        const now = performance.now();
        for (const [key, entry] of this.pendingImageChunks.entries()) {
          if (now - entry.createdAtMs > 30_000) {
            this.pendingImageChunks.delete(key);
          }
        }
        const compositeKey = `${fromPeerId}:${payload.id}`;
        let entry = this.pendingImageChunks.get(compositeKey);
        if (!entry) {
          if (this.pendingImageChunks.size >= 16) {
            const oldestKey = this.pendingImageChunks.keys().next().value;
            if (oldestKey) this.pendingImageChunks.delete(oldestKey);
          }
          entry = {
            senderId: fromPeerId,
            senderName: this.room?.getPeer(fromPeerId)?.displayName ?? fromPeerId,
            caption: payload.caption,
            totalChunks: payload.totalChunks,
            timestampMs: payload.timestampMs,
            received: 0,
            chunks: new Array<string | undefined>(payload.totalChunks),
            createdAtMs: now,
          };
          this.pendingImageChunks.set(compositeKey, entry);
        }
        if (entry.chunks[payload.chunkIndex] === undefined && payload.totalChunks === entry.totalChunks) {
          entry.chunks[payload.chunkIndex] = payload.data;
          entry.received++;
        }
        if (entry.received === entry.totalChunks) {
          this.pendingImageChunks.delete(compositeKey);
          const fullUrl = entry.chunks.join('');
          if (fullUrl.startsWith('data:image/') && fullUrl.length <= 1_150_000) {
            this.chatStore.push({
              id: payload.id,
              senderId: entry.senderId,
              senderName: entry.senderName,
              text: entry.caption,
              timestampMs: entry.timestampMs,
              imageDataUrl: fullUrl,
            });
            if (entry.caption && doesMessageMentionUser(entry.caption, this.displayName)) {
              this.playSoundCue('mention');
              void window.nullmeshAPI?.flashAttention().catch(() => {});
            } else {
              this.playSoundCue('chat');
            }
            this.emit();
          }
        }
        break;
      }
      case 'presence': {
        this.room?.updatePeer(fromPeerId, {
          displayName: payload.displayName,
          muted: payload.muted,
          deafened: payload.deafened,
          cameraActive: payload.cameraActive,
          screenSharing: payload.screenSharing,
        });
        this.emit();
        break;
      }
      case 'slot-claim': {
        const claimKey = getSlotKey(payload.claim);
        const wasHolding = this.slotGuard.isHoldingSlot(payload.claim.peerId, payload.claim.streamId);
        const res = this.slotGuard.applyRemoteClaim(payload.claim);
        if (res.evictedPeerId === this.localPeerId) {
          void this.stopScreenShare(res.evictedStreamId ?? undefined);
        }
        this.room?.updatePeer(fromPeerId, {
          screenSharing: this.slotGuard.isHoldingSlot(fromPeerId),
        });
        if (payload.claim.mediaStreamId) {
          const ctx = this.peerCtx.get(fromPeerId);
          const audioTrackIds = ctx?.remoteScreenAudioByMediaStreamId.get(
            payload.claim.mediaStreamId
          );
          if (audioTrackIds) {
            const vol = this.getEffectiveStreamVolume(claimKey, fromPeerId);
            for (const tid of audioTrackIds) {
              this.audio.setRemoteTrackStreamKey(fromPeerId, tid, claimKey, vol);
            }
          }
        }
        if (res.accepted && !wasHolding) {
          this.playSoundCue('stream-start');
        }
        this.emit();
        break;
      }
      case 'slot-release': {
        const ctx = this.peerCtx.get(fromPeerId);
        const releasedClaim = payload.streamId
          ? this.slotGuard
              .getSlotsForPeer(payload.peerId)
              .find((c) => getSlotKey(c) === payload.streamId)
          : undefined;
        this.slotGuard.releaseSlot(payload.peerId, payload.streamId);
        const stillSharing = this.slotGuard.isHoldingSlot(fromPeerId);
        this.room?.updatePeer(fromPeerId, { screenSharing: stillSharing });

        if (ctx) {
          if (payload.streamId) {
            const targetMediaId = releasedClaim?.mediaStreamId;
            if (targetMediaId) {
              ctx.remoteScreenStreams.delete(targetMediaId);
              const audioIds = ctx.remoteScreenAudioByMediaStreamId.get(targetMediaId);
              if (audioIds) {
                for (const tid of audioIds) {
                  ctx.remoteStreamAudioTrackIds.delete(tid);
                  const oldTrack = ctx.remoteAudioStream
                    .getAudioTracks()
                    .find((t) => t.id === tid);
                  if (oldTrack) ctx.remoteAudioStream.removeTrack(oldTrack);
                  this.audio.detachRemotePeerTrack(fromPeerId, tid);
                }
                ctx.remoteScreenAudioByMediaStreamId.delete(targetMediaId);
              }
            }
          } else {
            ctx.remoteScreenStreams.clear();
            ctx.remoteScreenAudioByMediaStreamId.clear();
            for (const oldTrackId of Array.from(ctx.remoteStreamAudioTrackIds)) {
              ctx.remoteStreamAudioTrackIds.delete(oldTrackId);
              const oldTrack = ctx.remoteAudioStream
                .getAudioTracks()
                .find((t) => t.id === oldTrackId);
              if (oldTrack) {
                ctx.remoteAudioStream.removeTrack(oldTrack);
              }
              this.audio.detachRemotePeerTrack(fromPeerId, oldTrackId);
            }
          }
        }
        this.emit();
        break;
      }
      case 'slot-limit': {
        const evicted = this.slotGuard.setMaxSlots(payload.maxSlots);
        for (const c of evicted) {
          if (c.peerId === this.localPeerId) {
            await this.stopScreenShare(c.streamId);
          }
        }
        this.emit();
        break;
      }
      case 'viewer-quality': {
        this.bandwidth.setViewerQualityRequest(fromPeerId, {
          presetId: payload.presetId,
          maxWidth: payload.maxWidth,
          maxHeight: payload.maxHeight,
          maxFps: payload.maxFps,
          maxBitrateKbps: payload.maxBitrateKbps,
        });
        await this.applySenderBitrateForPeer(fromPeerId);
        this.emit();
        break;
      }
      case 'epoch-sync': {
        await this.reconcileRemoteEpoch(fromPeerId, payload.epoch, false);
        break;
      }
      case 'watching-streams': {
        this.remoteWatching.set(fromPeerId, new Set(payload.broadcasterPeerIds));
        this.remoteWatchingUpdatedAt.set(fromPeerId, performance.now());
        void this.applySenderBitrateForPeer(fromPeerId);
        this.emit();
        break;
      }
      case 'music-state': {
        this.musicBotState = payload.state;
        const ctx = this.peerCtx.get(fromPeerId);
        if (ctx && payload.state.active && payload.state.musicTrackId) {
          const trackId = payload.state.musicTrackId;
          const matchingTrack = ctx.remoteAudioStream
            .getAudioTracks()
            .find((t) => t.id === trackId);
          if (matchingTrack) {
            ctx.remoteStreamAudioTrackIds.delete(trackId);
            ctx.remoteMusicTrackIds.add(trackId);
            this.audio.reclassifyRemoteTrack(
              fromPeerId,
              trackId,
              'music',
              this.getEffectiveMusicVolume()
            );
          }
        }
        this.emit();
        break;
      }
      case 'music-notice': {
        this.chatStore.push({
          id: payload.id,
          senderId: 'music-bot',
          senderName: 'Music Bot',
          text: payload.text,
          timestampMs: payload.timestampMs,
          system: true,
          channel: 'music',
        });
        this.emit();
        break;
      }
      case 'stream-overlay': {
        const senderName = this.room?.getPeer(fromPeerId)?.displayName ?? fromPeerId;
        this.pushStreamOverlayItem({
          id: randomId('ov'),
          broadcasterPeerId: payload.broadcasterPeerId,
          senderId: fromPeerId,
          senderName,
          overlayType: payload.overlayType,
          color: payload.color,
          points: payload.points,
          timestampMs: payload.timestampMs,
        });
        break;
      }
      case 'soundboard-play': {
        const senderName = this.room?.getPeer(fromPeerId)?.displayName ?? fromPeerId;
        this.soundboard.setVolume(
          this.soundboardVolumePct,
          this.soundboardMuted,
          this.audio.isDeafened()
        );
        void this.soundboard
          .play(payload.clipId, this.remoteSoundboardCache.get(payload.clipId))
          .then((res) => {
            if (!res.ok) {
              this.diagLog.log('audio', `Remote soundboard play failed: ${payload.name}`, {
                fromPeerId,
                error: res.error ?? 'Unknown error',
              });
            }
          });
        this.lastSoundboardNotice = {
          clipName: payload.name,
          senderName,
          timestampMs: payload.timestampMs,
        };
        this.emit();
        break;
      }
      case 'soundboard-chunk': {
        const now = performance.now();
        for (const [k, v] of this.pendingSoundboardChunks.entries()) {
          if (now - v.createdAtMs > 30_000) this.pendingSoundboardChunks.delete(k);
        }
        const key = `${fromPeerId}:${payload.clipId}:${payload.timestampMs}`;
        let entry = this.pendingSoundboardChunks.get(key);
        if (!entry) {
          if (this.pendingSoundboardChunks.size >= 16) {
            const oldestKey = this.pendingSoundboardChunks.keys().next().value;
            if (oldestKey) this.pendingSoundboardChunks.delete(oldestKey);
          }
          entry = {
            senderId: fromPeerId,
            senderName: this.room?.getPeer(fromPeerId)?.displayName ?? fromPeerId,
            clipId: payload.clipId,
            name: payload.name,
            totalChunks: payload.totalChunks,
            timestampMs: payload.timestampMs,
            received: 0,
            chunks: new Array<string | undefined>(payload.totalChunks),
            createdAtMs: now,
          };
          this.pendingSoundboardChunks.set(key, entry);
        }
        if (entry.chunks[payload.chunkIndex] === undefined && payload.totalChunks === entry.totalChunks) {
          entry.chunks[payload.chunkIndex] = payload.data;
          entry.received++;
        }
        if (entry.received === entry.totalChunks) {
          this.pendingSoundboardChunks.delete(key);
          const fullUrl = entry.chunks.join('');
          if (fullUrl.startsWith('data:audio/') && fullUrl.length <= 1_100_000) {
            if (this.remoteSoundboardCache.size >= 32) {
              const oldestClip = this.remoteSoundboardCache.keys().next().value;
              if (oldestClip) this.remoteSoundboardCache.delete(oldestClip);
            }
            this.remoteSoundboardCache.set(payload.clipId, fullUrl);
            this.soundboard.setVolume(
              this.soundboardVolumePct,
              this.soundboardMuted,
              this.audio.isDeafened()
            );
            void this.soundboard.play(payload.clipId, fullUrl).then((res) => {
              if (!res.ok) {
                this.diagLog.log('audio', `Remote soundboard chunk play failed: ${entry.name}`, {
                  fromPeerId,
                  error: res.error ?? 'Unknown error',
                });
              }
            });
            this.lastSoundboardNotice = {
              clipName: entry.name,
              senderName: entry.senderName,
              timestampMs: entry.timestampMs,
            };
            this.emit();
          }
        }
        break;
      }
      case 'file-offer': {
        if (this.fileTransfers.has(payload.transferId)) break;
        const senderName = this.room?.getPeer(fromPeerId)?.displayName ?? fromPeerId;
        const caption = payload.caption?.trim().slice(0, 500) ?? '';
        this.fileTransfers.set(payload.transferId, {
          transferId: payload.transferId,
          direction: 'receive',
          senderId: fromPeerId,
          senderName,
          fileName: payload.fileName,
          fileSize: payload.fileSize,
          mimeType: payload.mimeType || 'application/octet-stream',
          totalChunks: payload.totalChunks,
          chunkSize: payload.chunkSize,
          caption,
          timestampMs: payload.timestampMs,
          mode: null,
          status: 'offered',
          bytesTransferred: 0,
          speedBytesPerSec: 0,
          verifiedSha256: false,
          errorMessage: null,
          savedFileName: null,
          file: null,
          revoked: false,
          activeReceivers: new Map(),
          completedPeers: new Set(),
          expectedChunkIndex: 0,
          startedAtMs: 0,
          diskStreamId: null,
          ramChunks: null,
          finalizing: false,
        });
        try {
          this.chatStore.push({
            id: randomId('file'),
            senderId: fromPeerId,
            senderName,
            text: caption,
            timestampMs: payload.timestampMs,
            channel: 'chat',
            fileTransferId: payload.transferId,
          });
        } catch {
          // ignore invalid caption length
        }
        this.emitFileProgressThrottled(true);
        break;
      }
      case 'file-accept': {
        const ft = this.fileTransfers.get(payload.transferId);
        if (!ft || ft.direction !== 'send' || ft.revoked || !ft.file) break;
        if (ft.activeReceivers.has(fromPeerId)) break;
        void this.streamFileToPeer(payload.transferId, fromPeerId);
        break;
      }
      case 'file-complete': {
        const ft = this.fileTransfers.get(payload.transferId);
        if (!ft || ft.direction !== 'receive' || ft.senderId !== fromPeerId) break;
        ft.pendingCompleteSha256 = payload.sha256;
        if (ft.status === 'transferring' && ft.expectedChunkIndex === ft.totalChunks) {
          await this.finalizeCompletedReceiveTransfer(ft);
        } else if (
          (ft.status === 'completed-ram' || ft.status === 'completed-disk') &&
          payload.sha256 &&
          ft.actualSha256
        ) {
          if (ft.actualSha256 === payload.sha256) {
            ft.verifiedSha256 = true;
          } else {
            ft.status = 'error';
            ft.errorMessage = 'SHA-256 verification failed';
          }
          this.emitFileProgressThrottled(true);
        } else if (
          (ft.status === 'completed-ram' || ft.status === 'completed-disk') &&
          payload.sha256 &&
          !ft.actualSha256 &&
          ft.mode === 'ram' &&
          ft.ramChunks &&
          ft.fileSize <= 100 * 1024 * 1024
        ) {
          const digest = await this.computeChunksSha256(ft.ramChunks, ft.fileSize);
          ft.actualSha256 = digest;
          if (digest === payload.sha256) {
            ft.verifiedSha256 = true;
          } else {
            ft.status = 'error';
            ft.errorMessage = 'SHA-256 verification failed';
          }
          this.emitFileProgressThrottled(true);
        }
        break;
      }
      case 'file-cancel': {
        const ft = this.fileTransfers.get(payload.transferId);
        if (!ft) break;
        if (ft.direction === 'send') {
          const rec = ft.activeReceivers.get(fromPeerId);
          if (rec) {
            rec.abortController.abort();
            ft.activeReceivers.delete(fromPeerId);
            if (ft.activeReceivers.size === 0 && ft.status === 'transferring') {
              ft.status = ft.completedPeers.size > 0 ? 'completed-sent' : 'offered';
            }
            this.emitFileProgressThrottled(true);
          }
        } else if (ft.senderId === fromPeerId) {
          await this.abortReceiveStorage(ft);
          if (ft.status === 'offered' || ft.status === 'transferring') {
            ft.status = 'cancelled';
            ft.errorMessage = payload.reason ?? 'Sender stopped sharing';
            this.emitFileProgressThrottled(true);
          }
        }
        break;
      }
      case 'parlay-upsert': {
        this.trackedParlays.set(payload.parlay.id, payload.parlay);
        this.emit();
        this.syncFilteredParlayGamesIfHost(payload.parlay.sport);
        break;
      }
      case 'parlay-remove': {
        const existing = this.trackedParlays.get(payload.parlayId);
        if (existing && (existing.ownerPeerId === fromPeerId || fromPeerId === this.localPeerId)) {
          this.trackedParlays.delete(payload.parlayId);
          this.emit();
          this.syncFilteredParlayGamesIfHost();
        }
        break;
      }
      case 'parlay-feed-state': {
        if (this.isLocalParlayFeedHost()) break;
        if (!payload.active) {
          if (this.parlayFeedState.hostPeerId === fromPeerId) {
            this.parlayFeedState = {
              active: false,
              hostPeerId: null,
              hostDisplayName: null,
              games: [],
              fetchedAtMs: null,
              refreshing: false,
              error: null,
            };
            this.emit();
          }
          break;
        }
        this.parlayFeedState = {
          active: true,
          hostPeerId: fromPeerId,
          hostDisplayName:
            payload.hostDisplayName ?? this.room?.getPeer(fromPeerId)?.displayName ?? 'Peer',
          games: payload.games,
          fetchedAtMs: payload.fetchedAtMs,
          refreshing: false,
          error: null,
        };
        this.emit();
        break;
      }
      case 'parlay-feed-refresh-req': {
        if (!this.isLocalParlayFeedHost()) break;
        const now = Date.now();
        if (now - this.lastParlayRemoteRefreshMs >= 4000) {
          this.lastParlayRemoteRefreshMs = now;
          void this.refreshParlayFeedAsHost();
        }
        break;
      }
      case 'supernode-state': {
        if (payload.active) {
          if (this.isLocalSupernodeHost()) break;
          if (!payload.hostPeerId || !payload.sessionId) break;
          if (this.supernodeState.sessionId !== payload.sessionId) {
            this.teardownSfuPeerConnections();
          }
          this.supernodeState = {
            active: true,
            hostPeerId: payload.hostPeerId,
            hostDisplayName:
              payload.hostDisplayName ?? this.room?.getPeer(fromPeerId)?.displayName ?? 'Host',
            sessionId: payload.sessionId,
            relayedStreams: 0,
            connectedSubscribers: 0,
            relayOutboundKbps: 0,
            error: null,
          };
          this.clearDirectScreenSenders();
          this.sendSupernodeWatchUpdate();
          await this.syncSfuPublisherTracks(true);
          this.emit();
        } else if (fromPeerId === this.supernodeState.hostPeerId) {
          await this.handleSupernodeEnded('Supernode stopped — resumed Direct P2P.');
        }
        break;
      }
      case 'supernode-signal': {
        if (this.isLocalSupernodeHost()) {
          if (payload.sessionId === this.supernodeState.sessionId && window.nullmeshAPI?.supernodeSignal) {
            await window.nullmeshAPI.supernodeSignal({
              fromPeerId,
              signal: {
                sessionId: payload.sessionId,
                channel: payload.channel,
                signalType: payload.signalType,
                sdp: payload.sdp,
                candidate: payload.candidate,
                streams: payload.streams,
              },
            });
          }
        } else {
          await this.handleIncomingSupernodeSignal({
            sessionId: payload.sessionId,
            channel: payload.channel,
            signalType: payload.signalType,
            sdp: payload.sdp,
            candidate: payload.candidate,
            streams: payload.streams,
          });
        }
        break;
      }
      case 'supernode-watch': {
        if (this.isLocalSupernodeHost() && payload.sessionId === this.supernodeState.sessionId) {
          await window.nullmeshAPI?.supernodeSetWatch({
            peerId: fromPeerId,
            hiddenStreamIds: payload.hiddenStreamIds,
          });
        }
        break;
      }
    }
  }

  private attachTransceiverReceiverDecrypt(
    pc: RTCPeerConnection,
    sender: RTCRtpSender,
    kind: 'audio' | 'video',
    remotePeerId: string
  ): void {
    const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
    if (transceiver?.receiver) {
      this.attachSFrameTransform(transceiver.receiver, 'decrypt', kind, remotePeerId);
    }
  }

  private verifyPeerSFrameTransforms(ctx: PeerConnectionContext): void {
    if (!this.sframeWorker || typeof globalThis.RTCRtpScriptTransform !== 'function') {
      return;
    }
    for (const sender of ctx.pc.getSenders()) {
      const hasTransform = Boolean((sender as { transform?: unknown }).transform);
      if (sender.track && !hasTransform) {
        this.transformedEndpoints.delete(sender);
        this.attachSFrameTransform(
          sender,
          'encrypt',
          sender.track.kind === 'video' ? 'video' : 'audio',
          ctx.peerId
        );
      }
    }
    for (const receiver of ctx.pc.getReceivers()) {
      const hasTransform = Boolean((receiver as { transform?: unknown }).transform);
      if (receiver.track && !hasTransform) {
        this.transformedEndpoints.delete(receiver);
        this.attachSFrameTransform(
          receiver,
          'decrypt',
          receiver.track.kind === 'video' ? 'video' : 'audio',
          ctx.peerId
        );
      }
    }
  }

  private attachSFrameTransform(
    transceiverEndpoint: RTCRtpSender | RTCRtpReceiver,
    mode: 'encrypt' | 'decrypt',
    kind: 'audio' | 'video',
    remotePeerId: string
  ): void {
    const useScriptTransform = Boolean(
      this.sframeWorker && typeof globalThis.RTCRtpScriptTransform === 'function'
    );
    if (this.transformedEndpoints.has(transceiverEndpoint)) {
      if (!useScriptTransform || Boolean((transceiverEndpoint as { transform?: unknown }).transform)) {
        return;
      }
      // Endpoint lost its RTCRtpScriptTransform (e.g. after SDP rollback) — re-attach
      this.transformedEndpoints.delete(transceiverEndpoint);
    }
    this.transformedEndpoints.add(transceiverEndpoint);

    if (useScriptTransform && this.sframeWorker) {
      try {
        transceiverEndpoint.transform = new globalThis.RTCRtpScriptTransform(this.sframeWorker, {
          mode,
          kind,
          peerId: remotePeerId,
          localPeerId: this.localPeerId,
        });
        this.diagLog.log('sframe', `Attached RTCRtpScriptTransform (${mode}/${kind})`, {
          peerId: remotePeerId,
        });
        return;
      } catch (err) {
        this.transformedEndpoints.delete(transceiverEndpoint);
        this.diagLog.log('error', `RTCRtpScriptTransform attach failed (${mode}/${kind})`, {
          peerId: remotePeerId,
          message: err instanceof Error ? err.message : String(err),
        });
        // Fallback to createEncodedStreams below if available
      }
    }

    if (typeof transceiverEndpoint.createEncodedStreams !== 'function') {
      this.transformedEndpoints.delete(transceiverEndpoint);
      return;
    }

    try {
      const { readable, writable } = transceiverEndpoint.createEncodedStreams();
      this.transformedEndpoints.add(transceiverEndpoint);

      if (this.sframeWorker) {
        try {
          this.sframeWorker.postMessage(
            {
              type: 'encoded-streams',
              readable,
              writable,
              mode,
              kind,
              peerId: remotePeerId,
              localPeerId: this.localPeerId,
            } satisfies SFrameWorkerCommand,
            [readable as unknown as Transferable, writable as unknown as Transferable]
          );
          this.diagLog.log('sframe', `Attached worker createEncodedStreams (${mode}/${kind})`, {
            peerId: remotePeerId,
          });
          return;
        } catch (workerErr) {
          this.diagLog.log(
            'error',
            `Worker stream transfer failed (${mode}/${kind}); falling back to main thread`,
            {
              peerId: remotePeerId,
              msg: workerErr instanceof Error ? workerErr.message : String(workerErr),
            }
          );
        }
      }

      if (!this.localSframeEngine && this.roomSecret) {
        this.localSframeEngine = new SFrameCryptoEngine();
        void this.ensureSFrameEpochInstalled(this.room?.currentEpoch ?? 1, true);
      }
      const engine = this.localSframeEngine;
      if (!engine) {
        this.transformedEndpoints.delete(transceiverEndpoint);
        return;
      }

      this.diagLog.log('sframe', `Attached createEncodedStreams (${mode}/${kind})`, {
        peerId: remotePeerId,
      });
      const headerLen = 0;
      const scopedSenderId =
        mode === 'encrypt' ? `${this.localPeerId}:${kind}` : `${remotePeerId}:${kind}`;
      const replayScope =
        mode === 'decrypt'
          ? `${scopedSenderId}:fb-${++this.nextFallbackTransformId}`
          : scopedSenderId;
      const stats = this.sframeStats;
      const diag = this.diagLog;
      let loggedErrs = 0;

      const transform = new TransformStream<
        RTCEncodedAudioFrame | RTCEncodedVideoFrame,
        RTCEncodedAudioFrame | RTCEncodedVideoFrame
      >({
        async transform(frame, controller) {
          const bytes = new Uint8Array(frame.data);
          if (bytes.byteLength === 0) {
            controller.enqueue(frame);
            return;
          }

          if (mode === 'encrypt') {
            if (!engine.hasEpoch(engine.currentEpoch)) {
              return;
            }
            try {
              const encrypted =
                kind === 'video'
                  ? await encryptVideoFrame(engine, bytes, scopedSenderId)
                  : await engine.encryptFrame(bytes, scopedSenderId, headerLen);
              const outBuf = new ArrayBuffer(encrypted.byteLength);
              new Uint8Array(outBuf).set(encrypted);
              frame.data = outBuf;
              stats.encOk++;
              controller.enqueue(frame);
            } catch (err) {
              stats.encErr++;
              const msg = err instanceof Error ? err.message : String(err);
              stats.lastEncErr = msg;
              if (loggedErrs < 8) {
                loggedErrs++;
                diag.log('sframe', `Encrypt failed (${kind} -> ${remotePeerId})`, { msg });
              }
            }
          } else {
            try {
              const plain =
                kind === 'video'
                  ? await decryptVideoFrame(engine, bytes, scopedSenderId, replayScope)
                  : (await engine.decryptFrame(bytes, scopedSenderId, headerLen, replayScope)).frame;
              const outBuf = new ArrayBuffer(plain.byteLength);
              new Uint8Array(outBuf).set(plain);
              plain.fill(0);
              frame.data = outBuf;
              stats.decOk++;
              controller.enqueue(frame);
            } catch (err) {
              stats.decErr++;
              const msg = err instanceof Error ? err.message : String(err);
              stats.lastDecErr = msg;
              if (loggedErrs < 8) {
                loggedErrs++;
                diag.log('sframe', `Decrypt failed (${kind} <- ${remotePeerId})`, {
                  msg,
                  bytesLen: bytes.byteLength,
                  b0: bytes[0],
                  b1: bytes[1],
                  activeEpoch: engine.currentEpoch,
                });
              }
            }
          }
        },
      });

      void readable.pipeThrough(transform).pipeTo(writable).catch(() => {
        // Stream closed on track teardown
      });
    } catch (err) {
      this.diagLog.log('error', `createEncodedStreams attach failed (${mode}/${kind})`, {
        peerId: remotePeerId,
        msg: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private applyCodecPreferences(
    sender: RTCRtpSender,
    pcOverride?: RTCPeerConnection
  ): void {
    try {
      const caps = RTCRtpSender.getCapabilities?.('video');
      if (!caps || !caps.codecs) return;
      const ordered = orderVideoCodecs(caps.codecs, this.preferredCodec);
      const pc =
        pcOverride ??
        Array.from(this.peerCtx.values()).find(
          (c) =>
            c.cameraSender === sender ||
            Array.from(c.screenSenders.values()).some((s) => s.videoSender === sender)
        )?.pc;
      const transceiver = pc?.getTransceivers().find((t) => t.sender === sender);
      if (transceiver && typeof transceiver.setCodecPreferences === 'function') {
        transceiver.setCodecPreferences(ordered);
      }
    } catch {
      // Fallback to SDP codec prioritization
    }
  }

  private mungeSdp(sdp: string, prioritizeVideo = true): string {
    let out = prioritizeVideo ? prioritizeVideoCodecInSdp(sdp, this.preferredCodec) : sdp;
    out = optimizeOpusSdp(out, this.audioProfileId);
    return out;
  }

  async sendChatMessage(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || !this.connected) return;
    const id = randomId('msg');
    const timestampMs = Date.now();
    const parsedCmd = parseMusicCommand(trimmed);
    this.chatStore.push({
      id,
      senderId: this.localPeerId,
      senderName: this.displayName,
      text: trimmed,
      timestampMs,
      channel: parsedCmd ? 'music' : 'chat',
    });
    this.emit();

    await this.broadcastDataChannel({
      kind: 'chat',
      id,
      text: trimmed,
      timestampMs,
    });

    if (this.isLocalMusicBotHost() && parsedCmd) {
      void this.enqueueMusicTask(() => this.handleMusicCommand(parsedCmd, this.displayName));
    }
  }

  async sendChatImage(imageDataUrl: string, caption = ''): Promise<void> {
    if (!this.connected || !imageDataUrl.startsWith('data:image/') || imageDataUrl.length > 1_100_000) {
      return;
    }
    const id = randomId('img');
    const cleanCaption = caption.trim().slice(0, 500);
    const timestampMs = Date.now();
    this.chatStore.push({
      id,
      senderId: this.localPeerId,
      senderName: this.displayName,
      text: cleanCaption,
      timestampMs,
      imageDataUrl,
    });
    this.emit();

    const chunkSize = 32_000;
    const totalChunks = Math.max(1, Math.ceil(imageDataUrl.length / chunkSize));
    for (let i = 0; i < totalChunks; i++) {
      await this.broadcastDataChannel({
        kind: 'chat-img-chunk',
        id,
        caption: i === 0 ? cleanCaption : '',
        chunkIndex: i,
        totalChunks,
        data: imageDataUrl.slice(i * chunkSize, (i + 1) * chunkSize),
        timestampMs,
      });
    }
  }

  async offerP2PFile(file: File, caption = ''): Promise<void> {
    if (!this.connected) return;
    const transferId = generateTransferId();
    const cleanName = (file.name || 'shared-file').trim().slice(0, 250) || 'shared-file';
    const cleanCaption = caption.trim().slice(0, 500);
    const totalChunks = Math.max(1, Math.ceil(file.size / FILE_CHUNK_SIZE));
    const timestampMs = Date.now();

    this.fileTransfers.set(transferId, {
      transferId,
      direction: 'send',
      senderId: this.localPeerId,
      senderName: this.displayName,
      fileName: cleanName,
      fileSize: file.size,
      mimeType: (file.type || 'application/octet-stream').slice(0, 128),
      totalChunks,
      chunkSize: FILE_CHUNK_SIZE,
      caption: cleanCaption,
      timestampMs,
      mode: null,
      status: 'offered',
      bytesTransferred: 0,
      speedBytesPerSec: 0,
      verifiedSha256: false,
      errorMessage: null,
      savedFileName: null,
      file,
      revoked: false,
      activeReceivers: new Map(),
      completedPeers: new Set(),
      expectedChunkIndex: 0,
      startedAtMs: 0,
      diskStreamId: null,
      ramChunks: null,
      finalizing: false,
    });

    this.chatStore.push({
      id: randomId('file'),
      senderId: this.localPeerId,
      senderName: this.displayName,
      text: cleanCaption,
      timestampMs,
      channel: 'chat',
      fileTransferId: transferId,
    });
    this.emitFileProgressThrottled(true);

    await this.broadcastDataChannel({
      kind: 'file-offer',
      transferId,
      fileName: cleanName,
      fileSize: file.size,
      mimeType: (file.type || 'application/octet-stream').slice(0, 128),
      totalChunks,
      chunkSize: FILE_CHUNK_SIZE,
      ...(cleanCaption ? { caption: cleanCaption } : {}),
      timestampMs,
    });
  }

  async acceptFileTransfer(transferId: string, mode: 'ram' | 'disk-stream'): Promise<void> {
    const ft = this.fileTransfers.get(transferId);
    if (!ft || ft.direction !== 'receive' || ft.status !== 'offered') return;

    const ctx = this.peerCtx.get(ft.senderId);
    if (!ctx || !ctx.pairwiseKey || ctx.fileDc?.readyState !== 'open') {
      ft.status = 'error';
      ft.errorMessage = 'Sender must be connected on NullMesh v0.1.48+ for P2P file transfer';
      this.emitFileProgressThrottled(true);
      return;
    }

    if (mode === 'ram') {
      if (ft.fileSize > MAX_RAM_FILE_BYTES) {
        ft.errorMessage = 'File exceeds 250 MB RAM limit — use Save to Disk (Stream)';
        this.emitFileProgressThrottled(true);
        return;
      }
      ft.ramChunks = [];
      ft.mode = 'ram';
    } else {
      if (!window.nullmeshAPI?.openFileReceiveStream) {
        ft.errorMessage = 'Direct disk streaming is only available in the desktop app';
        this.emitFileProgressThrottled(true);
        return;
      }
      const openRes = await window.nullmeshAPI.openFileReceiveStream({
        suggestedFilename: ft.fileName,
        fileSize: ft.fileSize,
      });
      if (openRes.cancelled) return;
      if (!openRes.accepted || !openRes.streamId) {
        ft.status = 'error';
        ft.errorMessage = openRes.error ?? 'Could not open destination file';
        this.emitFileProgressThrottled(true);
        return;
      }
      ft.diskStreamId = openRes.streamId;
      ft.savedFileName = openRes.savedName ?? ft.fileName;
      ft.mode = 'disk-stream';
    }

    ft.errorMessage = null;
    ft.status = 'transferring';
    ft.expectedChunkIndex = 0;
    ft.bytesTransferred = 0;
    ft.speedBytesPerSec = 0;
    ft.startedAtMs = performance.now();
    this.emitFileProgressThrottled(true);

    await this.sendDataChannelMessage(ctx, {
      kind: 'file-accept',
      transferId,
    });
  }

  declineFileTransfer(transferId: string): void {
    const ft = this.fileTransfers.get(transferId);
    if (!ft || ft.direction !== 'receive' || ft.status !== 'offered') return;
    ft.status = 'declined';
    this.emitFileProgressThrottled(true);
  }

  async cancelFileTransfer(transferId: string): Promise<void> {
    const ft = this.fileTransfers.get(transferId);
    if (!ft) return;
    if (ft.direction === 'send') {
      ft.revoked = true;
      for (const rec of ft.activeReceivers.values()) {
        rec.abortController.abort();
      }
      ft.activeReceivers.clear();
      ft.file = null;
      ft.status = 'cancelled';
      await this.broadcastDataChannel({
        kind: 'file-cancel',
        transferId,
        reason: 'Sender stopped sharing',
      });
    } else {
      await this.abortReceiveStorage(ft);
      ft.status = 'cancelled';
      const ctx = this.peerCtx.get(ft.senderId);
      if (ctx) {
        await this.sendDataChannelMessage(ctx, {
          kind: 'file-cancel',
          transferId,
          reason: 'Cancelled by receiver',
        });
      }
    }
    this.emitFileProgressThrottled(true);
  }

  async saveRamFileTransfer(transferId: string): Promise<void> {
    const ft = this.fileTransfers.get(transferId);
    if (!ft) return;
    let merged: Uint8Array;
    if (ft.direction === 'receive' && ft.status === 'completed-ram' && ft.ramChunks) {
      merged = new Uint8Array(ft.bytesTransferred);
      let offset = 0;
      for (const chunk of ft.ramChunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else if (ft.direction === 'send' && ft.file && !ft.revoked) {
      merged = new Uint8Array(await ft.file.arrayBuffer());
    } else {
      return;
    }
    try {
      if (window.nullmeshAPI?.saveBinaryFile) {
        const res = await window.nullmeshAPI.saveBinaryFile({
          suggestedFilename: ft.fileName,
          bytes: merged,
        });
        if (!res.cancelled && !res.saved && res.error) {
          ft.errorMessage = res.error;
          this.emitFileProgressThrottled(true);
        }
      } else {
        const ab = new ArrayBuffer(merged.byteLength);
        new Uint8Array(ab).set(merged);
        const blob = new Blob([ab], { type: ft.mimeType || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = ft.fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } finally {
      merged.fill(0);
    }
  }

  wipeRamFileTransfer(transferId: string): void {
    const ft = this.fileTransfers.get(transferId);
    if (!ft || ft.direction !== 'receive') return;
    if (ft.ramChunks) {
      for (const c of ft.ramChunks) {
        c.fill(0);
      }
      ft.ramChunks = null;
    }
    ft.status = 'cancelled';
    ft.errorMessage = 'Wiped from RAM';
    this.emitFileProgressThrottled(true);
  }

  private async abortReceiveStorage(
    ft: {
      diskStreamId: string | null;
      ramChunks: Uint8Array[] | null;
    }
  ): Promise<void> {
    if (ft.diskStreamId) {
      const sid = ft.diskStreamId;
      ft.diskStreamId = null;
      await window.nullmeshAPI?.abortFileReceiveStream?.(sid).catch(() => {});
    }
    if (ft.ramChunks) {
      for (const c of ft.ramChunks) {
        c.fill(0);
      }
      ft.ramChunks = null;
    }
  }

  private async computeChunksSha256(chunks: Uint8Array[], totalBytes: number): Promise<string> {
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    const digestBuf = await globalThis.crypto.subtle.digest('SHA-256', merged.buffer);
    merged.fill(0);
    const bytes = new Uint8Array(digestBuf);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i]!.toString(16).padStart(2, '0');
    }
    return hex;
  }

  private async streamFileToPeer(transferId: string, receiverPeerId: string): Promise<void> {
    const ft = this.fileTransfers.get(transferId);
    const ctx = this.peerCtx.get(receiverPeerId);
    const file = ft?.file;
    if (!ft || !file || ft.revoked || !ctx || !ctx.pairwiseKey || !ctx.fileDc) return;

    const fileDc = ctx.fileDc;
    const isFileChannelOpen = (): boolean => fileDc.readyState === 'open';
    if (!isFileChannelOpen()) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 4000);
        const done = () => {
          clearTimeout(timer);
          fileDc.removeEventListener('open', done);
          resolve();
        };
        fileDc.addEventListener('open', done);
      });
      if (!isFileChannelOpen()) return;
    }

    const abortController = new AbortController();
    const rec = { abortController, bytesSent: 0, startedAtMs: performance.now() };
    ft.activeReceivers.set(receiverPeerId, rec);
    ft.status = 'transferring';
    this.emitFileProgressThrottled(true);

    const aadContext = `file:${this.rendezvousToken}:${this.localPeerId}:${receiverPeerId}`;
    const totalChunks = ft.totalChunks;

    try {
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        if (abortController.signal.aborted || ft.revoked || fileDc.readyState !== 'open') {
          return;
        }

        const highWater = this.capture.getScreenStreams().length > 0 ? 192 * 1024 : 512 * 1024;
        fileDc.bufferedAmountLowThreshold = Math.floor(highWater / 2);
        while (fileDc.bufferedAmount >= highWater) {
          if (abortController.signal.aborted || ft.revoked || fileDc.readyState !== 'open') {
            return;
          }
          await new Promise<void>((resolve) => {
            const onLow = () => {
              clearTimeout(timer);
              fileDc.removeEventListener('bufferedamountlow', onLow);
              resolve();
            };
            const timer = window.setTimeout(() => {
              fileDc.removeEventListener('bufferedamountlow', onLow);
              resolve();
            }, 120);
            fileDc.addEventListener('bufferedamountlow', onLow);
          });
        }

        const start = chunkIndex * ft.chunkSize;
        const end = Math.min(file.size, start + ft.chunkSize);
        const sliceBuf = start < end ? await file.slice(start, end).arrayBuffer() : new ArrayBuffer(0);
        const plain = new Uint8Array(sliceBuf);
        const encrypted = await encryptFileChunk(ctx.pairwiseKey, {
          transferId,
          chunkIndex,
          totalChunks,
          plaintext: plain,
          aadContext,
        });
        plain.fill(0);

        if (abortController.signal.aborted || ft.revoked || fileDc.readyState !== 'open') {
          return;
        }

        const wireBuf = new ArrayBuffer(encrypted.byteLength);
        new Uint8Array(wireBuf).set(encrypted);
        fileDc.send(wireBuf);

        rec.bytesSent += end - start;
        let maxBytes = 0;
        let maxSpeed = 0;
        for (const r of ft.activeReceivers.values()) {
          if (r.bytesSent >= maxBytes) maxBytes = r.bytesSent;
          const elapsedSec = Math.max(0.1, (performance.now() - r.startedAtMs) / 1000);
          maxSpeed += r.bytesSent / elapsedSec;
        }
        ft.bytesTransferred = maxBytes;
        ft.speedBytesPerSec = Math.round(maxSpeed);
        this.emitFileProgressThrottled(false);
      }

      let sha256: string | undefined;
      if (file.size <= 100 * 1024 * 1024) {
        const fullBuf = await file.arrayBuffer();
        const digestBuf = await globalThis.crypto.subtle.digest('SHA-256', fullBuf);
        new Uint8Array(fullBuf).fill(0);
        const bytes = new Uint8Array(digestBuf);
        sha256 = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      }

      await this.sendDataChannelMessage(ctx, {
        kind: 'file-complete',
        transferId,
        ...(sha256 ? { sha256 } : {}),
      });

      ft.completedPeers.add(receiverPeerId);
    } catch (err) {
      this.diagLog.log('error', `P2P file send failed (${transferId})`, {
        receiverPeerId,
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      ft.activeReceivers.delete(receiverPeerId);
      if (!ft.revoked) {
        if (ft.activeReceivers.size === 0) {
          ft.status = ft.completedPeers.size > 0 ? 'completed-sent' : 'offered';
          ft.bytesTransferred = ft.completedPeers.size > 0 ? ft.fileSize : 0;
          ft.speedBytesPerSec = 0;
        }
        this.emitFileProgressThrottled(true);
      }
    }
  }

  private async handleIncomingFileChunk(
    ctx: PeerConnectionContext,
    frame: Uint8Array
  ): Promise<void> {
    if (!ctx.pairwiseKey) return;
    let parsed: { transferId: string; chunkIndex: number; totalChunks: number; plaintext: Uint8Array };
    try {
      parsed = await decryptFileChunk(
        ctx.pairwiseKey,
        frame,
        `file:${this.rendezvousToken}:${ctx.peerId}:${this.localPeerId}`
      );
    } catch {
      return;
    }

    const ft = this.fileTransfers.get(parsed.transferId);
    if (!ft || ft.direction !== 'receive' || ft.senderId !== ctx.peerId || ft.status !== 'transferring') {
      parsed.plaintext.fill(0);
      return;
    }

    if (
      parsed.totalChunks !== ft.totalChunks ||
      parsed.chunkIndex !== ft.expectedChunkIndex ||
      ft.bytesTransferred + parsed.plaintext.byteLength > ft.fileSize
    ) {
      parsed.plaintext.fill(0);
      await this.abortReceiveStorage(ft);
      ft.status = 'error';
      ft.errorMessage = 'Out-of-order or invalid file chunk';
      this.emitFileProgressThrottled(true);
      return;
    }

    if (ft.mode === 'disk-stream') {
      if (!ft.diskStreamId || !window.nullmeshAPI?.writeFileReceiveChunk) {
        parsed.plaintext.fill(0);
        ft.status = 'error';
        ft.errorMessage = 'Disk stream unavailable';
        this.emitFileProgressThrottled(true);
        return;
      }
      const writeRes = await window.nullmeshAPI.writeFileReceiveChunk({
        streamId: ft.diskStreamId,
        chunk: parsed.plaintext,
      });
      parsed.plaintext.fill(0);
      if (!writeRes.ok) {
        await this.abortReceiveStorage(ft);
        ft.status = 'error';
        ft.errorMessage = writeRes.error ?? 'Disk write failed';
        this.emitFileProgressThrottled(true);
        return;
      }
      ft.bytesTransferred += parsed.plaintext.byteLength;
    } else {
      if (!ft.ramChunks) {
        parsed.plaintext.fill(0);
        return;
      }
      ft.ramChunks.push(parsed.plaintext);
      ft.bytesTransferred += parsed.plaintext.byteLength;
    }

    ft.expectedChunkIndex++;
    const elapsedSec = Math.max(0.1, (performance.now() - ft.startedAtMs) / 1000);
    ft.speedBytesPerSec = Math.round(ft.bytesTransferred / elapsedSec);

    if (ft.expectedChunkIndex === ft.totalChunks) {
      await this.finalizeCompletedReceiveTransfer(ft);
    } else {
      this.emitFileProgressThrottled(false);
    }
  }

  private async finalizeCompletedReceiveTransfer(ft: FileTransferInternalState): Promise<void> {
    if (ft.finalizing) return;
    ft.finalizing = true;
    try {
      if (ft.bytesTransferred !== ft.fileSize) {
        await this.abortReceiveStorage(ft);
        ft.status = 'error';
        ft.errorMessage = `Size mismatch (${ft.bytesTransferred} / ${ft.fileSize})`;
        this.emitFileProgressThrottled(true);
        return;
      }

      if (ft.mode === 'disk-stream') {
        if (!ft.diskStreamId || !window.nullmeshAPI?.finishFileReceiveStream) {
          ft.status = 'error';
          ft.errorMessage = 'Missing file receive stream';
          this.emitFileProgressThrottled(true);
          return;
        }
        const sid = ft.diskStreamId;
        ft.diskStreamId = null;
        const finRes = await window.nullmeshAPI.finishFileReceiveStream(sid);
        if (!finRes.ok) {
          ft.status = 'error';
          ft.errorMessage = finRes.error ?? 'Failed to finalize saved file';
          this.emitFileProgressThrottled(true);
          return;
        }
        ft.actualSha256 = finRes.sha256;
        if (ft.pendingCompleteSha256 && finRes.sha256) {
          if (finRes.sha256 !== ft.pendingCompleteSha256) {
            ft.status = 'error';
            ft.errorMessage = 'SHA-256 verification failed';
            this.emitFileProgressThrottled(true);
            return;
          }
          ft.verifiedSha256 = true;
        }
        ft.status = 'completed-disk';
      } else {
        if (ft.pendingCompleteSha256 && ft.ramChunks && ft.fileSize <= 100 * 1024 * 1024) {
          const digest = await this.computeChunksSha256(ft.ramChunks, ft.fileSize);
          ft.actualSha256 = digest;
          if (digest !== ft.pendingCompleteSha256) {
            await this.abortReceiveStorage(ft);
            ft.status = 'error';
            ft.errorMessage = 'SHA-256 verification failed';
            this.emitFileProgressThrottled(true);
            return;
          }
          ft.verifiedSha256 = true;
        }
        ft.status = 'completed-ram';
      }
      ft.speedBytesPerSec = 0;
      this.emitFileProgressThrottled(true);
    } finally {
      ft.finalizing = false;
    }
  }

  private handleFileDataChannelClosed(peerId: string): void {
    let changed = false;
    for (const ft of this.fileTransfers.values()) {
      if (ft.direction === 'send') {
        const rec = ft.activeReceivers.get(peerId);
        if (rec) {
          rec.abortController.abort();
          ft.activeReceivers.delete(peerId);
          if (ft.activeReceivers.size === 0 && ft.status === 'transferring') {
            ft.status = ft.completedPeers.size > 0 ? 'completed-sent' : 'offered';
          }
          changed = true;
        }
      } else if (ft.senderId === peerId && ft.status === 'transferring') {
        void this.abortReceiveStorage(ft);
        ft.status = 'error';
        ft.errorMessage = 'Sender disconnected mid-transfer';
        changed = true;
      }
    }
    if (changed) this.emitFileProgressThrottled(true);
  }

  private async wipeAllFileTransfers(clearEntries = true): Promise<void> {
    for (const ft of this.fileTransfers.values()) {
      ft.revoked = true;
      for (const rec of ft.activeReceivers.values()) {
        rec.abortController.abort();
      }
      ft.activeReceivers.clear();
      ft.file = null;
      await this.abortReceiveStorage(ft);
    }
    if (clearEntries) {
      this.fileTransfers.clear();
    }
  }

  async updateDisplayName(nextName: string): Promise<void> {
    const clean = nextName.trim().slice(0, 32);
    if (!clean || clean === this.displayName) return;
    this.displayName = clean;
    if (this.isLocalMusicBotHost()) {
      this.musicBotState = { ...this.musicBotState, hostDisplayName: clean };
      await this.broadcastMusicState();
    }
    await this.broadcastPresence();
    this.emit();
  }

  wipeChatHistory(): number {
    const bytes = this.chatStore.wipe();
    void this.wipeAllFileTransfers(true);
    this.emit();
    return bytes;
  }

  buildOneOffExport(format: 'txt' | 'json'): string {
    return this.chatStore.serializeForOneOffExport(`Room ${this.rendezvousToken.slice(0, 10)}`, format);
  }

  async startScreenShare(options: {
    streamId?: string;
    presetId?: VideoPresetId;
    captureSystemAudio?: boolean;
    sourceId?: string | null;
    sourceKind?: 'screen' | 'window';
    sourceName?: string | null;
    appAudioName?: string | null;
    appAudioPid?: number | null;
  }): Promise<boolean> {
    const existingLocalStreams = this.capture.getScreenStreams();
    if (!options.streamId && existingLocalStreams.length >= 3) {
      this.error = 'You can stream up to 3 concurrent screens or applications at once.';
      this.emit();
      return false;
    }

    const streamId =
      options.streamId ?? `${this.localPeerId}#${++this.localStreamSeq}`;
    const rawLabel = options.sourceName?.trim() || `${this.displayName}'s Screen`;
    const label = rawLabel.length > 36 ? `${rawLabel.slice(0, 35)}…` : rawLabel;

    const claim = this.slotGuard.claimSlot(this.localPeerId, label, streamId);
    if (!claim.granted) {
      this.error = `All ${this.slotGuard.limit} screen-share slots are currently in use.`;
      this.emit();
      return false;
    }

    const presetId = options.presetId ?? this.screenPresetId;
    this.screenPresetId = presetId;
    this.bandwidth.setSourcePreset(presetId);

    try {
      this.error = null;
      const { stream, audioFallbackReason, audioBackend } = await this.capture.startScreenShare({
        streamId,
        label,
        presetId,
        captureSystemAudio: options.captureSystemAudio ?? true,
        sourceId: options.sourceId,
        sourceKind: options.sourceKind,
        sourceName: options.sourceName,
        appAudioName: options.appAudioName,
        appAudioPid: options.appAudioPid,
      });
      this.activeScreenShareOptions = {
        presetId,
        captureSystemAudio: options.captureSystemAudio ?? true,
        sourceId: options.sourceId,
        sourceKind: options.sourceKind,
        sourceName: options.sourceName,
        appAudioName: options.appAudioName,
        appAudioPid: options.appAudioPid,
      };

      const finalizedClaim = this.slotGuard.claimSlot(
        this.localPeerId,
        label,
        streamId,
        stream.id
      );
      const claimToBroadcast = finalizedClaim.granted ? finalizedClaim.claim : claim.claim;

      if (audioFallbackReason) {
        this.diagLog.log('audio', `Screen share (${label}) started without system audio`, {
          streamId,
          audioBackend,
          audioFallbackReason,
        });
        this.chatStore.push({
          id: randomId('sys'),
          senderId: 'system',
          senderName: 'NullMesh',
          text: `Stream "${label}" started without system audio (${audioFallbackReason})`,
          system: true,
        });
      } else if (audioBackend) {
        this.diagLog.log('audio', `Screen share (${label}) system audio active`, {
          streamId,
          audioBackend,
          audioFallbackReason: null,
        });
        this.chatStore.push({
          id: randomId('sys'),
          senderId: 'system',
          senderName: 'NullMesh',
          text: `Stream "${label}" audio active (${audioBackend}, 48 kHz stereo)`,
          system: true,
        });
      }

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (this.capture.getScreenStream(streamId)?.getVideoTracks()[0] === videoTrack) {
            void this.stopScreenShare(streamId);
          }
        };
      }
      if (this.localScreenStartedAtMs === 0) {
        this.localScreenStartedAtMs = performance.now();
      }

      if (this.supernodeState.active) {
        await this.syncSfuPublisherTracks();
      } else {
        for (const ctx of this.peerCtx.values()) {
          const existingSender = ctx.screenSenders.get(streamId);
          let videoSender: RTCRtpSender | null = existingSender?.videoSender ?? null;
          let audioSender: RTCRtpSender | null = existingSender?.audioSender ?? null;

          if (videoTrack) {
            if (videoSender) {
              await videoSender.replaceTrack(videoTrack);
            } else {
              videoSender = ctx.pc.addTransceiver(videoTrack, {
                direction: 'sendonly',
                streams: [stream],
              }).sender;
              this.applyCodecPreferences(videoSender, ctx.pc);
              this.attachSFrameTransform(videoSender, 'encrypt', 'video', ctx.peerId);
            }
          }

          const sysAudio = stream.getAudioTracks()[0];
          if (sysAudio) {
            if (audioSender) {
              await audioSender.replaceTrack(sysAudio);
            } else {
              audioSender = ctx.pc.addTransceiver(sysAudio, {
                direction: 'sendonly',
                streams: [stream],
              }).sender;
              this.attachSFrameTransform(audioSender, 'encrypt', 'audio', ctx.peerId);
            }
          } else if (audioSender) {
            try {
              ctx.pc.removeTrack(audioSender);
            } catch {
              // ignore
            }
            audioSender = null;
          }

          if (videoSender) {
            ctx.screenSenders.set(streamId, {
              streamId,
              mediaStreamId: stream.id,
              videoSender,
              audioSender,
              lastAppliedEncoding: null,
            });
            await this.applySenderBitrateForPeer(ctx.peerId);
          }
        }
      }

      await this.broadcastDataChannel({ kind: 'slot-claim', claim: claimToBroadcast });
      await this.broadcastPresence();
      this.emit();
      return true;
    } catch (err) {
      this.slotGuard.releaseSlot(this.localPeerId, streamId);
      await this.capture.stopScreenShare(streamId);
      this.error = err instanceof Error ? err.message : 'Screen capture cancelled';
      this.emit();
      return false;
    }
  }

  async stopScreenShare(streamId?: string): Promise<void> {
    if (streamId) {
      await this.capture.stopScreenShare(streamId);
      this.slotGuard.releaseSlot(this.localPeerId, streamId);

      for (const ctx of this.peerCtx.values()) {
        const senderState = ctx.screenSenders.get(streamId);
        if (!senderState) continue;
        try {
          ctx.pc.removeTrack(senderState.videoSender);
        } catch {
          // ignore
        }
        if (senderState.audioSender) {
          try {
            ctx.pc.removeTrack(senderState.audioSender);
          } catch {
            // ignore
          }
        }
        ctx.screenSenders.delete(streamId);
      }

      if (this.supernodeState.active) {
        await this.syncSfuPublisherTracks();
      }

      const remaining = this.capture.getScreenStreams();
      if (remaining.length === 0) {
        this.localScreenStartedAtMs = 0;
        this.activeScreenShareOptions = null;
      } else {
        const first = remaining[0]!;
        this.activeScreenShareOptions = {
          presetId: first.presetId,
          captureSystemAudio: first.options.captureSystemAudio,
          sourceId: first.options.sourceId,
          sourceKind: first.options.sourceKind,
          sourceName: first.options.sourceName,
          appAudioName: first.options.appAudioName,
          appAudioPid: first.options.appAudioPid,
        };
      }

      await this.broadcastDataChannel({
        kind: 'slot-release',
        peerId: this.localPeerId,
        streamId,
      });
      await this.broadcastPresence();
      this.emit();
      return;
    }

    this.localScreenStartedAtMs = 0;
    this.activeScreenShareOptions = null;
    await this.capture.stopScreenShare();
    this.slotGuard.releaseSlot(this.localPeerId);

    for (const ctx of this.peerCtx.values()) {
      for (const senderState of ctx.screenSenders.values()) {
        try {
          ctx.pc.removeTrack(senderState.videoSender);
        } catch {
          // ignore
        }
        if (senderState.audioSender) {
          try {
            ctx.pc.removeTrack(senderState.audioSender);
          } catch {
            // ignore
          }
        }
      }
      ctx.screenSenders.clear();
    }

    if (this.supernodeState.active) {
      await this.syncSfuPublisherTracks();
    }

    await this.broadcastDataChannel({ kind: 'slot-release', peerId: this.localPeerId });
    await this.broadcastPresence();
    this.emit();
  }

  async toggleCamera(deviceId?: string): Promise<void> {
    if (this.capture.getCameraStream()) {
      this.capture.stopCamera();
      for (const ctx of this.peerCtx.values()) {
        if (ctx.cameraSender) {
          try {
            ctx.pc.removeTrack(ctx.cameraSender);
          } catch {
            // ignore
          }
          ctx.cameraSender = null;
        }
      }
    } else {
      const stream = await this.capture.startCamera(deviceId);
      const track = stream.getVideoTracks()[0];
      if (track) {
        for (const ctx of this.peerCtx.values()) {
          ctx.cameraSender = ctx.pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] }).sender;
          this.applyCodecPreferences(ctx.cameraSender, ctx.pc);
          this.attachSFrameTransform(ctx.cameraSender, 'encrypt', 'video', ctx.peerId);
        }
      }
    }
    await this.broadcastPresence();
    this.emit();
  }

  /**
   * Viewer-initiated step-down: tells `broadcasterPeerId` to adjust ONLY our
   * peer's RTCRtpSender encoding parameters without degrading other viewers.
   */
  async requestRemoteStreamQuality(
    broadcasterPeerId: string,
    presetId: VideoPresetId | 'auto',
    streamId?: string
  ): Promise<void> {
    const key = streamId ?? broadcasterPeerId;
    this.viewerQualitySelections.set(key, presetId);
    this.viewerQualitySelections.set(broadcasterPeerId, presetId);
    const ctx = this.peerCtx.get(broadcasterPeerId);
    if (!ctx) return;

    const spec =
      presetId === 'auto'
        ? {
            presetId: 'auto' as const,
            maxWidth: 3840,
            maxHeight: 2160,
            maxFps: 144,
            maxBitrateKbps: 28000,
          }
        : {
            presetId,
            maxWidth: VIDEO_PRESETS[presetId].width,
            maxHeight: VIDEO_PRESETS[presetId].height,
            maxFps: VIDEO_PRESETS[presetId].fps,
            maxBitrateKbps: VIDEO_PRESETS[presetId].targetBitrateKbps,
          };

    await this.sendDataChannelMessage(ctx, {
      kind: 'viewer-quality',
      streamId,
      ...spec,
    });
    this.emit();
  }

  private async applySenderBitrateForPeer(peerId: string): Promise<void> {
    const ctx = this.peerCtx.get(peerId);
    if (!ctx || ctx.screenSenders.size === 0) return;
    const streamDivisor = Math.max(1, ctx.screenSenders.size);
    const target = this.bandwidth.computePeerEncodingParams(
      peerId,
      Math.max(1, this.peerCtx.size)
    );
    const watchedSet = this.remoteWatching.get(peerId);
    const watchedUpdatedAt = this.remoteWatchingUpdatedAt.get(peerId) ?? 0;

    for (const senderState of ctx.screenSenders.values()) {
      try {
        const shouldSendVideo = !(
          this.slotGuard.isHoldingSlot(this.localPeerId, senderState.streamId) &&
          watchedSet !== undefined &&
          watchedUpdatedAt > this.localScreenStartedAtMs + 2500 &&
          !watchedSet.has(senderState.streamId) &&
          !watchedSet.has(this.localPeerId) &&
          !watchedSet.has(`${this.localPeerId}:${senderState.mediaStreamId}`)
        );
        const capturedStreams = this.capture.getScreenStreams();
        const streamEntry = capturedStreams.find((s) => s.streamId === senderState.streamId);
        const streamPresetId = streamEntry?.presetId ?? this.screenPresetId;
        const trackSettings = senderState.videoSender.track?.getSettings?.();
        const smartBps = computeSmartStreamBitrateBps(
          Math.round(target.maxBitrateBps / streamDivisor),
          VIDEO_PRESETS[streamPresetId],
          trackSettings?.width,
          trackSettings?.height,
          this.preferredCodec
        );
        const perStreamBitrate = Math.max(250_000, smartBps);

        const prev = senderState.lastAppliedEncoding;
        if (
          prev &&
          prev.active === shouldSendVideo &&
          prev.maxFramerate === target.maxFramerate &&
          prev.scaleResolutionDownBy === target.scaleResolutionDownBy &&
          Math.abs(prev.maxBitrate - perStreamBitrate) < prev.maxBitrate * 0.05
        ) {
          continue;
        }

        const params = senderState.videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0]!.active = shouldSendVideo;
        params.encodings[0]!.maxBitrate = perStreamBitrate;
        params.encodings[0]!.maxFramerate = target.maxFramerate;
        params.encodings[0]!.scaleResolutionDownBy = target.scaleResolutionDownBy;
        await senderState.videoSender.setParameters(params);
        senderState.lastAppliedEncoding = {
          maxBitrate: perStreamBitrate,
          maxFramerate: target.maxFramerate,
          scaleResolutionDownBy: target.scaleResolutionDownBy,
          active: shouldSendVideo,
        };
      } catch {
        // Ignore browser parameter constraints if track is closing
      }
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    this.audio.setMuted(muted);
    this.playSoundCue(muted ? 'mute' : 'unmute');
    await this.broadcastPresence();
    this.emit();
  }

  setPushToMutePressed(pressed: boolean): void {
    const changed = this.audio.setPtmPressed(pressed);
    if (!changed) return;
    if (this.room) {
      void this.broadcastPresence();
    }
    this.emit();
  }

  async setDeafened(deafened: boolean): Promise<void> {
    this.audio.setDeafened(deafened);
    this.playSoundCue(deafened ? 'deafen' : 'undeafen', true);
    this.soundboard.setVolume(this.soundboardVolumePct, this.soundboardMuted, deafened);
    this.musicAudio.setLocalVolume(this.musicBotVolumePct, this.musicBotMuted, deafened);
    if (this.musicBotState.active && this.musicBotState.hostPeerId && !this.isLocalMusicBotHost()) {
      this.audio.setRemotePeerVolume(
        this.musicBotState.hostPeerId,
        this.getEffectiveMusicVolume(),
        'music'
      );
    }
    await this.broadcastPresence();
    this.emit();
  }

  private isLocalMusicBotHost(): boolean {
    return this.musicBotState.active && this.musicBotState.hostPeerId === this.localPeerId;
  }

  private getEffectiveMusicVolume(): number {
    if (this.musicBotMuted || this.audio.isDeafened()) {
      return 0;
    }
    return this.musicBotVolumePct;
  }

  setMusicBotVolume(volumePct: number): void {
    const clamped = Math.max(0, Math.min(200, Math.round(volumePct)));
    this.musicBotVolumePct = clamped;
    if (clamped > 0) {
      this.musicBotMuted = false;
    }
    this.musicAudio.setLocalVolume(
      this.musicBotVolumePct,
      this.musicBotMuted,
      this.audio.isDeafened()
    );
    if (this.musicBotState.active && this.musicBotState.hostPeerId && !this.isLocalMusicBotHost()) {
      this.audio.setRemotePeerVolume(
        this.musicBotState.hostPeerId,
        this.getEffectiveMusicVolume(),
        'music'
      );
    }
    this.emit();
  }

  setMusicBotMuted(muted: boolean): void {
    this.musicBotMuted = muted;
    this.musicAudio.setLocalVolume(
      this.musicBotVolumePct,
      this.musicBotMuted,
      this.audio.isDeafened()
    );
    if (this.musicBotState.active && this.musicBotState.hostPeerId && !this.isLocalMusicBotHost()) {
      this.audio.setRemotePeerVolume(
        this.musicBotState.hostPeerId,
        this.getEffectiveMusicVolume(),
        'music'
      );
    }
    this.emit();
  }

  async sendMusicQuickCommand(commandText: string): Promise<void> {
    await this.sendChatMessage(commandText);
  }

  async startMusicBot(): Promise<{
    ok: boolean;
    error?: string;
    depsMissing?: Array<'yt-dlp' | 'ffmpeg'>;
  }> {
    if (!window.nullmeshAPI?.isElectron) {
      return { ok: false, error: 'YouTube Music Bot requires the NullMesh desktop app.' };
    }
    if (this.musicBotState.active && !this.isLocalMusicBotHost()) {
      return {
        ok: false,
        error: `${this.musicBotState.hostDisplayName ?? 'Another peer'} is already hosting Music Bot.`,
      };
    }
    if (this.isLocalMusicBotHost()) {
      return { ok: true };
    }

    const deps = await window.nullmeshAPI.checkMusicBotDeps();
    if (!deps.ready) {
      return {
        ok: false,
        depsMissing: deps.missing,
        error: `Missing ${deps.missing.join(' and ')} on this PC.`,
      };
    }

    const { track, stream } = await this.musicAudio.start({
      volumePct: this.musicBotVolumePct,
      muted: this.musicBotMuted,
      deafened: this.audio.isDeafened(),
      outputDeviceId: this.audio.getConfig().outputDeviceId,
    });

    this.unsubscribeMusicEvent?.();
    this.unsubscribeMusicEvent = window.nullmeshAPI.onMusicEvent((ev) => {
      if (ev.type === 'flush') {
        this.musicAudio.flushBuffer();
        return;
      }
      if (!this.isLocalMusicBotHost()) return;
      if (ev.type === 'track-ended') {
        void this.enqueueMusicTask(() => this.advanceMusicQueue(false));
      } else if (ev.type === 'error') {
        void this.enqueueMusicTask(async () => {
          await this.postMusicNotice(`Music Bot error: ${ev.message}`);
          await this.advanceMusicQueue(false);
        });
      }
    });

    this.musicBotState = {
      active: true,
      hostPeerId: this.localPeerId,
      hostDisplayName: this.displayName,
      paused: false,
      nowPlaying: null,
      queue: [],
      musicTrackId: track.id,
      musicStreamId: stream.id,
    };

    for (const ctx of this.peerCtx.values()) {
      if (ctx.musicSender) {
        await ctx.musicSender.replaceTrack(track);
      } else {
        ctx.musicSender = ctx.pc.addTransceiver(track, {
          direction: 'sendonly',
          streams: [stream],
        }).sender;
        this.attachSFrameTransform(ctx.musicSender, 'encrypt', 'audio', ctx.peerId);
      }
    }

    await this.broadcastMusicState();
    await this.postMusicNotice(
      'YouTube Music Bot joined! Type !play <song or link> in chat (!help for commands).'
    );
    this.emit();
    return { ok: true };
  }

  async stopMusicBot(announce = true): Promise<void> {
    if (this.unsubscribeMusicEvent) {
      this.unsubscribeMusicEvent();
      this.unsubscribeMusicEvent = null;
    }
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.stopMusicTrack().catch(() => {});
    }
    await this.musicAudio.stop();

    for (const ctx of this.peerCtx.values()) {
      if (ctx.musicSender) {
        try {
          ctx.pc.removeTrack(ctx.musicSender);
        } catch {
          // ignore
        }
        ctx.musicSender = null;
      }
    }

    const wasHost = this.isLocalMusicBotHost();
    this.musicBotState = createInitialMusicBotState();
    this.musicBotBusy = false;

    if (wasHost) {
      await this.broadcastMusicState();
      if (announce) {
        await this.postMusicNotice('Music Bot left the voice channel.');
      }
    }
    this.emit();
  }

  private enqueueMusicTask(fn: () => Promise<void>): Promise<void> {
    this.musicCommandChain = this.musicCommandChain.then(fn).catch((err) => {
      this.diagLog.log('error', 'Music Bot command failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    });
    return this.musicCommandChain;
  }

  private async broadcastMusicState(): Promise<void> {
    await this.broadcastDataChannel({
      kind: 'music-state',
      state: this.musicBotState,
    });
  }

  private async postMusicNotice(text: string): Promise<void> {
    const id = randomId('bot');
    const timestampMs = Date.now();
    this.chatStore.push({
      id,
      senderId: 'music-bot',
      senderName: 'Music Bot',
      text,
      timestampMs,
      system: true,
      channel: 'music',
    });
    this.emit();
    await this.broadcastDataChannel({
      kind: 'music-notice',
      id,
      text,
      timestampMs,
    });
  }

  private async startPlayingTrack(track: MusicTrackInfo): Promise<void> {
    if (!window.nullmeshAPI?.isElectron || !this.isLocalMusicBotHost()) return;
    this.musicAudio.flushBuffer();
    const res = await window.nullmeshAPI.playMusicTrack(track.url);
    if (!res.ok) {
      await this.postMusicNotice(`Failed to stream "${track.title}": ${res.error ?? 'Unknown error'}`);
      await this.advanceMusicQueue(false);
      return;
    }
    this.musicBotState = {
      ...this.musicBotState,
      nowPlaying: track,
      paused: false,
      startedAtMs: Date.now(),
      pausedElapsedSec: 0,
    };
    await this.broadcastMusicState();
    await this.postMusicNotice(
      `Now Playing: ${track.title} (${formatDurationSec(track.durationSec)}) · requested by ${track.requestedBy}`
    );
    this.emit();
  }

  private async advanceMusicQueue(wasSkipped: boolean): Promise<void> {
    if (!this.isLocalMusicBotHost()) return;
    const next = this.musicBotState.queue[0];
    if (next) {
      this.musicBotState = {
        ...this.musicBotState,
        queue: this.musicBotState.queue.slice(1),
      };
      await this.startPlayingTrack(next);
      return;
    }
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.stopMusicTrack().catch(() => {});
    }
    this.musicAudio.flushBuffer();
    this.musicBotState = {
      ...this.musicBotState,
      nowPlaying: null,
      paused: false,
      queue: [],
      startedAtMs: null,
      pausedElapsedSec: 0,
    };
    await this.broadcastMusicState();
    if (wasSkipped) {
      await this.postMusicNotice('Skipped — queue is now empty.');
    }
    this.emit();
  }

  private async handleMusicCommand(cmd: ParsedMusicCommand, senderName: string): Promise<void> {
    if (!this.isLocalMusicBotHost() || !window.nullmeshAPI?.isElectron) return;

    switch (cmd.command) {
      case 'help': {
        await this.postMusicNotice(
          'Commands: !play <song or link> | !skip | !pause | !resume | !queue | !remove <#> | !clear | !stop'
        );
        return;
      }
      case 'play': {
        this.musicBotBusy = true;
        this.emit();
        try {
          const track = await window.nullmeshAPI.resolveMusicTrack(cmd.query, senderName);
          if (!this.isLocalMusicBotHost()) return;
          if (!this.musicBotState.nowPlaying) {
            await this.startPlayingTrack(track);
          } else {
            this.musicBotState = {
              ...this.musicBotState,
              queue: [...this.musicBotState.queue, track],
            };
            await this.broadcastMusicState();
            await this.postMusicNotice(
              `Queued #${this.musicBotState.queue.length}: ${track.title} (${formatDurationSec(track.durationSec)}) · requested by ${senderName}`
            );
            this.emit();
          }
        } catch (err) {
          await this.postMusicNotice(
            `Could not find "${cmd.query}": ${err instanceof Error ? err.message : 'Search failed'}`
          );
        } finally {
          this.musicBotBusy = false;
          this.emit();
        }
        return;
      }
      case 'skip': {
        if (!this.musicBotState.nowPlaying && this.musicBotState.queue.length === 0) {
          await this.postMusicNotice('Nothing is playing right now.');
          return;
        }
        await this.advanceMusicQueue(true);
        return;
      }
      case 'pause': {
        if (!this.musicBotState.nowPlaying || this.musicBotState.paused) return;
        await window.nullmeshAPI.pauseMusicTrack(true);
        const curElapsed =
          (this.musicBotState.pausedElapsedSec ?? 0) +
          (this.musicBotState.startedAtMs
            ? Math.max(0, (Date.now() - this.musicBotState.startedAtMs) / 1000)
            : 0);
        this.musicBotState = {
          ...this.musicBotState,
          paused: true,
          startedAtMs: null,
          pausedElapsedSec: curElapsed,
        };
        await this.broadcastMusicState();
        await this.postMusicNotice(`Paused by ${senderName}.`);
        this.emit();
        return;
      }
      case 'resume': {
        if (!this.musicBotState.nowPlaying || !this.musicBotState.paused) return;
        await window.nullmeshAPI.pauseMusicTrack(false);
        this.musicBotState = {
          ...this.musicBotState,
          paused: false,
          startedAtMs: Date.now(),
        };
        await this.broadcastMusicState();
        await this.postMusicNotice(`Resumed by ${senderName}.`);
        this.emit();
        return;
      }
      case 'nowplaying': {
        const np = this.musicBotState.nowPlaying;
        if (!np) {
          await this.postMusicNotice('Nothing is playing right now. Type !play <song> to start.');
        } else {
          await this.postMusicNotice(
            `Now Playing: ${np.title} (${formatDurationSec(np.durationSec)})${this.musicBotState.paused ? ' [PAUSED]' : ''} · requested by ${np.requestedBy}`
          );
        }
        return;
      }
      case 'queue': {
        const np = this.musicBotState.nowPlaying;
        const q = this.musicBotState.queue;
        if (!np && q.length === 0) {
          await this.postMusicNotice('Queue is empty. Type !play <song> to add music.');
          return;
        }
        const preview = q
          .slice(0, 5)
          .map((t, idx) => `${idx + 1}. ${t.title} (${formatDurationSec(t.durationSec)})`)
          .join(' | ');
        const more = q.length > 5 ? ` (+${q.length - 5} more)` : '';
        await this.postMusicNotice(
          `Playing: ${np ? np.title : 'Idle'}${q.length > 0 ? ` — Up Next: ${preview}${more}` : ' — Queue empty'}`
        );
        return;
      }
      case 'clear': {
        this.musicBotState = { ...this.musicBotState, queue: [] };
        await this.broadcastMusicState();
        await this.postMusicNotice(`Queue cleared by ${senderName}.`);
        this.emit();
        return;
      }
      case 'remove': {
        const idx = cmd.index - 1;
        if (idx < 0 || idx >= this.musicBotState.queue.length) {
          await this.postMusicNotice(
            `Queue item #${cmd.index} does not exist (queue length: ${this.musicBotState.queue.length}).`
          );
          return;
        }
        const removedTrack = this.musicBotState.queue[idx]!;
        this.musicBotState = {
          ...this.musicBotState,
          queue: this.musicBotState.queue.filter((_, i) => i !== idx),
        };
        await this.broadcastMusicState();
        await this.postMusicNotice(`Removed #${cmd.index}: ${removedTrack.title} · by ${senderName}`);
        this.emit();
        return;
      }
      case 'stop': {
        await this.stopMusicBot(true);
        return;
      }
    }
  }

  private getEffectiveStreamVolume(streamKey: string, fallbackPeerId?: string): number {
    if (
      this.streamMuted.get(streamKey) ||
      this.hiddenStreamPeers.has(streamKey) ||
      (fallbackPeerId &&
        (this.streamMuted.get(fallbackPeerId) || this.hiddenStreamPeers.has(fallbackPeerId)))
    ) {
      return 0;
    }
    return (
      this.streamVolumes.get(streamKey) ??
      (fallbackPeerId ? this.streamVolumes.get(fallbackPeerId) : undefined) ??
      100
    );
  }

  setPeerVolume(peerId: string, volumePct: number): void {
    this.room?.updatePeer(peerId, { localVolumePct: volumePct });
    this.audio.setRemotePeerVolume(peerId, volumePct, 'voice');
    this.emit();
  }

  setPeerStreamVolume(streamKey: string, volumePct: number): void {
    const clamped = Math.max(0, Math.min(200, Math.round(volumePct)));
    this.streamVolumes.set(streamKey, clamped);
    if (clamped > 0) {
      this.streamMuted.set(streamKey, false);
    }
    this.audio.setRemoteStreamVolume(streamKey, this.getEffectiveStreamVolume(streamKey));
    this.emit();
  }

  setPeerStreamMuted(streamKey: string, muted: boolean): void {
    this.streamMuted.set(streamKey, muted);
    this.audio.setRemoteStreamVolume(streamKey, this.getEffectiveStreamVolume(streamKey));
    this.emit();
  }

  setWatchingStreams(broadcasterIds: string[], hiddenIds: string[] = []): void {
    const nextWatching = new Set(broadcasterIds);
    const nextHidden = new Set(hiddenIds);

    const prevKey = Array.from(this.localWatchingIds).sort().join(',');
    const nextKey = Array.from(nextWatching).sort().join(',');
    const hiddenChanged =
      nextHidden.size !== this.hiddenStreamPeers.size ||
      Array.from(nextHidden).some((id) => !this.hiddenStreamPeers.has(id)) ||
      Array.from(this.hiddenStreamPeers).some((id) => !nextHidden.has(id));

    this.localWatchingIds = nextWatching;
    this.hiddenStreamPeers = nextHidden;

    if (hiddenChanged) {
      for (const peerId of this.peerCtx.keys()) {
        this.audio.setRemoteStreamVolume(peerId, this.getEffectiveStreamVolume(peerId));
        for (const claim of this.slotGuard.getSlotsForPeer(peerId)) {
          const sk = getSlotKey(claim);
          this.audio.setRemoteStreamVolume(sk, this.getEffectiveStreamVolume(sk, peerId));
        }
      }
      for (const sfuEntry of this.sfuRemoteScreenStreams.values()) {
        this.audio.setRemoteStreamVolume(
          sfuEntry.streamId,
          this.getEffectiveStreamVolume(sfuEntry.streamId, sfuEntry.peerId)
        );
      }
      if (this.supernodeState.active && this.supernodeState.sessionId) {
        this.sendSupernodeWatchUpdate();
      }
    }

    if (prevKey !== nextKey) {
      void this.broadcastDataChannel({
        kind: 'watching-streams',
        broadcasterPeerIds: Array.from(nextWatching),
      });
    }
    if (prevKey !== nextKey || hiddenChanged) {
      this.emit();
    }
  }

  async updateAudioConfig(patch: Partial<AudioPipelineConfig>): Promise<void> {
    const { track, trackReplaced } = await this.audio.updateConfig(patch);
    if (patch.outputDeviceId !== undefined) {
      void this.musicAudio.setOutputDevice(patch.outputDeviceId);
      void this.soundboard.setOutputDevice(patch.outputDeviceId);
    }
    if (trackReplaced && track) {
      for (const ctx of this.peerCtx.values()) {
        if (ctx.audioSender) {
          await ctx.audioSender.replaceTrack(track);
        } else {
          const stream = this.audio.getLocalStream();
          if (stream) {
            ctx.audioSender = ctx.pc.addTrack(track, stream);
            this.attachSFrameTransform(ctx.audioSender, 'encrypt', 'audio', ctx.peerId);
            this.attachTransceiverReceiverDecrypt(ctx.pc, ctx.audioSender, 'audio', ctx.peerId);
          }
        }
      }
    }
    this.diagLog.log('audio', 'Updated audio config', {
      patch,
      diagnostics: this.audio.getDiagnostics(),
    });
    this.emit();
  }

  async updateMediaPreferences(opts: {
    preferredCodec?: VideoCodecPreference;
    screenPresetId?: VideoPresetId;
    audioProfileId?: AudioProfileId;
    uplinkCapKbps?: number;
    maxScreenSlots?: number;
  }): Promise<void> {
    const codecChanged = Boolean(opts.preferredCodec && opts.preferredCodec !== this.preferredCodec);
    if (opts.preferredCodec) this.preferredCodec = opts.preferredCodec;
    if (codecChanged) {
      for (const ctx of this.peerCtx.values()) {
        for (const s of ctx.screenSenders.values()) {
          this.applyCodecPreferences(s.videoSender, ctx.pc);
        }
        if (ctx.cameraSender) {
          this.applyCodecPreferences(ctx.cameraSender, ctx.pc);
        }
        if ((ctx.screenSenders.size > 0 || ctx.cameraSender) && ctx.readyToNegotiate) {
          void this.runNegotiation(ctx, true);
        }
      }
      if (this.supernodeState.active && this.sfuPubPc && this.sfuPubSenders.size > 0) {
        for (const s of this.sfuPubSenders.values()) {
          this.applyCodecPreferences(s.videoSender, this.sfuPubPc);
        }
        void this.syncSfuPublisherTracks(true);
      }
    }
    if (opts.screenPresetId) {
      this.screenPresetId = opts.screenPresetId;
      if (this.activeScreenShareOptions) {
        this.activeScreenShareOptions.presetId = opts.screenPresetId;
      }
      this.bandwidth.setSourcePreset(opts.screenPresetId);
      await this.capture.applyScreenPreset(opts.screenPresetId);
      for (const ctx of this.peerCtx.values()) {
        for (const s of ctx.screenSenders.values()) {
          s.lastAppliedEncoding = null;
        }
      }
      for (const s of this.sfuPubSenders.values()) {
        s.lastAppliedEncoding = null;
      }
      for (const peerId of this.peerCtx.keys()) {
        await this.applySenderBitrateForPeer(peerId);
      }
      if (this.supernodeState.active) {
        await this.applySupernodePubBitrates();
      }
    }
    if (opts.audioProfileId) {
      this.audioProfileId = opts.audioProfileId;
      await this.audio.updateConfig({ profileId: opts.audioProfileId });
    }
    if (opts.uplinkCapKbps !== undefined) {
      this.bandwidth.setUplinkCapKbps(opts.uplinkCapKbps);
      if (this.supernodeState.active) {
        await this.applySupernodePubBitrates();
      }
    }
    if (opts.maxScreenSlots !== undefined) {
      const evicted = this.slotGuard.setMaxSlots(opts.maxScreenSlots);
      for (const c of evicted) {
        if (c.peerId === this.localPeerId) {
          await this.stopScreenShare(c.streamId);
        }
      }
      await this.broadcastDataChannel({
        kind: 'slot-limit',
        maxSlots: this.slotGuard.limit,
      });
    }
    this.diagLog.log('webrtc', 'Updated media preferences', {
      preferredCodec: this.preferredCodec,
      screenPresetId: this.screenPresetId,
      audioProfileId: this.audioProfileId,
      codecChanged,
    });
    this.emit();
  }

  private async broadcastPresence(): Promise<void> {
    await this.broadcastDataChannel({
      kind: 'presence',
      displayName: this.displayName,
      muted: this.audio.isEffectivelyMuted(),
      deafened: this.audio.isDeafened(),
      cameraActive: Boolean(this.capture.getCameraStream()),
      screenSharing: this.slotGuard.isHoldingSlot(this.localPeerId),
    });
  }

  private async handlePeerDisconnected(peerId: string): Promise<void> {
    const evictTimer = this.peerFailureEvictTimers.get(peerId);
    if (evictTimer !== undefined) {
      clearTimeout(evictTimer);
      this.peerFailureEvictTimers.delete(peerId);
    }
    const connectTimer = this.peerConnectTimeoutTimers.get(peerId);
    if (connectTimer !== undefined) {
      clearTimeout(connectTimer);
      this.peerConnectTimeoutTimers.delete(peerId);
    }
    this.peerClientInstanceIds.delete(peerId);
    this.sentSoundboardByPeer.delete(peerId);
    const ctx = this.peerCtx.get(peerId);
    if (ctx) {
      if (ctx.negotiationBackoffTimer !== null) {
        clearTimeout(ctx.negotiationBackoffTimer);
        ctx.negotiationBackoffTimer = null;
      }
      if (ctx.extraMediaAttachTimer !== null) {
        clearTimeout(ctx.extraMediaAttachTimer);
        ctx.extraMediaAttachTimer = null;
      }
      if (ctx.helloNudgeTimer !== null) {
        clearTimeout(ctx.helloNudgeTimer);
        ctx.helloNudgeTimer = null;
      }
      if (ctx.pendingOfferFallbackTimer !== null) {
        clearTimeout(ctx.pendingOfferFallbackTimer);
        ctx.pendingOfferFallbackTimer = null;
      }
      if (ctx.iceRestartTimer !== null) {
        clearTimeout(ctx.iceRestartTimer);
        ctx.iceRestartTimer = null;
      }
      try {
        ctx.dc?.close();
        ctx.fileDc?.close();
        ctx.pc.close();
      } catch {
        // ignore
      }
      this.peerCtx.delete(peerId);
    }
    this.handleFileDataChannelClosed(peerId);
    this.audio.detachRemotePeerAudio(peerId);
    for (const [streamId, sfuEntry] of Array.from(this.sfuRemoteScreenStreams.entries())) {
      if (sfuEntry.peerId === peerId) {
        for (const tid of sfuEntry.audioTrackIds) {
          this.audio.detachRemotePeerTrack(peerId, tid);
        }
        this.sfuRemoteScreenStreams.delete(streamId);
      }
    }
    if (this.isLocalSupernodeHost()) {
      void window.nullmeshAPI?.supernodeRemovePeer(peerId);
    } else if (this.supernodeState.active && this.supernodeState.hostPeerId === peerId) {
      void this.handleSupernodeEnded('Supernode host disconnected — fell back to Direct P2P.');
    }
    for (const c of this.slotGuard.getSlotsForPeer(peerId)) {
      const sk = getSlotKey(c);
      this.viewerQualitySelections.delete(sk);
      this.streamVolumes.delete(sk);
      this.streamMuted.delete(sk);
      this.hiddenStreamPeers.delete(sk);
      this.localWatchingIds.delete(sk);
    }
    this.slotGuard.releaseSlot(peerId);
    this.bandwidth.removePeer(peerId);
    this.viewerQualitySelections.delete(peerId);
    this.remoteWatching.delete(peerId);
    this.remoteWatchingUpdatedAt.delete(peerId);
    this.streamVolumes.delete(peerId);
    this.streamMuted.delete(peerId);
    this.hiddenStreamPeers.delete(peerId);
    this.localWatchingIds.delete(peerId);
    const wasGuest = this.guestPeerIds.delete(peerId);
    if (wasGuest) {
      this.nostrTransport?.revokeGuestPeer(peerId);
    }
    if (this.musicBotState.active && this.musicBotState.hostPeerId === peerId) {
      this.musicBotState = createInitialMusicBotState();
      this.musicBotBusy = false;
    }
    if (this.parlayFeedState.active && this.parlayFeedState.hostPeerId === peerId) {
      this.parlayFeedState = {
        ...this.parlayFeedState,
        active: false,
        hostPeerId: null,
        hostDisplayName: null,
        refreshing: false,
      };
    }

    if (this.room) {
      const { removed, mediaEpoch } = this.room.removePeer(peerId);
      if (removed) {
        this.playSoundCue('peer-leave');
        // Rotate SFrame epoch when a peer leaves for post-compromise forward isolation
        await this.syncSFrameEpoch(mediaEpoch, true);
      }
    }
    this.emit();
  }

  private startTimers(): void {
    this.stopTimers();

    this.meterTimer = window.setInterval(() => {
      const meters = this.audio.tickMeters();
      let changed = false;
      if (this.room) {
        for (const [peerId, speaking] of Object.entries(meters.peerSpeaking)) {
          const prev = this.room.getPeer(peerId)?.speaking;
          if (prev !== speaking) {
            this.room.updatePeer(peerId, { speaking });
            changed = true;
          }
        }
      }
      const nowMs = performance.now();
      const speakingChanged = meters.localSpeaking !== this.lastEmittedLocalSpeaking;
      const dbChangedEnough =
        nowMs - this.lastMeterEmitMs >= 250 &&
        Math.abs(meters.localDb - this.lastEmittedLocalDb) >= 2;
      if (changed || speakingChanged || dbChangedEnough) {
        this.lastEmittedLocalSpeaking = meters.localSpeaking;
        this.lastEmittedLocalDb = meters.localDb;
        this.lastMeterEmitMs = nowMs;
        this.emit();
      }
    }, 80);

    this.statsTimer = window.setInterval(() => {
      void this.collectPeerStats();
    }, 1000);
  }

  private stopTimers(): void {
    if (this.meterTimer !== null) {
      clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  private async collectPeerStats(): Promise<void> {
    const viewerCount = Math.max(1, this.peerCtx.size);
    const now = performance.now();
    const thresholdMs = this.firstStatsLogged ? 5000 : 2000;
    const shouldLogStats = now - this.lastStatsLogMs >= thresholdMs && this.peerCtx.size > 0;
    if (shouldLogStats) {
      this.lastStatsLogMs = now;
      this.firstStatsLogged = true;
    }

    for (const ctx of this.peerCtx.values()) {
      if (ctx.pc.connectionState !== 'connected') continue;
      try {
        const stats = await ctx.pc.getStats();
        let outboundBytes = 0;
        let inboundBytes = 0;
        let rttMs = 0;
        let packetsLost = 0;
        let packetsTotal = 0;
        let outWidth: number | undefined;
        let outHeight: number | undefined;
        let outFps: number | undefined;
        let outCodec: string | undefined;
        let inWidth: number | undefined;
        let inHeight: number | undefined;
        let inFps: number | undefined;
        let inCodec: string | undefined;
        let videoTxFrames = 0;
        let videoRxFrames = 0;
        let videoFramesDecoded = 0;
        let encoderImpl: string | undefined;
        let qualityLimitationReason: string | undefined;
        let iceRoute: IceRouteType = 'unknown';
        let audioTxPackets = 0;
        let audioTxBytes = 0;
        let audioRxPackets = 0;
        let audioRxBytes = 0;
        let remoteAudioLevel: number | undefined;
        let audioConcealedSamples = 0;
        let audioTotalSamples = 0;
        const audioCodecFmtps = new Set<string>();

        const codecs = new Map<string, { mime: string; fmtp?: string }>();
        const localCandidates = new Map<string, string>();
        const mediaSourceTrackIds = new Map<string, string>();

        stats.forEach((report) => {
          if (report.type === 'codec' && typeof report.mimeType === 'string') {
            codecs.set(report.id, {
              mime: report.mimeType,
              fmtp: typeof report.sdpFmtpLine === 'string' ? report.sdpFmtpLine : undefined,
            });
          }
          if (report.type === 'local-candidate' && typeof report.candidateType === 'string') {
            localCandidates.set(report.id, report.candidateType);
          }
          if (report.type === 'media-source' && typeof report.trackIdentifier === 'string') {
            mediaSourceTrackIds.set(report.id, report.trackIdentifier);
          }
        });

        const firstOutSender = ctx.screenSenders.values().next().value;
        const firstInStream = ctx.remoteScreenStreams.values().next().value;
        const activeOutVideoTrackId =
          firstOutSender?.videoSender.track?.id ?? ctx.cameraSender?.track?.id ?? null;
        const activeInVideoTrackId =
          firstInStream?.getVideoTracks().find((t) => t.readyState === 'live')?.id ??
          ctx.remoteCameraStream.getVideoTracks().find((t) => t.readyState === 'live')?.id ??
          null;

        let bestOutExact = false;
        let bestOutActive = false;
        let bestOutFps = -1;
        let bestOutBytes = -1;

        let bestInExact = false;
        let bestInFps = -1;
        let bestInDecoded = -1;

        stats.forEach((report) => {
          if (report.type === 'candidate-pair' && report.state === 'succeeded') {
            if (typeof report.currentRoundTripTime === 'number') {
              rttMs = Math.round(report.currentRoundTripTime * 1000);
            }
            const candType = localCandidates.get(report.localCandidateId);
            if (
              candType === 'host' ||
              candType === 'srflx' ||
              candType === 'prflx' ||
              candType === 'relay'
            ) {
              iceRoute = candType;
            }
          }
          if (report.type === 'outbound-rtp' && !report.isRemote) {
            outboundBytes += Number(report.bytesSent ?? 0);
            if (report.kind === 'audio') {
              audioTxPackets += Number(report.packetsSent ?? 0);
              audioTxBytes += Number(report.bytesSent ?? 0);
              const c = codecs.get(report.codecId);
              if (c) audioCodecFmtps.add(`${c.mime}${c.fmtp ? ` (${c.fmtp})` : ''}`);
            }
            if (report.kind === 'video') {
              videoTxFrames += Number(report.framesEncoded ?? 0);
              if (activeOutVideoTrackId !== null) {
                const trackId =
                  typeof report.mediaSourceId === 'string'
                    ? mediaSourceTrackIds.get(report.mediaSourceId)
                    : undefined;
                const isExact = trackId === activeOutVideoTrackId;
                const isActive = report.active !== false;
                const fps = Number(report.framesPerSecond ?? 0);
                const bytes = Number(report.bytesSent ?? 0);

                let take = false;
                if (isExact && !bestOutExact) {
                  take = true;
                } else if (isExact === bestOutExact) {
                  if (isExact) {
                    take =
                      fps > bestOutFps || (fps === bestOutFps && bytes >= bestOutBytes);
                  } else if (isActive && !bestOutActive) {
                    take = true;
                  } else if (isActive === bestOutActive) {
                    take =
                      fps > bestOutFps || (fps === bestOutFps && bytes >= bestOutBytes);
                  }
                }

                if (take) {
                  bestOutExact = isExact;
                  bestOutActive = isActive;
                  bestOutFps = fps;
                  bestOutBytes = bytes;
                  outWidth = report.frameWidth;
                  outHeight = report.frameHeight;
                  outFps = report.framesPerSecond;
                  encoderImpl = report.encoderImplementation;
                  qualityLimitationReason =
                    typeof report.qualityLimitationReason === 'string'
                      ? report.qualityLimitationReason
                      : undefined;
                  outCodec = codecs
                    .get(report.codecId)
                    ?.mime.replace('video/', '')
                    .toUpperCase();
                }
              }
            }
          }
          if (report.type === 'inbound-rtp') {
            inboundBytes += Number(report.bytesReceived ?? 0);
            if (report.kind === 'audio') {
              audioRxPackets += Number(report.packetsReceived ?? 0);
              audioRxBytes += Number(report.bytesReceived ?? 0);
              if (typeof report.audioLevel === 'number') {
                remoteAudioLevel = Math.max(
                  remoteAudioLevel ?? 0,
                  Number(report.audioLevel.toFixed(4))
                );
              }
              audioConcealedSamples += Number(report.concealedSamples ?? 0);
              audioTotalSamples += Number(report.totalSamplesReceived ?? 0);
              const c = codecs.get(report.codecId);
              if (c) {
                audioCodecFmtps.add(`${c.mime}${c.fmtp ? ` (${c.fmtp})` : ''}`);
              }
            }
            if (report.kind === 'video') {
              videoRxFrames += Number(report.framesReceived ?? 0);
              videoFramesDecoded += Number(report.framesDecoded ?? 0);
              if (activeInVideoTrackId !== null) {
                const isExact = report.trackIdentifier === activeInVideoTrackId;
                const fps = Number(report.framesPerSecond ?? 0);
                const decoded = Number(report.framesDecoded ?? 0);

                let take = false;
                if (isExact && !bestInExact) {
                  take = true;
                } else if (isExact === bestInExact) {
                  take =
                    fps > bestInFps || (fps === bestInFps && decoded >= bestInDecoded);
                }

                if (take) {
                  bestInExact = isExact;
                  bestInFps = fps;
                  bestInDecoded = decoded;
                  inWidth = report.frameWidth;
                  inHeight = report.frameHeight;
                  inFps = report.framesPerSecond;
                  inCodec = codecs
                    .get(report.codecId)
                    ?.mime.replace('video/', '')
                    .toUpperCase();
                }
              }
            }
            packetsLost += Math.max(0, Number(report.packetsLost ?? 0));
            packetsTotal += Math.max(0, Number(report.packetsReceived ?? 0));
          }
        });

        const actualWidth = inWidth ?? outWidth;
        const actualHeight = inHeight ?? outHeight;
        const actualFps = inFps ?? outFps;
        const codecName = inCodec ?? outCodec;

        const dtSec =
          ctx.prevStatsTimestampMs > 0 ? Math.max(0.25, (now - ctx.prevStatsTimestampMs) / 1000) : 1;
        const outboundKbps =
          ctx.prevStatsTimestampMs > 0
            ? Math.max(0, Math.round(((outboundBytes - ctx.prevOutboundBytes) * 8) / dtSec / 1000))
            : 0;
        const inboundKbps =
          ctx.prevStatsTimestampMs > 0
            ? Math.max(0, Math.round(((inboundBytes - ctx.prevInboundBytes) * 8) / dtSec / 1000))
            : 0;

        ctx.prevOutboundBytes = outboundBytes;
        ctx.prevInboundBytes = inboundBytes;
        ctx.prevStatsTimestampMs = now;

        const lossPct =
          packetsTotal + packetsLost > 0
            ? Number(((packetsLost / (packetsTotal + packetsLost)) * 100).toFixed(2))
            : 0;

        this.room?.updatePeer(ctx.peerId, { iceRoute });
        this.bandwidth.ingestPeerStats(
          {
            peerId: ctx.peerId,
            rttMs,
            packetLossPct: lossPct,
            outboundKbps,
            inboundKbps,
            actualWidth,
            actualHeight,
            actualFps,
            codecName,
            encoderImpl,
            isHardwareEncoder: encoderImpl
              ? /nvenc|amf|vaapi|qsv|mediafoundation|d3d12|videotoolbox|external/i.test(encoderImpl)
              : undefined,
            iceRoute,
          },
          viewerCount
        );
        await this.applySenderBitrateForPeer(ctx.peerId);

        if (shouldLogStats) {
          const localTrack = this.audio.getLocalTrack();
          this.diagLog.log('stats', `RTP stats for ${ctx.peerId}`, {
            rttMs,
            iceRoute,
            lossPct,
            audioTxPackets,
            audioTxBytes,
            audioRxPackets,
            audioRxBytes,
            remoteAudioLevel,
            audioConcealedSamples,
            audioTotalSamples,
            audioCodecFmtp:
              audioCodecFmtps.size > 0 ? Array.from(audioCodecFmtps).join(' | ') : undefined,
            videoTxFrames,
            videoRxFrames,
            videoFramesDecoded,
            videoInCodec: inCodec ?? null,
            videoOutCodec: outCodec ?? null,
            videoOutRes:
              outWidth && outHeight ? `${outWidth}x${outHeight}@${Math.round(outFps ?? 0)}` : null,
            outboundKbps,
            videoEncoderImpl: encoderImpl ?? null,
            videoQualityLimitation: qualityLimitationReason ?? null,
            localMicDb: this.audio.getLocalLevelDb(),
            localSpeaking: this.audio.isSpeaking(),
            vadThresholdDb: this.audio.getConfig().vadThresholdDb,
            txTrackEnabled: localTrack?.enabled ?? null,
            txTrackMuted: localTrack?.muted ?? null,
            dcState: ctx.dc?.readyState ?? 'none',
            negotiation: { ...ctx.negotiationStats },
            sframe: { ...this.sframeStats },
          });
        }
      } catch {
        // Ignore transient stats read error
      }
    }

    if (this.supernodeState.active && this.sfuPubPc && this.sfuPubPc.connectionState === 'connected') {
      try {
        const sfuStats = await this.sfuPubPc.getStats();
        let outboundBytes = 0;
        let outWidth: number | undefined;
        let outHeight: number | undefined;
        let outFps: number | undefined;
        let outCodec: string | undefined;
        let encoderImpl: string | undefined;
        const codecs = new Map<string, string>();
        sfuStats.forEach((report) => {
          if (report.type === 'codec' && typeof report.mimeType === 'string') {
            codecs.set(report.id, report.mimeType);
          }
        });
        let bestBytes = -1;
        sfuStats.forEach((report) => {
          if (report.type === 'outbound-rtp' && !report.isRemote) {
            const bytes = Number(report.bytesSent ?? 0);
            outboundBytes += bytes;
            if (report.kind === 'video' && report.active !== false && bytes >= bestBytes) {
              bestBytes = bytes;
              outWidth = report.frameWidth;
              outHeight = report.frameHeight;
              outFps = report.framesPerSecond;
              encoderImpl = report.encoderImplementation;
              outCodec = codecs.get(report.codecId)?.replace('video/', '').toUpperCase();
            }
          }
        });
        const dtSec =
          this.sfuPubPrevStatsMs > 0
            ? Math.max(0.25, (now - this.sfuPubPrevStatsMs) / 1000)
            : 1;
        const outboundKbps =
          this.sfuPubPrevStatsMs > 0
            ? Math.max(0, Math.round(((outboundBytes - this.sfuPubPrevOutboundBytes) * 8) / dtSec / 1000))
            : 0;
        this.sfuPubPrevOutboundBytes = outboundBytes;
        this.sfuPubPrevStatsMs = now;
        this.bandwidth.ingestPeerStats(
          {
            peerId: '__supernode_pub__',
            rttMs: 0,
            packetLossPct: 0,
            outboundKbps,
            inboundKbps: 0,
            actualWidth: outWidth,
            actualHeight: outHeight,
            actualFps: outFps,
            codecName: outCodec,
            encoderImpl,
            isHardwareEncoder: encoderImpl
              ? /nvenc|amf|vaapi|qsv|mediafoundation|d3d12|videotoolbox|external/i.test(encoderImpl)
              : undefined,
            iceRoute: 'host',
          },
          1
        );
        await this.applySupernodePubBitrates();
      } catch {
        // Ignore transient SFU pub stats error
      }
    }

    if (this.isLocalSupernodeHost() && window.nullmeshAPI?.getSupernodeStats) {
      try {
        const sfuSnap = await window.nullmeshAPI.getSupernodeStats();
        if (sfuSnap) {
          this.supernodeState = {
            ...this.supernodeState,
            relayedStreams: sfuSnap.relayedStreams,
            connectedSubscribers: sfuSnap.connectedSubscribers,
            relayOutboundKbps: sfuSnap.relayOutboundKbps,
          };
        }
      } catch {
        // Ignore transient SFU stats error
      }
    }

    this.emit();
  }

  exportDebugLog(platformInfo?: PlatformCaptureInfo | null): string {
    return this.diagLog.serializeText({
      version: typeof __NULLMESH_VERSION__ !== 'undefined' ? __NULLMESH_VERSION__ : '0.1.64',
      roomMode: this.roomMode,
      connected: this.connected,
      signalingState: this.signalingState,
      reconnectAttempt: this.reconnectAttempt,
      localPeerId: this.localPeerId,
      displayName: this.displayName,
      preferredCodec: this.preferredCodec,
      screenPresetId: this.screenPresetId,
      platform: platformInfo
        ? {
            os: platformInfo.os,
            displayServer: platformInfo.displayServer,
            audioBackend: platformInfo.audioBackend,
            isRamTempBacked: platformInfo.isRamTempBacked,
            encoders: platformInfo.encoders.map((e) => `${e.codec}:${e.implementation}`),
          }
        : null,
      mediaEpoch: this.room?.currentEpoch ?? 0,
      peers: Array.from(this.peerCtx.values()).map((c) => ({
        peerId: c.peerId,
        sigState: c.pc.signalingState,
        connState: c.pc.connectionState,
        iceState: c.pc.iceConnectionState,
        dcState: c.dc?.readyState ?? 'none',
        negotiation: { ...c.negotiationStats },
      })),
      sframe: { ...this.sframeStats },
      supernode: { ...this.supernodeState },
      audio: this.audio.getDiagnostics(),
      loopback: this.capture.getLoopbackStats(),
    });
  }

  async leaveRoom(): Promise<void> {
    this.intentionalLeave = true;
    await this.stopSupernode(false);
    this.clearReconnectTimer();
    this.stopWsKeepalive();
    if (this.nostrHelloRetryTimer !== null) {
      clearTimeout(this.nostrHelloRetryTimer);
      this.nostrHelloRetryTimer = null;
    }
    for (const timer of this.peerFailureEvictTimers.values()) {
      clearTimeout(timer);
    }
    this.peerFailureEvictTimers.clear();
    for (const timer of this.peerConnectTimeoutTimers.values()) {
      clearTimeout(timer);
    }
    this.peerConnectTimeoutTimers.clear();
    this.peerClientInstanceIds.clear();
    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
    this.stopTimers();
    this.signalQueue = Promise.resolve();
    if (this.unsubscribeMusicEvent) {
      this.unsubscribeMusicEvent();
      this.unsubscribeMusicEvent = null;
    }
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.stopMusicTrack().catch(() => {});
    }
    await this.musicAudio.stop();
    this.musicBotState = createInitialMusicBotState();
    this.musicBotBusy = false;
    if (this.connected || this.peerCtx.size > 0) {
      this.diagLog.log('lifecycle', 'Leaving room', {
        localPeerId: this.localPeerId,
        sframe: { ...this.sframeStats },
      });
    }

    if (this.nostrTransport) {
      try {
        await this.nostrTransport.send('*', { kind: 'bye' });
        await new Promise((resolve) => setTimeout(resolve, 80));
      } catch {
        // ignore
      }
      this.nostrTransport.close();
      this.nostrTransport = null;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        await this.sendBlindSignal('*', { kind: 'bye' });
        this.ws.send(JSON.stringify({ type: 'leave' }));
      } catch {
        // ignore
      }
    }

    for (const ctx of this.peerCtx.values()) {
      if (ctx.negotiationBackoffTimer !== null) {
        clearTimeout(ctx.negotiationBackoffTimer);
        ctx.negotiationBackoffTimer = null;
      }
      if (ctx.extraMediaAttachTimer !== null) {
        clearTimeout(ctx.extraMediaAttachTimer);
        ctx.extraMediaAttachTimer = null;
      }
      if (ctx.helloNudgeTimer !== null) {
        clearTimeout(ctx.helloNudgeTimer);
        ctx.helloNudgeTimer = null;
      }
      if (ctx.pendingOfferFallbackTimer !== null) {
        clearTimeout(ctx.pendingOfferFallbackTimer);
        ctx.pendingOfferFallbackTimer = null;
      }
      if (ctx.iceRestartTimer !== null) {
        clearTimeout(ctx.iceRestartTimer);
        ctx.iceRestartTimer = null;
      }
      try {
        ctx.dc?.close();
        ctx.fileDc?.close();
        ctx.pc.close();
      } catch {
        // ignore
      }
    }
    this.peerCtx.clear();
    await this.wipeAllFileTransfers(true);
    this.activeSFrameEpoch = 0;
    this.installedSFrameEpochs.clear();

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    this.capture.destroy();
    this.audio.destroy();

    if (this.sframeWorker) {
      this.sframeWorker.postMessage({ type: 'wipe' } satisfies SFrameWorkerCommand);
      this.sframeWorker.terminate();
      this.sframeWorker = null;
    }
    if (this.localSframeEngine) {
      this.localSframeEngine.destroy();
      this.localSframeEngine = null;
    }
    this.useEncodedStreamsFallback = false;

    this.identity?.wipe();
    this.identity = null;
    this.signalingKey = null;
    this.roomSecret?.zeroize();
    this.roomSecret = null;

    this.room?.wipe();
    this.room = null;
    this.slotGuard.clear();
    this.bandwidth.clear();
    this.replayGuard.clear();
    this.viewerQualitySelections.clear();
    this.remoteWatching.clear();
    this.remoteWatchingUpdatedAt.clear();
    this.localScreenStartedAtMs = 0;
    this.pendingImageChunks.clear();
    this.pendingSoundboardChunks.clear();
    this.remoteSoundboardCache.clear();
    this.sentSoundboardByPeer.clear();
    this.lastSoundboardNotice = null;
    this.soundboard.stopAll();
    for (const timer of this.overlayExpiryTimers) {
      clearTimeout(timer);
    }
    this.overlayExpiryTimers.clear();
    this.streamOverlayMap.clear();
    this.streamVolumes.clear();
    this.streamMuted.clear();
    this.hiddenStreamPeers.clear();
    this.localWatchingIds.clear();
    if (this.parlayFeedTimer !== null) {
      clearInterval(this.parlayFeedTimer);
      this.parlayFeedTimer = null;
    }
    this.parlayFeedFetchInFlight = false;
    this.parlayRawGames = [];
    this.parlayFeedState = {
      active: false,
      hostPeerId: null,
      hostDisplayName: null,
      games: [],
      fetchedAtMs: null,
      refreshing: false,
      error: null,
    };
    this.trackedParlays.clear();
    this.chatStore.wipe();

    this.inviteUri = '';
    this.rendezvousToken = '';
    this.publicSignalingUrl = null;
    this.roomMode = 'ephemeral';
    this.isGuestSession = false;
    this.hostedEmbeddedSignaling = false;
    this.activeScreenShareOptions = null;
    this.guestPeerIds.clear();
    this.activePermanentRelays = [...DEFAULT_NOSTR_RELAYS];
    this.permanentRoomName = null;
    this.permanentPassphrase = null;
    this.permanentTotpSecret = null;
    this.nostrRelaysConnected = 0;
    this.nostrRelaysTotal = 0;
    this.connected = false;
    this.signalingState = 'disconnected';
    this.reconnectAttempt = 0;
    this.e2eeFramesActive = false;
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.stopPublicTunnel().catch(() => {});
    }
    this.emit();
  }

  async panicWipe(quitApp = false): Promise<PanicWipeReport> {
    await this.leaveRoom();
    const report = this.registry.panicWipe();
    if (window.nullmeshAPI?.isElectron) {
      await window.nullmeshAPI.panicWipe(quitApp);
    }
    this.error = null;
    this.emit();
    return report;
  }
}
