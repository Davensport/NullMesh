import { describe, expect, it } from 'vitest';
import {
  MediaStreamTrack,
  RTCPeerConnection,
  RTCRtpCodecParameters,
  RtpHeader,
  RtpPacket,
  useAbsSendTime,
  useFIR,
  useNACK,
  usePLI,
  useREMB,
  useSdesMid,
  useTWCC,
  useTransportWideCC,
} from 'werift';
import {
  SFrameCryptoEngine,
  decryptVideoFrame,
  deriveRoomMediaKeyMaterial,
  encryptVideoFrame,
  generateRoomInvite,
  isValidDataChannelPayload,
} from '@nullmesh/core';
import { SupernodeSfu, type SupernodeSignalMessage } from '../electron/supernodeSfu.js';

function createTestClientPeerConnection(): RTCPeerConnection {
  const feedback = [useNACK(), usePLI(), useFIR(), useREMB(), useTWCC()];
  return new RTCPeerConnection({
    iceServers: [],
    iceUseDefaultStunServer: false,
    iceGatheringCompletion: 'standard',
    codecs: {
      audio: [
        new RTCRtpCodecParameters({
          mimeType: 'audio/opus',
          clockRate: 48000,
          channels: 2,
          parameters: 'minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1',
        }),
      ],
      video: [
        new RTCRtpCodecParameters({
          mimeType: 'video/AV1',
          clockRate: 90000,
          rtcpFeedback: feedback,
        }),
      ],
    },
    headerExtensions: {
      audio: [useSdesMid(), useAbsSendTime(), useTransportWideCC()],
      video: [useSdesMid(), useAbsSendTime(), useTransportWideCC()],
    },
  });
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 8000,
  stepMs = 25
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Hybrid Supernode Protocol Validators & In-RAM E2EE SFU Relay', () => {
  it('validates supernode-state, supernode-signal, and supernode-watch payloads safely', () => {
    expect(
      isValidDataChannelPayload({
        kind: 'supernode-state',
        active: true,
        hostPeerId: 'peer_host_1',
        hostDisplayName: 'Davenport',
        sessionId: 'sn_1234',
      })
    ).toBe(true);

    expect(
      isValidDataChannelPayload({
        kind: 'supernode-signal',
        sessionId: 'sn_1234',
        channel: 'pub',
        signalType: 'offer',
        sdp: 'v=0...',
        streams: [
          {
            streamId: 'peer_1#1',
            mediaStreamId: 'ms-1',
            broadcasterPeerId: 'peer_1',
            label: 'Game Window',
            videoMid: '0',
            audioMid: '1',
          },
        ],
      })
    ).toBe(true);

    expect(
      isValidDataChannelPayload({
        kind: 'supernode-watch',
        sessionId: 'sn_1234',
        hiddenStreamIds: ['peer_1#1'],
      })
    ).toBe(true);

    expect(
      isValidDataChannelPayload({
        kind: 'supernode-signal',
        sessionId: 'sn_1234',
        channel: 'invalid' as 'pub',
        signalType: 'offer',
      })
    ).toBe(false);

    expect(
      isValidDataChannelPayload({
        kind: 'supernode-watch',
        sessionId: '',
        hiddenStreamIds: [],
      })
    ).toBe(false);
  });

  it(
    'relays SFrame-encrypted video and audio from 1 publisher to 2 subscribers blindly and respects hiddenStreamIds',
    async () => {
      const invite = await generateRoomInvite();
      const epochMat = await deriveRoomMediaKeyMaterial(invite.secret, 1);

      const pubSframe = new SFrameCryptoEngine();
      const sub1Sframe = new SFrameCryptoEngine();
      const sub2Sframe = new SFrameCryptoEngine();
      await pubSframe.setEpochKey(1, epochMat.keyBytes, epochMat.baseSalt, true);
      await sub1Sframe.setEpochKey(1, epochMat.keyBytes, epochMat.baseSalt, true);
      await sub2Sframe.setEpochKey(1, epochMat.keyBytes, epochMat.baseSalt, true);

      const sessionId = 'sn_test_session';
      const streamId = 'broadcaster#1';

      const pubPc = createTestClientPeerConnection();
      const sub1Pc = createTestClientPeerConnection();
      const sub2Pc = createTestClientPeerConnection();

      const sub1VideoPackets: Uint8Array[] = [];
      const sub1AudioPackets: Uint8Array[] = [];
      const sub2VideoPackets: Uint8Array[] = [];
      const sub2AudioPackets: Uint8Array[] = [];

      const sub1PendingIce: Array<Parameters<RTCPeerConnection['addIceCandidate']>[0]> = [];
      const sub2PendingIce: Array<Parameters<RTCPeerConnection['addIceCandidate']>[0]> = [];
      const pubPendingIce: Array<Parameters<RTCPeerConnection['addIceCandidate']>[0]> = [];

      const sub1Chain = { p: Promise.resolve() };
      const sub2Chain = { p: Promise.resolve() };
      const pubChain = { p: Promise.resolve() };

      sub1Pc.ontrack = (ev) => {
        ev.track.onReceiveRtp.subscribe((rtp) => {
          const copy = new Uint8Array(rtp.payload);
          if (ev.track.kind === 'video') sub1VideoPackets.push(copy);
          else sub1AudioPackets.push(copy);
        });
      };

      sub2Pc.ontrack = (ev) => {
        ev.track.onReceiveRtp.subscribe((rtp) => {
          const copy = new Uint8Array(rtp.payload);
          if (ev.track.kind === 'video') sub2VideoPackets.push(copy);
          else sub2AudioPackets.push(copy);
        });
      };

      const sfu = new SupernodeSfu({
        sessionId,
        hostPeerId: 'host',
        iceServers: [],
        onSignal: (toPeerId: string, signal: SupernodeSignalMessage) => {
          if (toPeerId === 'broadcaster' && signal.channel === 'pub') {
            pubChain.p = pubChain.p.then(async () => {
              if (signal.signalType === 'answer' && signal.sdp) {
                await pubPc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
                for (const c of pubPendingIce.splice(0)) {
                  await pubPc.addIceCandidate(c).catch(() => {});
                }
              } else if (signal.signalType === 'ice' && signal.candidate?.candidate) {
                if (!pubPc.remoteDescription) pubPendingIce.push(signal.candidate);
                else await pubPc.addIceCandidate(signal.candidate).catch(() => {});
              }
            });
          } else if (toPeerId === 'sub1' && signal.channel === 'sub') {
            sub1Chain.p = sub1Chain.p.then(async () => {
              if (signal.signalType === 'offer' && signal.sdp) {
                await sub1Pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
                for (const c of sub1PendingIce.splice(0)) {
                  await sub1Pc.addIceCandidate(c).catch(() => {});
                }
                const ans = await sub1Pc.createAnswer();
                await sub1Pc.setLocalDescription(ans);
                await sfu.handleSignal('sub1', {
                  sessionId,
                  channel: 'sub',
                  signalType: 'answer',
                  sdp: sub1Pc.localDescription?.sdp ?? ans.sdp,
                });
              } else if (signal.signalType === 'ice' && signal.candidate?.candidate) {
                if (!sub1Pc.remoteDescription) sub1PendingIce.push(signal.candidate);
                else await sub1Pc.addIceCandidate(signal.candidate).catch(() => {});
              }
            });
          } else if (toPeerId === 'sub2' && signal.channel === 'sub') {
            sub2Chain.p = sub2Chain.p.then(async () => {
              if (signal.signalType === 'offer' && signal.sdp) {
                await sub2Pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
                for (const c of sub2PendingIce.splice(0)) {
                  await sub2Pc.addIceCandidate(c).catch(() => {});
                }
                const ans = await sub2Pc.createAnswer();
                await sub2Pc.setLocalDescription(ans);
                await sfu.handleSignal('sub2', {
                  sessionId,
                  channel: 'sub',
                  signalType: 'answer',
                  sdp: sub2Pc.localDescription?.sdp ?? ans.sdp,
                });
              } else if (signal.signalType === 'ice' && signal.candidate?.candidate) {
                if (!sub2Pc.remoteDescription) sub2PendingIce.push(signal.candidate);
                else await sub2Pc.addIceCandidate(signal.candidate).catch(() => {});
              }
            });
          }
        },
      });

      pubPc.onIceCandidate.subscribe((cand) => {
        if (!cand?.candidate) return;
        void sfu.handleSignal('broadcaster', {
          sessionId,
          channel: 'pub',
          signalType: 'ice',
          candidate: {
            candidate: cand.candidate,
            sdpMid: cand.sdpMid ?? null,
            sdpMLineIndex: cand.sdpMLineIndex ?? null,
            usernameFragment: cand.usernameFragment ?? null,
          },
        });
      });

      sub1Pc.onIceCandidate.subscribe((cand) => {
        if (!cand?.candidate) return;
        void sfu.handleSignal('sub1', {
          sessionId,
          channel: 'sub',
          signalType: 'ice',
          candidate: {
            candidate: cand.candidate,
            sdpMid: cand.sdpMid ?? null,
            sdpMLineIndex: cand.sdpMLineIndex ?? null,
            usernameFragment: cand.usernameFragment ?? null,
          },
        });
      });

      sub2Pc.onIceCandidate.subscribe((cand) => {
        if (!cand?.candidate) return;
        void sfu.handleSignal('sub2', {
          sessionId,
          channel: 'sub',
          signalType: 'ice',
          candidate: {
            candidate: cand.candidate,
            sdpMid: cand.sdpMid ?? null,
            sdpMLineIndex: cand.sdpMLineIndex ?? null,
            usernameFragment: cand.usernameFragment ?? null,
          },
        });
      });

      sfu.ensureSubscriber('sub1');
      sfu.ensureSubscriber('sub2');

      const pubVideoTrack = new MediaStreamTrack({ kind: 'video', streamId: 'ms-stream-1' });
      const pubAudioTrack = new MediaStreamTrack({ kind: 'audio', streamId: 'ms-stream-1' });
      const vTr = pubPc.addTransceiver(pubVideoTrack, { direction: 'sendonly' });
      const aTr = pubPc.addTransceiver(pubAudioTrack, { direction: 'sendonly' });

      const pubOffer = await pubPc.createOffer();
      await pubPc.setLocalDescription(pubOffer);

      await sfu.handleSignal('broadcaster', {
        sessionId,
        channel: 'pub',
        signalType: 'offer',
        sdp: pubPc.localDescription?.sdp ?? pubOffer.sdp,
        streams: [
          {
            streamId,
            mediaStreamId: 'ms-stream-1',
            broadcasterPeerId: 'broadcaster',
            label: 'Screen 1',
            videoMid: vTr.mid ?? '0',
            audioMid: aTr.mid ?? '1',
          },
        ],
      });

      await waitForCondition(
        () =>
          pubPc.connectionState === 'connected' &&
          sub1Pc.connectionState === 'connected' &&
          sub2Pc.connectionState === 'connected'
      );

      // Small settle for DTLS-SRTP keys on both subscriber senders
      await new Promise((r) => setTimeout(r, 80));

      const plainVideo1 = new Uint8Array([0x12, 0x00, 0x0a, 0xde, 0xad, 0xbe, 0xef, 0x42]);
      const plainAudio1 = new Uint8Array([0xf8, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);

      const encVideo1 = await encryptVideoFrame(pubSframe, plainVideo1, 'broadcaster:video');
      const encAudio1 = await pubSframe.encryptFrame(plainAudio1, 'broadcaster:audio', 0);

      pubVideoTrack.writeRtp(
        new RtpPacket(
          new RtpHeader({ marker: true, sequenceNumber: 100, timestamp: 9000 }),
          Buffer.from(encVideo1)
        )
      );
      pubAudioTrack.writeRtp(
        new RtpPacket(
          new RtpHeader({ marker: true, sequenceNumber: 200, timestamp: 4800 }),
          Buffer.from(encAudio1)
        )
      );

      await waitForCondition(
        () =>
          sub1VideoPackets.length >= 1 &&
          sub2VideoPackets.length >= 1 &&
          sub1AudioPackets.length >= 1 &&
          sub2AudioPackets.length >= 1
      );

      const decVideoSub1 = await decryptVideoFrame(
        sub1Sframe,
        sub1VideoPackets[0]!,
        'broadcaster:video'
      );
      const decVideoSub2 = await decryptVideoFrame(
        sub2Sframe,
        sub2VideoPackets[0]!,
        'broadcaster:video'
      );
      const decAudioSub1 = await sub1Sframe.decryptFrame(
        sub1AudioPackets[0]!,
        'broadcaster:audio',
        0
      );
      const decAudioSub2 = await sub2Sframe.decryptFrame(
        sub2AudioPackets[0]!,
        'broadcaster:audio',
        0
      );

      expect(decVideoSub1).toEqual(plainVideo1);
      expect(decVideoSub2).toEqual(plainVideo1);
      expect(decAudioSub1.frame).toEqual(plainAudio1);
      expect(decAudioSub2.frame).toEqual(plainAudio1);

      // Viewer gating: hide stream from sub1 -> only sub2 receives the next packet
      sfu.setHiddenStreams('sub1', [streamId]);
      const sub1CountBeforeHide = sub1VideoPackets.length;
      const sub2CountBeforeHide = sub2VideoPackets.length;

      const plainVideo2 = new Uint8Array([0x12, 0x00, 0x0b, 0xca, 0xfe, 0xba, 0xbe, 0x99]);
      const encVideo2 = await encryptVideoFrame(pubSframe, plainVideo2, 'broadcaster:video');
      pubVideoTrack.writeRtp(
        new RtpPacket(
          new RtpHeader({ marker: true, sequenceNumber: 101, timestamp: 12000 }),
          Buffer.from(encVideo2)
        )
      );

      await waitForCondition(() => sub2VideoPackets.length > sub2CountBeforeHide);
      await new Promise((r) => setTimeout(r, 80));
      expect(sub1VideoPackets.length).toBe(sub1CountBeforeHide);

      // Unhide stream for sub1 -> packet delivery resumes cleanly
      sfu.setHiddenStreams('sub1', []);
      const plainVideo3 = new Uint8Array([0x12, 0x00, 0x0c, 0x11, 0x22, 0x33, 0x44, 0x55]);
      const encVideo3 = await encryptVideoFrame(pubSframe, plainVideo3, 'broadcaster:video');
      pubVideoTrack.writeRtp(
        new RtpPacket(
          new RtpHeader({ marker: true, sequenceNumber: 102, timestamp: 15000 }),
          Buffer.from(encVideo3)
        )
      );
      await waitForCondition(() => sub1VideoPackets.length > sub1CountBeforeHide);

      const statsBeforeRemove = sfu.getStats();
      expect(statsBeforeRemove.active).toBe(true);
      expect(statsBeforeRemove.relayedStreams).toBe(1);
      expect(statsBeforeRemove.connectedSubscribers).toBe(2);

      sfu.removePeer('broadcaster');
      expect(sfu.getStats().relayedStreams).toBe(0);

      sfu.stop();
      expect(sfu.getStats().active).toBe(false);

      await Promise.all([pubPc.close(), sub1Pc.close(), sub2Pc.close()]);
      pubSframe.destroy();
      sub1Sframe.destroy();
      sub2Sframe.destroy();
      epochMat.keyBytes.zeroize();
      epochMat.baseSalt.zeroize();
      invite.secret.zeroize();
    },
    15_000
  );
});
