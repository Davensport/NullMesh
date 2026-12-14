import {
  MediaStreamTrack,
  RTCPeerConnection,
  RTCRtpCodecParameters,
  type RTCPeerConnectionConfig,
  type RTCRtpReceiver,
  type RTCRtpTransceiver,
  type RtpPacket,
  useAbsSendTime,
  useFIR,
  useNACK,
  usePLI,
  useREMB,
  useSdesMid,
  useTWCC,
  useTransportWideCC,
} from 'werift';
import type { SupernodeTrackDescriptor } from '@nullmesh/core';

export interface SupernodeIceCandidateInit {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface SupernodeSignalMessage {
  sessionId: string;
  channel: 'pub' | 'sub';
  signalType: 'offer' | 'answer' | 'ice';
  sdp?: string;
  candidate?: SupernodeIceCandidateInit | null;
  streams?: SupernodeTrackDescriptor[];
}

export interface SupernodeStatsSnapshot {
  active: boolean;
  sessionId: string | null;
  relayedStreams: number;
  connectedSubscribers: number;
  relayOutboundKbps: number;
}

export interface SupernodeSfuOptions {
  sessionId: string;
  hostPeerId: string;
  iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  onSignal: (toPeerId: string, signal: SupernodeSignalMessage) => void;
}

interface PublisherRxSlot {
  mid: string;
  kind: 'video' | 'audio';
  track: MediaStreamTrack;
  receiver: RTCRtpReceiver;
  transceiver: RTCRtpTransceiver;
}

interface PublishedStreamEntry {
  streamId: string;
  mediaStreamId: string;
  broadcasterPeerId: string;
  label: string;
  videoMid: string | null;
  audioMid: string | null;
  videoRx: PublisherRxSlot | null;
  audioRx: PublisherRxSlot | null;
  videoMediaSsrc: number | null;
  videoRtpUnsub: (() => void) | null;
  audioRtpUnsub: (() => void) | null;
  lastPliAtMs: number;
}

interface PublisherPeerState {
  peerId: string;
  pc: RTCPeerConnection;
  chain: Promise<void>;
  pendingIce: SupernodeIceCandidateInit[];
  hasRemoteDesc: boolean;
  desiredDescriptors: SupernodeTrackDescriptor[];
  rxByMid: Map<string, PublisherRxSlot>;
}

interface SubscriberTrackPair {
  streamId: string;
  mediaStreamId: string;
  broadcasterPeerId: string;
  label: string;
  videoTrack: MediaStreamTrack<'video'> | null;
  videoTransceiver: RTCRtpTransceiver | null;
  videoCodecKey: string | null;
  videoKeyUnsub: (() => void) | null;
  audioTrack: MediaStreamTrack<'audio'> | null;
  audioTransceiver: RTCRtpTransceiver | null;
}

interface SubscriberPeerState {
  peerId: string;
  pc: RTCPeerConnection;
  offerChain: Promise<void>;
  signalChain: Promise<void>;
  pendingIce: SupernodeIceCandidateInit[];
  hasRemoteDesc: boolean;
  hiddenStreamIds: Set<string>;
  tracks: Map<string, SubscriberTrackPair>;
  needsResync: boolean;
  pliTimers: number[];
}

function createVideoCodecs(): RTCRtpCodecParameters[] {
  const feedback = [useNACK(), usePLI(), useFIR(), useREMB(), useTWCC()];
  return [
    new RTCRtpCodecParameters({
      mimeType: 'video/AV1',
      clockRate: 90000,
      rtcpFeedback: feedback,
    }),
    new RTCRtpCodecParameters({
      mimeType: 'video/H264',
      clockRate: 90000,
      parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d0032',
      rtcpFeedback: feedback,
    }),
    new RTCRtpCodecParameters({
      mimeType: 'video/H264',
      clockRate: 90000,
      parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
      rtcpFeedback: feedback,
    }),
    new RTCRtpCodecParameters({
      mimeType: 'video/H264',
      clockRate: 90000,
      parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032',
      rtcpFeedback: feedback,
    }),
    new RTCRtpCodecParameters({
      mimeType: 'video/H264',
      clockRate: 90000,
      parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f',
      rtcpFeedback: feedback,
    }),
    new RTCRtpCodecParameters({
      mimeType: 'video/H265',
      clockRate: 90000,
      rtcpFeedback: feedback,
    }),
    new RTCRtpCodecParameters({
      mimeType: 'video/VP9',
      clockRate: 90000,
      parameters: 'profile-id=0',
      rtcpFeedback: feedback,
    }),
    new RTCRtpCodecParameters({
      mimeType: 'video/VP9',
      clockRate: 90000,
      rtcpFeedback: feedback,
    }),
    new RTCRtpCodecParameters({
      mimeType: 'video/VP8',
      clockRate: 90000,
      rtcpFeedback: feedback,
    }),
  ];
}

function createAudioCodecs(): RTCRtpCodecParameters[] {
  return [
    new RTCRtpCodecParameters({
      mimeType: 'audio/opus',
      clockRate: 48000,
      channels: 2,
      parameters: 'minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1',
    }),
  ];
}

function getNegotiatedPrimaryVideoCodec(slot: PublisherRxSlot | null): RTCRtpCodecParameters | null {
  if (!slot) return null;
  if (slot.track.codec && !slot.track.codec.mimeType.toLowerCase().includes('rtx')) {
    return slot.track.codec;
  }
  const nonRtx = slot.transceiver.codecs.find(
    (c) => !c.mimeType.toLowerCase().includes('rtx')
  );
  return nonRtx ?? null;
}

function codecKeyOf(codec: RTCRtpCodecParameters | null): string | null {
  if (!codec) return null;
  return `${codec.mimeType.toLowerCase()}|${codec.parameters ?? ''}`;
}

function orderVideoCodecsForPublisher(
  preferred: RTCRtpCodecParameters | null
): RTCRtpCodecParameters[] {
  const candidates = createVideoCodecs();
  if (!preferred) return candidates;
  const wantMime = preferred.mimeType.toLowerCase();
  const wantParams = (preferred.parameters ?? '').toLowerCase();
  const exact: RTCRtpCodecParameters[] = [];
  const sameMime: RTCRtpCodecParameters[] = [];
  const rest: RTCRtpCodecParameters[] = [];
  for (const c of candidates) {
    if (c.mimeType.toLowerCase() === wantMime) {
      if ((c.parameters ?? '').toLowerCase() === wantParams) {
        exact.push(c);
      } else {
        sameMime.push(c);
      }
    } else {
      rest.push(c);
    }
  }
  return [...exact, ...sameMime, ...rest];
}

/**
 * Pure-RAM, zero-trace E2EE Selective Forwarding Unit for NullMesh Hybrid Supernode.
 * Forwards raw (already SFrame-encrypted) screen-share RTP packets between peers
 * without ever holding room media keys or transcoding video/audio.
 */
export class SupernodeSfu {
  private readonly sessionId: string;
  private readonly hostPeerId: string;
  private readonly iceServers: Array<{
    urls: string | string[];
    username?: string;
    credential?: string;
  }>;
  private readonly onSignal: (toPeerId: string, signal: SupernodeSignalMessage) => void;

