import {
  AUDIO_PROFILES,
  EphemeralChatStore,
  EphemeralIdentity,
  MAX_ROOM_PEERS,
  MeshBandwidthController,
  PanicWipeRegistry,
  ReplayGuard,
  RoomController,
  SFrameCryptoEngine,
  ScreenShareSlotGuard,
  VIDEO_PRESETS,
  ZeroizeBuffer,
  decryptEnvelope,
  deriveRendezvousToken,
  deriveRoomMediaKeyMaterial,
  deriveRoomSignalingKey,
  encryptEnvelope,
  formatRoomInviteUri,
  generateRoomInvite,
  isPolitePeer,
  isValidDataChannelPayload,
  optimizeOpusSdp,
  orderVideoCodecs,
  parseRoomInviteDetails,
  prioritizeVideoCodecInSdp,
  type AudioProfileId,
  type BlindSignalingPayload,
  type ClientToServerSignal,
  type EncryptedEnvelope,
  type EphemeralChatView,
  type IceRouteType,
  type MeshBandwidthSummary,
  type PanicWipeReport,
  type PeerDataChannelPayload,
  type PeerState,
  type ScreenShareSlotClaim,
  type ServerToClientSignal,
  type VideoCodecPreference,
  type VideoPresetId,
} from '@nullmesh/core';
import { AudioPipeline, type AudioPipelineConfig } from './audioPipeline.js';
import { MediaCaptureManager } from './mediaCapture.js';
import SFrameWorker from './sframeWorker.ts?worker&inline';
import type { SFrameWorkerCommand } from './sframeWorker.js';

export interface PeerMediaStreams {
  peerId: string;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
}

export interface MeshUiState {
  connected: boolean;
  joining: boolean;
  error: string | null;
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
  localDeafened: boolean;
  localSpeaking: boolean;
  localMicDb: number;
  localScreenStream: MediaStream | null;
  localCameraStream: MediaStream | null;
  remoteStreams: Record<string, PeerMediaStreams>;
  viewerQualitySelections: Record<string, VideoPresetId | 'auto'>;
  bandwidthSummary: MeshBandwidthSummary;
  preferredCodec: VideoCodecPreference;
  screenPresetId: VideoPresetId;
  audioProfileId: AudioProfileId;
  e2eeFramesActive: boolean;
}

export interface JoinRoomConfig {
  displayName: string;
  signalingUrl: string;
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
}

interface PeerConnectionContext {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  pairwiseKey: CryptoKey | null;
  remoteX25519PubKey: string | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingIceCandidates: RTCIceCandidateInit[];
  audioSender: RTCRtpSender | null;
  cameraSender: RTCRtpSender | null;
  screenSender: RTCRtpSender | null;
  screenAudioSender: RTCRtpSender | null;
  remoteCameraStream: MediaStream;
  remoteScreenStream: MediaStream;
  remoteAudioStream: MediaStream;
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

export class NullMeshClient {
  readonly audio = new AudioPipeline();
  readonly capture = new MediaCaptureManager();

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
  private sframeWorker: Worker | null = null;
  private localSframeEngine: SFrameCryptoEngine | null = null;
  private useEncodedStreamsFallback = false;

  private readonly peerCtx = new Map<string, PeerConnectionContext>();
  private readonly viewerQualitySelections = new Map<string, VideoPresetId | 'auto'>();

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

  private preferredCodec: VideoCodecPreference = 'av1';
  private screenPresetId: VideoPresetId = '1440p60-high';
  private audioProfileId: AudioProfileId = 'voice-clean';
  private e2eeFramesActive = false;

  private connected = false;
  private joining = false;
  private error: string | null = null;
  private txSignalSeq = 1;
  private txDataSeq = 1;

  private statsTimer: number | null = null;
  private meterTimer: number | null = null;

  constructor() {
    this.registry.registerStore(this.chatStore);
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
    for (const [peerId, ctx] of this.peerCtx.entries()) {
      remoteStreams[peerId] = {
        peerId,
        cameraStream: ctx.remoteCameraStream.getVideoTracks().length > 0 ? ctx.remoteCameraStream : null,
        screenStream: ctx.remoteScreenStream.getVideoTracks().length > 0 ? ctx.remoteScreenStream : null,
      };
    }

    const viewerSelections: Record<string, VideoPresetId | 'auto'> = {};
    for (const [pid, sel] of this.viewerQualitySelections.entries()) {
      viewerSelections[pid] = sel;
    }

    return {
      connected: this.connected,
      joining: this.joining,
      error: this.error,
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
      localDeafened: this.audio.isDeafened(),
      localSpeaking: this.audio.isSpeaking(),
      localMicDb: this.audio.getLocalLevelDb(),
      localScreenStream: this.capture.getScreenStream(),
      localCameraStream: this.capture.getCameraStream(),
      remoteStreams,
      viewerQualitySelections: viewerSelections,
      bandwidthSummary: this.bandwidth.getSummary(),
      preferredCodec: this.preferredCodec,
      screenPresetId: this.screenPresetId,
      audioProfileId: this.audioProfileId,
      e2eeFramesActive: this.e2eeFramesActive,
    };
  }