  private readonly publishers = new Map<string, PublisherPeerState>();
  private readonly subscribers = new Map<string, SubscriberPeerState>();
  private readonly publishedStreams = new Map<string, PublishedStreamEntry>();
  private readonly forwardedBytesSamples: Array<{ ts: number; bytes: number }> = [];
  private stopped = false;

  constructor(options: SupernodeSfuOptions) {
    this.sessionId = options.sessionId;
    this.hostPeerId = options.hostPeerId;
    this.iceServers =
      options.iceServers ?? [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ];
    this.onSignal = options.onSignal;
  }

  private createPeerConnectionConfig(): RTCPeerConnectionConfig {
    return {
      iceServers: this.iceServers,
      iceUseDefaultStunServer: this.iceServers.length > 0,
      iceGatheringCompletion: 'standard',
      codecs: {
        audio: createAudioCodecs(),
        video: createVideoCodecs(),
      },
      headerExtensions: {
        audio: [useSdesMid(), useAbsSendTime(), useTransportWideCC()],
        video: [useSdesMid(), useAbsSendTime(), useTransportWideCC()],
      },
    };
  }

  private emitIce(
    peerId: string,
    channel: 'pub' | 'sub',
    cand: { candidate?: string; sdpMid?: string; sdpMLineIndex?: number; usernameFragment?: string } | undefined
  ): void {
    if (this.stopped) return;
    if (!cand || !cand.candidate) return;
    this.onSignal(peerId, {
      sessionId: this.sessionId,
      channel,
      signalType: 'ice',
      candidate: {
        candidate: cand.candidate,
        sdpMid: cand.sdpMid ?? null,
        sdpMLineIndex: cand.sdpMLineIndex ?? null,
        usernameFragment: cand.usernameFragment ?? null,
      },
    });
  }