  async createOrJoinRoom(config: JoinRoomConfig): Promise<void> {
    await this.leaveRoom();

    this.joining = true;
    this.error = null;
    this.localPeerId = randomId('nm');
    this.displayName =
      config.displayName.trim() || `Peer-${this.localPeerId.slice(-4).toUpperCase()}`;
    this.signalingUrl = config.signalingUrl.trim();
    this.iceServers = config.iceServers;
    this.preferredCodec = config.preferredCodec ?? 'av1';
    this.screenPresetId = config.screenPresetId ?? '1440p60-high';
    this.audioProfileId = config.audioProfileId ?? 'voice-clean';
    this.slotGuard.setMaxSlots(config.maxScreenSlots ?? 2);
    this.bandwidth.setUplinkCapKbps(config.uplinkCapKbps ?? 25000);
    this.bandwidth.setSourcePreset(this.screenPresetId);
    this.emit();

    try {
      const isCreatingRoom = !config.inviteInput || config.inviteInput.trim().length === 0;
      let tunnelWarning: string | null = null;

      if (!isCreatingRoom) {
        const parsed = parseRoomInviteDetails(config.inviteInput!);
        this.roomSecret = parsed.secret;
        this.rendezvousToken = await deriveRendezvousToken(this.roomSecret);
        if (parsed.signalingUrl) {
          this.signalingUrl = parsed.signalingUrl;
        }
        this.publicSignalingUrl = parsed.signalingUrl;
        this.inviteUri = formatRoomInviteUri(this.roomSecret, this.signalingUrl);
      } else {
        const created = await generateRoomInvite(this.signalingUrl);
        this.roomSecret = created.secret;
        this.rendezvousToken = created.rendezvousToken;
        this.inviteUri = created.uri;
      }

      this.registry.registerBuffer(this.roomSecret);
      this.signalingKey = await deriveRoomSignalingKey(this.roomSecret);
      this.identity = await EphemeralIdentity.create();
      this.room = new RoomController(this.localPeerId, MAX_ROOM_PEERS);

      this.initSFrameWorker();
      await this.syncSFrameEpoch(this.room.currentEpoch, false);

      // Start local microphone pipeline gracefully (allow listen-only if no mic is attached)
      let micNotice: string | null = null;
      try {
        await this.audio.startMicrophone({
          profileId: this.audioProfileId,
          inputDeviceId: config.inputDeviceId,
          outputDeviceId: config.outputDeviceId,
          noiseSuppression: AUDIO_PROFILES[this.audioProfileId].defaultNoiseSuppression,
          echoCancellation: AUDIO_PROFILES[this.audioProfileId].defaultEchoCancellation,
          autoGainControl: AUDIO_PROFILES[this.audioProfileId].defaultAutoGainControl,
        });
      } catch (micErr) {
        this.audio.setMuted(true);
        micNotice =
          micErr instanceof Error ? micErr.message : 'No microphone input detected; joined muted.';
      }

      // Auto-start embedded local zero-log signaling + optional hidden public tunnel when creating in Electron
      const isLocal8443 =
        this.signalingUrl === 'ws://127.0.0.1:8443' ||
        this.signalingUrl === 'ws://localhost:8443';
      let autoCopiedInvite = false;
      if (window.nullmeshAPI?.isElectron && isCreatingRoom && isLocal8443) {
        const sig = await window.nullmeshAPI.startEmbeddedSignaling('0.0.0.0', 8443);
        this.signalingUrl = `ws://127.0.0.1:${sig.port}`;

        if (config.publicOnline !== false) {
          const tunnel = await window.nullmeshAPI.startPublicTunnel(sig.port);
          if (tunnel.active && tunnel.wssUrl) {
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

    const hasScriptTransform = typeof globalThis.RTCRtpScriptTransform === 'function';
    const hasEncodedStreams =
      typeof RTCRtpSender !== 'undefined' &&
      typeof RTCRtpSender.prototype.createEncodedStreams === 'function';

    if (hasScriptTransform) {
      try {
        this.sframeWorker = new SFrameWorker({ name: 'nullmesh-sframe' });
        this.useEncodedStreamsFallback = false;
        this.e2eeFramesActive = true;
        return;
      } catch {
        this.sframeWorker = null;
      }
    }

    if (hasEncodedStreams) {
      this.localSframeEngine = new SFrameCryptoEngine();
      this.useEncodedStreamsFallback = true;
      this.e2eeFramesActive = true;
      return;
    }

    this.useEncodedStreamsFallback = false;
    this.e2eeFramesActive = false;
  }

  private async syncSFrameEpoch(epoch: number, rotate: boolean): Promise<void> {
    if (!this.roomSecret) return;
    if (!this.sframeWorker && !this.localSframeEngine) return;

    const mat = await deriveRoomMediaKeyMaterial(this.roomSecret, epoch);
    const keyView = mat.keyBytes.view();
    const saltView = mat.baseSalt.view();

    if (this.localSframeEngine) {
      if (rotate) {
        await this.localSframeEngine.rotateEpoch(epoch, keyView, saltView, true);
      } else {
        await this.localSframeEngine.setEpochKey(epoch, keyView, saltView, true);
      }
    }

    if (this.sframeWorker) {
      const keyCopy = new Uint8Array(keyView);
      const saltCopy = new Uint8Array(saltView);
      const cmd: SFrameWorkerCommand = {
        type: rotate ? 'rotate-key' : 'set-key',
        epoch,
        keyBytes: keyCopy,
        baseSalt: saltCopy,
        ...(rotate ? {} : { makeActive: true }),
      };
      this.sframeWorker.postMessage(cmd, [keyCopy.buffer, saltCopy.buffer]);
    }

    mat.keyBytes.zeroize();
    mat.baseSalt.zeroize();
  }

  private connectSignaling(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.signalingUrl);
      this.ws = ws;
      this.registry.registerConnection(ws);

      let settled = false;

      ws.onopen = () => {
        const joinFrame: ClientToServerSignal = {
          type: 'join',
          roomToken: this.rendezvousToken,
          peerId: this.localPeerId,
        };
        ws.send(JSON.stringify(joinFrame));
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`Unable to reach signaling server at ${this.signalingUrl}`));
        }
      };

      ws.onclose = (ev) => {
        if (!settled) {
          settled = true;
          reject(new Error(ev.reason || 'Signaling socket closed during join'));
          return;
        }
        if (this.connected) {
          this.error = 'Disconnected from signaling server';
          this.emit();
        }
      };

      ws.onmessage = (event) => {
        this.signalQueue = this.signalQueue
          .then(async () => {
            const msg = JSON.parse(String(event.data)) as ServerToClientSignal;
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
              if (!settled) {
                settled = true;
                resolve();
              }
              for (const remoteId of msg.peers) {
                await this.ensurePeerContext(remoteId);
              }
              await this.sendBlindSignal('*', {
                kind: 'hello',
                displayName: this.displayName,
                x25519PublicKey: this.identity!.publicKeyBase64Url,
                epoch: this.room!.currentEpoch,
              });
              return;
            }
            if (msg.type === 'peer-joined') {
              await this.ensurePeerContext(msg.peerId);
              await this.sendBlindSignal(msg.peerId, {
                kind: 'hello',
                displayName: this.displayName,
                x25519PublicKey: this.identity!.publicKeyBase64Url,
                epoch: this.room!.currentEpoch,
              });
              return;
            }
            if (msg.type === 'peer-left') {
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

    const ctx = await this.ensurePeerContext(fromPeerId);
    if (!ctx) return;

    if (payload.kind === 'hello') {
      await this.attachRemoteX25519Key(ctx, payload.x25519PublicKey, payload.displayName);
      this.emit();
      return;
    }

    if (payload.kind === 'sdp') {
      await this.attachRemoteX25519Key(ctx, payload.x25519PublicKey);
      const polite = isPolitePeer(this.localPeerId, fromPeerId);
      const desc: RTCSessionDescriptionInit = { type: payload.sdpType, sdp: payload.sdp };

      const readyForOffer =
        !ctx.makingOffer &&
        (ctx.pc.signalingState === 'stable' || ctx.isSettingRemoteAnswerPending);
      const offerCollision = desc.type === 'offer' && !readyForOffer;

      ctx.ignoreOffer = !polite && offerCollision;
      if (ctx.ignoreOffer) return;

      if (offerCollision && polite && ctx.pc.signalingState !== 'stable') {
        await ctx.pc.setLocalDescription({ type: 'rollback' });
      }

      ctx.isSettingRemoteAnswerPending = desc.type === 'answer';
      await ctx.pc.setRemoteDescription(desc);
      ctx.isSettingRemoteAnswerPending = false;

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
        answer.sdp = this.mungeSdp(answer.sdp ?? '');
        await ctx.pc.setLocalDescription(answer);
        await this.sendBlindSignal(fromPeerId, {
          kind: 'sdp',
          sdpType: 'answer',
          sdp: ctx.pc.localDescription?.sdp ?? '',
          x25519PublicKey: this.identity!.publicKeyBase64Url,
        });
      }
      return;
    }

    if (payload.kind === 'ice') {
      if (!payload.candidate) return;
      if (!ctx.pc.remoteDescription) {
        ctx.pendingIceCandidates.push(payload.candidate);
        return;
      }
      try {
        await ctx.pc.addIceCandidate(payload.candidate);
      } catch {
        if (!ctx.ignoreOffer) {
          // Ignore stale candidates after renegotiation
        }
      }
      return;
    }

    if (payload.kind === 'bye') {
      await this.handlePeerDisconnected(fromPeerId);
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

    const ctx: PeerConnectionContext = {
      peerId: remotePeerId,
      pc,
      dc: null,
      pairwiseKey: null,
      remoteX25519PubKey: null,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingIceCandidates: [],
      audioSender: null,
      cameraSender: null,
      screenSender: null,
      screenAudioSender: null,
      remoteCameraStream: new MediaStream(),
      remoteScreenStream: new MediaStream(),
      remoteAudioStream: new MediaStream(),
      prevOutboundBytes: 0,
      prevInboundBytes: 0,
      prevStatsTimestampMs: 0,
    };
    // Register synchronously before any await so concurrent signals never recreate/drop this peer
    this.peerCtx.set(remotePeerId, ctx);

    // Wire event handlers BEFORE creating DataChannel or adding tracks
    pc.onnegotiationneeded = async () => {
      try {
        ctx.makingOffer = true;
        const offer = await pc.createOffer();
        offer.sdp = this.mungeSdp(offer.sdp ?? '');
        await pc.setLocalDescription(offer);
        await this.sendBlindSignal(remotePeerId, {
          kind: 'sdp',
          sdpType: 'offer',
          sdp: pc.localDescription?.sdp ?? '',
          x25519PublicKey: this.identity!.publicKeyBase64Url,
        });
      } catch {
        // Glare handled cleanly
      } finally {
        ctx.makingOffer = false;
      }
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
          : st === 'failed' || st === 'disconnected' || iceSt === 'failed'
            ? 'reconnecting'
            : st === 'closed'
              ? 'disconnected'
              : 'connecting';
      this.room?.updatePeer(remotePeerId, { connectionState: mapped });
      this.emit();
    };
    pc.onconnectionstatechange = syncConnState;
    pc.oniceconnectionstatechange = syncConnState;

    pc.ontrack = (ev) => {
      const kind = ev.track.kind === 'audio' ? 'audio' : 'video';
      this.attachSFrameTransform(ev.receiver, 'decrypt', kind, remotePeerId);

      const stream = ev.streams[0];
      if (ev.track.kind === 'audio') {
        ctx.remoteAudioStream.addTrack(ev.track);
        const vol = this.room?.getPeer(remotePeerId)?.localVolumePct ?? 100;
        this.audio.attachRemotePeerAudio(remotePeerId, ctx.remoteAudioStream, vol);
      } else {
        const isScreenTrack =
          this.room?.getPeer(remotePeerId)?.screenSharing ||
          ev.track.label.toLowerCase().includes('screen') ||
          ev.track.label.toLowerCase().includes('window') ||
          (stream && stream.id !== ctx.remoteCameraStream.id && ctx.remoteCameraStream.getVideoTracks().length > 0);

        if (isScreenTrack) {
          ctx.remoteScreenStream.addTrack(ev.track);
        } else {
          ctx.remoteCameraStream.addTrack(ev.track);
        }

        ev.track.onended = () => {
          ctx.remoteScreenStream.removeTrack(ev.track);
          ctx.remoteCameraStream.removeTrack(ev.track);
          this.emit();
        };
      }
      this.emit();
    };

    if (isPolitePeer(this.localPeerId, remotePeerId)) {
      const dc = pc.createDataChannel('nullmesh-e2ee', { ordered: true });
      this.wireDataChannel(ctx, dc);
    } else {
      pc.ondatachannel = (ev) => {
        this.wireDataChannel(ctx, ev.channel);
      };
    }

    await this.syncSFrameEpoch(addRes.mediaEpoch, false);

    // Attach local audio track if active
    const micTrack = this.audio.getLocalTrack();
    const micStream = this.audio.getLocalStream();
    if (micTrack && micStream) {
      ctx.audioSender = pc.addTrack(micTrack, micStream);
      this.attachSFrameTransform(ctx.audioSender, 'encrypt', 'audio', remotePeerId);
    }

    // Attach camera if active
    const camStream = this.capture.getCameraStream();
    const camTrack = camStream?.getVideoTracks()[0];
    if (camTrack && camStream) {
      ctx.cameraSender = pc.addTrack(camTrack, camStream);
      this.applyCodecPreferences(ctx.cameraSender);
      this.attachSFrameTransform(ctx.cameraSender, 'encrypt', 'video', remotePeerId);
    }

    // Attach screen share if active
    const screenStream = this.capture.getScreenStream();
    const screenTrack = screenStream?.getVideoTracks()[0];
    if (screenTrack && screenStream) {
      ctx.screenSender = pc.addTrack(screenTrack, screenStream);
      this.applyCodecPreferences(ctx.screenSender);
      this.attachSFrameTransform(ctx.screenSender, 'encrypt', 'video', remotePeerId);
      const sysAudio = screenStream.getAudioTracks()[0];
      if (sysAudio) {
        ctx.screenAudioSender = pc.addTrack(sysAudio, screenStream);
        this.attachSFrameTransform(ctx.screenAudioSender, 'encrypt', 'audio', remotePeerId);
      }
    }

    this.emit();
    return ctx;
  }

  private wireDataChannel(ctx: PeerConnectionContext, dc: RTCDataChannel): void {
    ctx.dc = dc;
    dc.onopen = () => {
      void this.sendDataChannelMessage(ctx, {
        kind: 'presence',
        displayName: this.displayName,
        muted: this.audio.isMuted(),
        deafened: this.audio.isDeafened(),
        cameraActive: Boolean(this.capture.getCameraStream()),
        screenSharing: this.slotGuard.isHoldingSlot(this.localPeerId),
      });
      const activeLocalClaim = this.slotGuard
        .getActiveSlots()
        .find((s) => s.peerId === this.localPeerId);
      if (activeLocalClaim) {
        void this.sendDataChannelMessage(ctx, {
          kind: 'slot-claim',
          claim: activeLocalClaim,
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
        this.chatStore.push({
          id: payload.id,
          senderId: fromPeerId,
          senderName,
          text: payload.text,
          timestampMs: payload.timestampMs,
        });
        this.emit();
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
        const res = this.slotGuard.applyRemoteClaim(payload.claim);
        if (res.evictedPeerId === this.localPeerId) {
          this.stopScreenShare();
        }
        this.room?.updatePeer(fromPeerId, { screenSharing: res.accepted });
        this.emit();
        break;
      }
      case 'slot-release': {
        this.slotGuard.releaseSlot(payload.peerId);
        this.room?.updatePeer(fromPeerId, { screenSharing: false });
        const ctx = this.peerCtx.get(fromPeerId);
        if (ctx) {
          for (const t of ctx.remoteScreenStream.getTracks()) {
            ctx.remoteScreenStream.removeTrack(t);
          }
        }
        this.emit();
        break;
      }
      case 'slot-limit': {
        const evicted = this.slotGuard.setMaxSlots(payload.maxSlots);
        if (evicted.some((c) => c.peerId === this.localPeerId)) {
          await this.stopScreenShare();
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
        if (payload.epoch > (this.room?.currentEpoch ?? 0)) {
          await this.syncSFrameEpoch(payload.epoch, true);
        }
        break;
      }
    }
  }

  private attachSFrameTransform(
    transceiverEndpoint: RTCRtpSender | RTCRtpReceiver,
    mode: 'encrypt' | 'decrypt',
    kind: 'audio' | 'video',
    remotePeerId: string
  ): void {
    if (this.sframeWorker && typeof globalThis.RTCRtpScriptTransform === 'function') {
      try {
        transceiverEndpoint.transform = new globalThis.RTCRtpScriptTransform(this.sframeWorker, {
          mode,
          kind,
          peerId: remotePeerId,
          localPeerId: this.localPeerId,
        });
        return;
      } catch {
        // Fallback to createEncodedStreams below if available
      }
    }

    const engine = this.localSframeEngine;
    if (!engine || typeof transceiverEndpoint.createEncodedStreams !== 'function') {
      return;
    }

    try {
      const { readable, writable } = transceiverEndpoint.createEncodedStreams();
      const headerLen = 0;
      const localPeerId = this.localPeerId;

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
              const encrypted = await engine.encryptFrame(bytes, localPeerId, headerLen);
              const outBuf = new ArrayBuffer(encrypted.byteLength);
              new Uint8Array(outBuf).set(encrypted);
              frame.data = outBuf;
              controller.enqueue(frame);
            } catch {
              // Drop failed frame
            }
          } else {
            try {
              const { frame: plain } = await engine.decryptFrame(bytes, remotePeerId, headerLen);
              const outBuf = new ArrayBuffer(plain.byteLength);
              new Uint8Array(outBuf).set(plain);
              plain.fill(0);
              frame.data = outBuf;
              controller.enqueue(frame);
            } catch {
              // Drop unauthenticated or replayed frame
            }
          }
        },
      });

      void readable.pipeThrough(transform).pipeTo(writable).catch(() => {
        // Stream closed on track teardown
      });
    } catch {
      // Ignore if stream transform cannot attach on closed transceiver
    }
  }

  private applyCodecPreferences(sender: RTCRtpSender): void {
    try {
      const caps = RTCRtpSender.getCapabilities?.('video');
      if (!caps || !caps.codecs) return;
      const ordered = orderVideoCodecs(caps.codecs, this.preferredCodec);
      const pc = Array.from(this.peerCtx.values()).find(
        (c) => c.screenSender === sender || c.cameraSender === sender
      )?.pc;
      const transceiver = pc?.getTransceivers().find((t) => t.sender === sender);
      if (transceiver && typeof transceiver.setCodecPreferences === 'function') {
        transceiver.setCodecPreferences(ordered);
      }
    } catch {
      // Fallback to SDP codec prioritization
    }
  }

  private mungeSdp(sdp: string): string {
    let out = prioritizeVideoCodecInSdp(sdp, this.preferredCodec);
    out = optimizeOpusSdp(out, this.audioProfileId);
    return out;
  }

  async sendChatMessage(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || !this.connected) return;
    const id = randomId('msg');
    const timestampMs = Date.now();
    this.chatStore.push({
      id,
      senderId: this.localPeerId,
      senderName: this.displayName,
      text: trimmed,
      timestampMs,
    });
    this.emit();

    await this.broadcastDataChannel({
      kind: 'chat',
      id,
      text: trimmed,
      timestampMs,
    });
  }

  wipeChatHistory(): number {
    const bytes = this.chatStore.wipe();
    this.emit();
    return bytes;
  }

  buildOneOffExport(format: 'txt' | 'json'): string {
    return this.chatStore.serializeForOneOffExport(`Room ${this.rendezvousToken.slice(0, 10)}`, format);
  }

  async startScreenShare(options: {
    presetId?: VideoPresetId;
    captureSystemAudio?: boolean;
    sourceId?: string | null;
  }): Promise<boolean> {
    const claim = this.slotGuard.claimSlot(this.localPeerId, `${this.displayName}'s Screen`);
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
        presetId,
        captureSystemAudio: options.captureSystemAudio ?? true,
        sourceId: options.sourceId,
      });

      if (audioFallbackReason) {
        this.chatStore.push({
          id: randomId('sys'),
          senderId: 'system',
          senderName: 'NullMesh',
          text: `Screen share started without system audio (${audioFallbackReason})`,
          system: true,
        });
      } else if (audioBackend) {
        this.chatStore.push({
          id: randomId('sys'),
          senderId: 'system',
          senderName: 'NullMesh',
          text: `Screen share system audio active (${audioBackend}, 48 kHz stereo)`,
          system: true,
        });
      }

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          void this.stopScreenShare();
        };
      }

      for (const ctx of this.peerCtx.values()) {
        if (videoTrack) {
          if (ctx.screenSender) {
            await ctx.screenSender.replaceTrack(videoTrack);
          } else {
            ctx.screenSender = ctx.pc.addTrack(videoTrack, stream);
            this.applyCodecPreferences(ctx.screenSender);
            this.attachSFrameTransform(ctx.screenSender, 'encrypt', 'video', ctx.peerId);
          }
          await this.applySenderBitrateForPeer(ctx.peerId);
        }
        const sysAudio = stream.getAudioTracks()[0];
        if (sysAudio) {
          if (ctx.screenAudioSender) {
            await ctx.screenAudioSender.replaceTrack(sysAudio);
          } else {
            ctx.screenAudioSender = ctx.pc.addTrack(sysAudio, stream);
            this.attachSFrameTransform(ctx.screenAudioSender, 'encrypt', 'audio', ctx.peerId);
          }
        }
      }

      await this.broadcastDataChannel({ kind: 'slot-claim', claim: claim.claim });
      await this.broadcastPresence();
      this.emit();
      return true;
    } catch (err) {
      this.slotGuard.releaseSlot(this.localPeerId);
      await this.capture.stopScreenShare();
      this.error = err instanceof Error ? err.message : 'Screen capture cancelled';
      this.emit();
      return false;
    }
  }

  async stopScreenShare(): Promise<void> {
    await this.capture.stopScreenShare();
    this.slotGuard.releaseSlot(this.localPeerId);

    for (const ctx of this.peerCtx.values()) {
      if (ctx.screenSender) {
        try {
          ctx.pc.removeTrack(ctx.screenSender);
        } catch {
          // ignore
        }
        ctx.screenSender = null;
      }
      if (ctx.screenAudioSender) {
        try {
          ctx.pc.removeTrack(ctx.screenAudioSender);
        } catch {
          // ignore
        }
        ctx.screenAudioSender = null;
      }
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
          ctx.cameraSender = ctx.pc.addTrack(track, stream);
          this.applyCodecPreferences(ctx.cameraSender);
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
    presetId: VideoPresetId | 'auto'
  ): Promise<void> {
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
      ...spec,
    });
    this.emit();
  }

  private async applySenderBitrateForPeer(peerId: string): Promise<void> {
    const ctx = this.peerCtx.get(peerId);
    if (!ctx?.screenSender) return;
    try {
      const params = ctx.screenSender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      const target = this.bandwidth.computePeerEncodingParams(
        peerId,
        Math.max(1, this.peerCtx.size)
      );
      params.encodings[0]!.maxBitrate = target.maxBitrateBps;
      params.encodings[0]!.maxFramerate = target.maxFramerate;
      params.encodings[0]!.scaleResolutionDownBy = target.scaleResolutionDownBy;
      await ctx.screenSender.setParameters(params);
    } catch {
      // Ignore browser parameter constraints if track is closing
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    this.audio.setMuted(muted);
    await this.broadcastPresence();
    this.emit();
  }

  async setDeafened(deafened: boolean): Promise<void> {
    this.audio.setDeafened(deafened);
    await this.broadcastPresence();
    this.emit();
  }

  setPeerVolume(peerId: string, volumePct: number): void {
    this.room?.updatePeer(peerId, { localVolumePct: volumePct });
    this.audio.setRemotePeerVolume(peerId, volumePct);
    this.emit();
  }

  async updateAudioConfig(patch: Partial<AudioPipelineConfig>): Promise<void> {
    const { track, trackReplaced } = await this.audio.updateConfig(patch);
    if (trackReplaced && track) {
      for (const ctx of this.peerCtx.values()) {
        if (ctx.audioSender) {
          await ctx.audioSender.replaceTrack(track);
        } else {
          const stream = this.audio.getLocalStream();
          if (stream) {
            ctx.audioSender = ctx.pc.addTrack(track, stream);
            this.attachSFrameTransform(ctx.audioSender, 'encrypt', 'audio', ctx.peerId);
          }
        }
      }
    }
    this.emit();
  }

  async updateMediaPreferences(opts: {
    preferredCodec?: VideoCodecPreference;
    screenPresetId?: VideoPresetId;
    audioProfileId?: AudioProfileId;
    uplinkCapKbps?: number;
    maxScreenSlots?: number;
  }): Promise<void> {
    if (opts.preferredCodec) this.preferredCodec = opts.preferredCodec;
    if (opts.screenPresetId) {
      this.screenPresetId = opts.screenPresetId;
      this.bandwidth.setSourcePreset(opts.screenPresetId);
      for (const peerId of this.peerCtx.keys()) {
        await this.applySenderBitrateForPeer(peerId);
      }
    }
    if (opts.audioProfileId) {
      this.audioProfileId = opts.audioProfileId;
      await this.audio.updateConfig({ profileId: opts.audioProfileId });
    }
    if (opts.uplinkCapKbps !== undefined) {
      this.bandwidth.setUplinkCapKbps(opts.uplinkCapKbps);
    }
    if (opts.maxScreenSlots !== undefined) {
      const evicted = this.slotGuard.setMaxSlots(opts.maxScreenSlots);
      if (evicted.some((c) => c.peerId === this.localPeerId)) {
        await this.stopScreenShare();
      }
      await this.broadcastDataChannel({
        kind: 'slot-limit',
        maxSlots: this.slotGuard.limit,
      });
    }
    this.emit();
  }

  private async broadcastPresence(): Promise<void> {
    await this.broadcastDataChannel({
      kind: 'presence',
      displayName: this.displayName,
      muted: this.audio.isMuted(),
      deafened: this.audio.isDeafened(),
      cameraActive: Boolean(this.capture.getCameraStream()),
      screenSharing: this.slotGuard.isHoldingSlot(this.localPeerId),
    });
  }

  private async handlePeerDisconnected(peerId: string): Promise<void> {
    const ctx = this.peerCtx.get(peerId);
    if (ctx) {
      try {
        ctx.dc?.close();
        ctx.pc.close();
      } catch {
        // ignore
      }
      this.peerCtx.delete(peerId);
    }
    this.audio.detachRemotePeerAudio(peerId);
    this.slotGuard.releaseSlot(peerId);
    this.bandwidth.removePeer(peerId);
    this.viewerQualitySelections.delete(peerId);

    if (this.room) {
      const { removed, mediaEpoch } = this.room.removePeer(peerId);
      if (removed) {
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
      if (changed || meters.localSpeaking) {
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

    for (const ctx of this.peerCtx.values()) {
      if (ctx.pc.connectionState !== 'connected') continue;
      try {
        const stats = await ctx.pc.getStats();
        let outboundBytes = 0;
        let inboundBytes = 0;
        let rttMs = 0;
        let packetsLost = 0;
        let packetsTotal = 0;
        let actualWidth: number | undefined;
        let actualHeight: number | undefined;
        let actualFps: number | undefined;
        let codecName: string | undefined;
        let encoderImpl: string | undefined;
        let iceRoute: IceRouteType = 'unknown';

        const codecs = new Map<string, string>();
        const localCandidates = new Map<string, string>();

        stats.forEach((report) => {
          if (report.type === 'codec' && typeof report.mimeType === 'string') {
            codecs.set(report.id, report.mimeType.replace('video/', '').toUpperCase());
          }
          if (report.type === 'local-candidate' && typeof report.candidateType === 'string') {
            localCandidates.set(report.id, report.candidateType);
          }
        });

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
            if (report.kind === 'video') {
              actualWidth = report.frameWidth ?? actualWidth;
              actualHeight = report.frameHeight ?? actualHeight;
              actualFps = report.framesPerSecond ?? actualFps;
              encoderImpl = report.encoderImplementation ?? encoderImpl;
              codecName = codecs.get(report.codecId) ?? codecName;
            }
          }
          if (report.type === 'inbound-rtp') {
            inboundBytes += Number(report.bytesReceived ?? 0);
            if (report.kind === 'video') {
              actualWidth = actualWidth ?? report.frameWidth;
              actualHeight = actualHeight ?? report.frameHeight;
              actualFps = actualFps ?? report.framesPerSecond;
              codecName = codecName ?? codecs.get(report.codecId);
            }
            packetsLost += Math.max(0, Number(report.packetsLost ?? 0));
            packetsTotal += Math.max(0, Number(report.packetsReceived ?? 0));
          }
        });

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
              ? /nvenc|amf|vaapi|qsv|mediafoundation|external/i.test(encoderImpl)
              : undefined,
            iceRoute,
          },
          viewerCount
        );
        await this.applySenderBitrateForPeer(ctx.peerId);
      } catch {
        // Ignore transient stats read error
      }
    }
    this.emit();
  }

  async leaveRoom(): Promise<void> {
    this.stopTimers();
    this.signalQueue = Promise.resolve();

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        await this.sendBlindSignal('*', { kind: 'bye' });
        this.ws.send(JSON.stringify({ type: 'leave' }));
      } catch {
        // ignore
      }
    }

    for (const ctx of this.peerCtx.values()) {
      try {
        ctx.dc?.close();
        ctx.pc.close();
      } catch {
        // ignore
      }
    }
    this.peerCtx.clear();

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
    this.chatStore.wipe();

    this.inviteUri = '';
    this.rendezvousToken = '';
    this.publicSignalingUrl = null;
    this.connected = false;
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