  private getOrCreatePublisher(peerId: string): PublisherPeerState {
    const existing = this.publishers.get(peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(this.createPeerConnectionConfig());
    const state: PublisherPeerState = {
      peerId,
      pc,
      chain: Promise.resolve(),
      pendingIce: [],
      hasRemoteDesc: false,
      desiredDescriptors: [],
      rxByMid: new Map(),
    };

    pc.onIceCandidate.subscribe((cand) => {
      this.emitIce(peerId, 'pub', cand);
    });

    pc.ontrack = (ev) => {
      const mid = ev.transceiver.mid ?? '';
      if (!mid) return;
      const kind: 'video' | 'audio' = ev.track.kind === 'audio' ? 'audio' : 'video';
      state.rxByMid.set(mid, {
        mid,
        kind,
        track: ev.track,
        receiver: ev.receiver,
        transceiver: ev.transceiver,
      });
    };

    this.publishers.set(peerId, state);
    return state;
  }

  ensureSubscriber(peerId: string): void {
    if (this.stopped) return;
    const isNew = !this.subscribers.has(peerId);
    const sub = this.getOrCreateSubscriber(peerId);
    if (isNew && this.hasStreamsForSubscriber(peerId)) {
      this.scheduleSubscriberSync(sub);
    }
  }

  private hasStreamsForSubscriber(peerId: string): boolean {
    for (const stream of this.publishedStreams.values()) {
      if (stream.broadcasterPeerId !== peerId) return true;
    }
    return false;
  }

  private getOrCreateSubscriber(peerId: string): SubscriberPeerState {
    const existing = this.subscribers.get(peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(this.createPeerConnectionConfig());
    const state: SubscriberPeerState = {
      peerId,
      pc,
      offerChain: Promise.resolve(),
      signalChain: Promise.resolve(),
      pendingIce: [],
      hasRemoteDesc: false,
      hiddenStreamIds: new Set(),
      tracks: new Map(),
      needsResync: false,
      pliTimers: [],
    };

    pc.onIceCandidate.subscribe((cand) => {
      this.emitIce(peerId, 'sub', cand);
    });

    this.subscribers.set(peerId, state);
    return state;
  }

  setHiddenStreams(peerId: string, hiddenStreamIds: string[]): void {
    if (this.stopped) return;
    const sub = this.getOrCreateSubscriber(peerId);
    const prevHidden = new Set(sub.hiddenStreamIds);
    sub.hiddenStreamIds = new Set(hiddenStreamIds);
    for (const stream of this.publishedStreams.values()) {
      if (
        stream.broadcasterPeerId !== peerId &&
        prevHidden.has(stream.streamId) &&
        !sub.hiddenStreamIds.has(stream.streamId)
      ) {
        this.requestKeyframe(stream.streamId);
      }
    }
    if (!this.hasStreamsForSubscriber(peerId) && sub.tracks.size === 0) {
      return;
    }
    if (sub.tracks.size === 0 && this.hasStreamsForSubscriber(peerId)) {
      this.scheduleSubscriberSync(sub);
    }
  }

  async handleSignal(fromPeerId: string, signal: SupernodeSignalMessage): Promise<void> {
    if (this.stopped || signal.sessionId !== this.sessionId) return;

    if (signal.channel === 'pub') {
      const pub = this.getOrCreatePublisher(fromPeerId);
      pub.chain = pub.chain
        .then(async () => {
          if (this.stopped || this.publishers.get(fromPeerId) !== pub) return;
          if (signal.signalType === 'offer' && signal.sdp) {
            if (signal.streams) {
              pub.desiredDescriptors = signal.streams;
            }
            await pub.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
            pub.hasRemoteDesc = true;
            await this.flushPendingIce(pub.pc, pub.pendingIce);

            // Capture any already-associated transceiver receivers in case ontrack fired or updated
            for (const tr of pub.pc.getTransceivers()) {
              const mid = tr.mid ?? '';
              if (!mid) continue;
              const rxTrack = tr.receiver.track;
              if (rxTrack && !pub.rxByMid.has(mid)) {
                pub.rxByMid.set(mid, {
                  mid,
                  kind: tr.kind === 'audio' ? 'audio' : 'video',
                  track: rxTrack,
                  receiver: tr.receiver,
                  transceiver: tr,
                });
              }
            }

            const answer = await pub.pc.createAnswer();
            await pub.pc.setLocalDescription(answer);
            this.onSignal(fromPeerId, {
              sessionId: this.sessionId,
              channel: 'pub',
              signalType: 'answer',
              sdp: pub.pc.localDescription?.sdp ?? answer.sdp,
            });

            this.reconcilePublishedStreams(fromPeerId, pub);
          } else if (signal.signalType === 'ice' && signal.candidate?.candidate) {
            if (!pub.hasRemoteDesc) {
              pub.pendingIce.push(signal.candidate);
            } else {
              await pub.pc.addIceCandidate(signal.candidate as Parameters<RTCPeerConnection['addIceCandidate']>[0]).catch(() => {});
            }
          }
        })
        .catch(() => {});
      await pub.chain;
      return;
    }

    if (signal.channel === 'sub') {
      const sub = this.getOrCreateSubscriber(fromPeerId);
      sub.signalChain = sub.signalChain
        .then(async () => {
          if (this.stopped || this.subscribers.get(fromPeerId) !== sub) return;
          if (signal.signalType === 'answer' && signal.sdp) {
            await sub.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
            sub.hasRemoteDesc = true;
            await this.flushPendingIce(sub.pc, sub.pendingIce);

            // Trigger keyframe bursts so subscribers immediately decode video after answer commits
            const streamIds = Array.from(sub.tracks.keys());
            for (const streamId of streamIds) {
              this.requestKeyframe(streamId, true);
              const t1 = setTimeout(() => {
                if (!this.stopped) this.requestKeyframe(streamId, true);
              }, 400) as unknown as number;
              const t2 = setTimeout(() => {
                if (!this.stopped) this.requestKeyframe(streamId, true);
              }, 1200) as unknown as number;
              sub.pliTimers.push(t1, t2);
            }

            if (sub.needsResync) {
              sub.needsResync = false;
              this.scheduleSubscriberSync(sub);
            }
          } else if (signal.signalType === 'ice' && signal.candidate?.candidate) {
            if (!sub.hasRemoteDesc) {
              sub.pendingIce.push(signal.candidate);
            } else {
              await sub.pc.addIceCandidate(signal.candidate as Parameters<RTCPeerConnection['addIceCandidate']>[0]).catch(() => {});
            }
          }
        })
        .catch(() => {});
      await sub.signalChain;
    }
  }

  private async flushPendingIce(
    pc: RTCPeerConnection,
    queue: SupernodeIceCandidateInit[]
  ): Promise<void> {
    if (queue.length === 0) return;
    const drained = queue.splice(0, queue.length);
    for (const cand of drained) {
      if (!cand.candidate) continue;
      await pc
        .addIceCandidate(cand as Parameters<RTCPeerConnection['addIceCandidate']>[0])
        .catch(() => {});
    }
  }

  private reconcilePublishedStreams(peerId: string, pub: PublisherPeerState): void {
    const desiredById = new Map<string, SupernodeTrackDescriptor>();
    for (const desc of pub.desiredDescriptors) {
      desiredById.set(desc.streamId, desc);
    }

    let changed = false;

    for (const [streamId, existing] of Array.from(this.publishedStreams.entries())) {
      if (existing.broadcasterPeerId !== peerId) continue;
      if (!desiredById.has(streamId)) {
        this.teardownPublishedStream(existing);
        this.publishedStreams.delete(streamId);
        changed = true;
      }
    }

    for (const desc of pub.desiredDescriptors) {
      const videoRx = desc.videoMid ? pub.rxByMid.get(desc.videoMid) ?? null : null;
      const audioRx = desc.audioMid ? pub.rxByMid.get(desc.audioMid) ?? null : null;

      let entry = this.publishedStreams.get(desc.streamId);
      if (!entry) {
        entry = {
          streamId: desc.streamId,
          mediaStreamId: desc.mediaStreamId,
          broadcasterPeerId: peerId,
          label: desc.label,
          videoMid: desc.videoMid ?? null,
          audioMid: desc.audioMid ?? null,
          videoRx: null,
          audioRx: null,
          videoMediaSsrc: null,
          videoRtpUnsub: null,
          audioRtpUnsub: null,
          lastPliAtMs: 0,
        };
        this.publishedStreams.set(desc.streamId, entry);
        changed = true;
      } else {
        if (entry.label !== desc.label || entry.mediaStreamId !== desc.mediaStreamId) {
          entry.label = desc.label;
          entry.mediaStreamId = desc.mediaStreamId;
        }
      }

      if (entry.videoRx !== videoRx) {
        entry.videoRtpUnsub?.();
        entry.videoRtpUnsub = null;
        entry.videoRx = videoRx;
        entry.videoMid = desc.videoMid ?? null;
        if (videoRx) {
          const capturedEntry = entry;
          const { unSubscribe } = videoRx.track.onReceiveRtp.subscribe((rtp) => {
            this.handleUpstreamRtp(capturedEntry, 'video', rtp);
          });
          entry.videoRtpUnsub = () => unSubscribe();
        }
        changed = true;
      }

      if (entry.audioRx !== audioRx) {
        entry.audioRtpUnsub?.();
        entry.audioRtpUnsub = null;
        entry.audioRx = audioRx;
        entry.audioMid = desc.audioMid ?? null;
        if (audioRx) {
          const capturedEntry = entry;
          const { unSubscribe } = audioRx.track.onReceiveRtp.subscribe((rtp) => {
            this.handleUpstreamRtp(capturedEntry, 'audio', rtp);
          });
          entry.audioRtpUnsub = () => unSubscribe();
        }
        changed = true;
      }
    }

    if (changed) {
      this.syncAllSubscribers();
    }
  }

  private teardownPublishedStream(entry: PublishedStreamEntry): void {
    entry.videoRtpUnsub?.();
    entry.videoRtpUnsub = null;
    entry.audioRtpUnsub?.();
    entry.audioRtpUnsub = null;
  }

  private handleUpstreamRtp(
    stream: PublishedStreamEntry,
    kind: 'video' | 'audio',
    rtp: RtpPacket
  ): void {
    if (this.stopped) return;
    if (kind === 'video') {
      stream.videoMediaSsrc = rtp.header.ssrc >>> 0;
    }
    const packetLen = rtp.serializeSize;
    const now = Date.now();

    for (const sub of this.subscribers.values()) {
      if (sub.peerId === stream.broadcasterPeerId) continue;
      if (sub.hiddenStreamIds.has(stream.streamId)) continue;
      const pair = sub.tracks.get(stream.streamId);
      if (!pair) continue;
      const outTrack = kind === 'video' ? pair.videoTrack : pair.audioTrack;
      if (!outTrack || outTrack.stopped) continue;
      try {
        // Clone so each subscriber sender rewrites ssrc/payloadType/seq independently
        outTrack.writeRtp(rtp.clone());
        this.recordForwardedBytes(now, packetLen);
      } catch {
        // Ignore transient write errors while track closes
      }
    }
  }

  private recordForwardedBytes(now: number, bytes: number): void {
    this.forwardedBytesSamples.push({ ts: now, bytes });
    const cutoff = now - 2500;
    while (this.forwardedBytesSamples.length > 0 && this.forwardedBytesSamples[0]!.ts < cutoff) {
      this.forwardedBytesSamples.shift();
    }
  }

  requestKeyframe(streamId: string, force = false): void {
    if (this.stopped) return;
    const entry = this.publishedStreams.get(streamId);
    if (!entry?.videoRx) return;
    const now = Date.now();
    if (!force && now - entry.lastPliAtMs < 350) return;
    const ssrc = entry.videoMediaSsrc ?? entry.videoRx.track.ssrc;
    if (ssrc === undefined) return;
    entry.lastPliAtMs = now;
    void entry.videoRx.receiver.sendRtcpPLI(ssrc).catch(() => {});
  }

  syncAllSubscribers(): void {
    if (this.stopped) return;
    for (const sub of this.subscribers.values()) {
      this.scheduleSubscriberSync(sub);
    }
  }

  private scheduleSubscriberSync(sub: SubscriberPeerState): void {
    if (this.stopped) return;
    sub.offerChain = sub.offerChain
      .then(async () => {
        if (this.stopped || this.subscribers.get(sub.peerId) !== sub) return;
        await this.syncSubscriberNow(sub);
      })
      .catch(() => {});
  }

  private async syncSubscriberNow(sub: SubscriberPeerState): Promise<void> {
    if (sub.pc.signalingState !== 'stable') {
      sub.needsResync = true;
      return;
    }

    const desired = Array.from(this.publishedStreams.values()).filter(
      (s) => s.broadcasterPeerId !== sub.peerId
    );
    const desiredIds = new Set(desired.map((s) => s.streamId));
    let dirty = false;

    for (const [streamId, pair] of Array.from(sub.tracks.entries())) {
      if (!desiredIds.has(streamId)) {
        pair.videoKeyUnsub?.();
        if (pair.videoTransceiver) {
          try {
            sub.pc.removeTrack(pair.videoTransceiver.sender);
          } catch {
            // ignore
          }
        }
        if (pair.audioTransceiver) {
          try {
            sub.pc.removeTrack(pair.audioTransceiver.sender);
          } catch {
            // ignore
          }
        }
        pair.videoTrack?.stop();
        pair.audioTrack?.stop();
        sub.tracks.delete(streamId);
        dirty = true;
      }
    }

    for (const pubStream of desired) {
      let pair = sub.tracks.get(pubStream.streamId);
      const wantVideo = Boolean(pubStream.videoRx);
      const wantAudio = Boolean(pubStream.audioRx);
      const pubVideoCodec = getNegotiatedPrimaryVideoCodec(pubStream.videoRx);
      const wantVideoCodecKey = codecKeyOf(pubVideoCodec);

      if (!pair) {
        pair = {
          streamId: pubStream.streamId,
          mediaStreamId: pubStream.mediaStreamId,
          broadcasterPeerId: pubStream.broadcasterPeerId,
          label: pubStream.label,
          videoTrack: null,
          videoTransceiver: null,
          videoCodecKey: wantVideoCodecKey,
          videoKeyUnsub: null,
          audioTrack: null,
          audioTransceiver: null,
        };
        sub.tracks.set(pubStream.streamId, pair);
      } else {
        pair.label = pubStream.label;
        pair.mediaStreamId = pubStream.mediaStreamId;
      }

      if (wantVideo && !pair.videoTrack) {
        const videoTrack = new MediaStreamTrack({
          kind: 'video',
          streamId: pubStream.mediaStreamId,
        });
        const videoTr = sub.pc.addTransceiver(videoTrack, {
          direction: 'sendonly',
        });
        if (pubVideoCodec) {
          videoTr.setCodecPreferences(orderVideoCodecsForPublisher(pubVideoCodec));
        }
        const capturedStreamId = pubStream.streamId;
        const { unSubscribe: keyUnsub } = videoTr.sender.onKeyFrameRequest.subscribe(() => {
          this.requestKeyframe(capturedStreamId);
        });
        pair.videoTrack = videoTrack;
        pair.videoTransceiver = videoTr;
        pair.videoCodecKey = wantVideoCodecKey;
        pair.videoKeyUnsub = () => keyUnsub();
        dirty = true;
      } else if (wantVideo && pair.videoTransceiver && pubVideoCodec && pair.videoCodecKey !== wantVideoCodecKey) {
        pair.videoTransceiver.setCodecPreferences(orderVideoCodecsForPublisher(pubVideoCodec));
        pair.videoCodecKey = wantVideoCodecKey;
        dirty = true;
      } else if (!wantVideo && pair.videoTrack) {
        pair.videoKeyUnsub?.();
        pair.videoKeyUnsub = null;
        if (pair.videoTransceiver) {
          try {
            sub.pc.removeTrack(pair.videoTransceiver.sender);
          } catch {
            // ignore
          }
        }
        pair.videoTrack.stop();
        pair.videoTrack = null;
        pair.videoTransceiver = null;
        pair.videoCodecKey = null;
        dirty = true;
      }

      if (wantAudio && !pair.audioTrack) {
        const audioTrack = new MediaStreamTrack({
          kind: 'audio',
          streamId: pubStream.mediaStreamId,
        });
        const audioTr = sub.pc.addTransceiver(audioTrack, {
          direction: 'sendonly',
        });
        pair.audioTrack = audioTrack;
        pair.audioTransceiver = audioTr;
        dirty = true;
      } else if (!wantAudio && pair.audioTrack) {
        if (pair.audioTransceiver) {
          try {
            sub.pc.removeTrack(pair.audioTransceiver.sender);
          } catch {
            // ignore
          }
        }
        pair.audioTrack.stop();
        pair.audioTrack = null;
        pair.audioTransceiver = null;
        dirty = true;
      }
    }

    if (!dirty) return;
    if (sub.tracks.size === 0 && sub.pc.getTransceivers().length === 0) return;

    const offer = await sub.pc.createOffer();
    await sub.pc.setLocalDescription(offer);

    const descriptors: SupernodeTrackDescriptor[] = [];
    for (const pair of sub.tracks.values()) {
      descriptors.push({
        streamId: pair.streamId,
        mediaStreamId: pair.mediaStreamId,
        broadcasterPeerId: pair.broadcasterPeerId,
        label: pair.label,
        ...(pair.videoTransceiver?.mid ? { videoMid: pair.videoTransceiver.mid } : {}),
        ...(pair.audioTransceiver?.mid ? { audioMid: pair.audioTransceiver.mid } : {}),
      });
    }

    this.onSignal(sub.peerId, {
      sessionId: this.sessionId,
      channel: 'sub',
      signalType: 'offer',
      sdp: sub.pc.localDescription?.sdp ?? offer.sdp,
      streams: descriptors,
    });
  }

  removePeer(peerId: string): void {
    const pub = this.publishers.get(peerId);
    if (pub) {
      this.publishers.delete(peerId);
      void pub.pc.close().catch(() => {});
    }

    let removedStreams = false;
    for (const [streamId, entry] of Array.from(this.publishedStreams.entries())) {
      if (entry.broadcasterPeerId === peerId) {
        this.teardownPublishedStream(entry);
        this.publishedStreams.delete(streamId);
        removedStreams = true;
      }
    }

    const sub = this.subscribers.get(peerId);
    if (sub) {
      for (const timer of sub.pliTimers) {
        clearTimeout(timer);
      }
      for (const pair of sub.tracks.values()) {
        pair.videoKeyUnsub?.();
        pair.videoTrack?.stop();
        pair.audioTrack?.stop();
      }
      sub.tracks.clear();
      this.subscribers.delete(peerId);
      void sub.pc.close().catch(() => {});
    }

    if (removedStreams) {
      this.syncAllSubscribers();
    }
  }

  getStats(): SupernodeStatsSnapshot {
    const now = Date.now();
    const cutoff = now - 2000;
    let totalBytes = 0;
    for (const sample of this.forwardedBytesSamples) {
      if (sample.ts >= cutoff) {
        totalBytes += sample.bytes;
      }
    }
    const relayOutboundKbps = Math.round((totalBytes * 8) / 2 / 1000);
    return {
      active: !this.stopped,
      sessionId: this.stopped ? null : this.sessionId,
      relayedStreams: this.publishedStreams.size,
      connectedSubscribers: this.subscribers.size,
      relayOutboundKbps,
    };
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const entry of this.publishedStreams.values()) {
      this.teardownPublishedStream(entry);
    }
    this.publishedStreams.clear();
    for (const pub of this.publishers.values()) {
      void pub.pc.close().catch(() => {});
    }
    this.publishers.clear();
    for (const sub of this.subscribers.values()) {
      for (const timer of sub.pliTimers) {
        clearTimeout(timer);
      }
      for (const pair of sub.tracks.values()) {
        pair.videoKeyUnsub?.();
        pair.videoTrack?.stop();
        pair.audioTrack?.stop();
      }
      sub.tracks.clear();
      void sub.pc.close().catch(() => {});
    }
    this.subscribers.clear();
    this.forwardedBytesSamples.length = 0;
  }
}
