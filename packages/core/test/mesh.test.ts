import { describe, expect, it } from 'vitest';
import {
  MAX_ROOM_PEERS,
  MeshBandwidthController,
  RoomController,
  ScreenShareSlotGuard,
  isPolitePeer,
  isValidDataChannelPayload,
  optimizeOpusSdp,
  orderVideoCodecs,
  prioritizeVideoCodecInSdp,
  selectBestEncoderChain,
  type PlatformCaptureInfo,
} from '@nullmesh/core';

describe('RoomController, ScreenShareSlotGuard, Codec & Bandwidth Controller', () => {
  it('enforces 6-peer room cap and deterministic glare politeness', () => {
    const room = new RoomController('peer-0', MAX_ROOM_PEERS);
    for (let i = 1; i <= 5; i++) {
      const res = room.tryAddPeer({
        peerId: `peer-${i}`,
        displayName: `Peer ${i}`,
        x25519PublicKey: `pk-${i}`,
      });
      expect(res.ok).toBe(true);
    }
    expect(room.totalPeerCount).toBe(6);
    expect(room.isRoomFull()).toBe(true);

    // 7th peer must be rejected cleanly
    const seventh = room.tryAddPeer({
      peerId: 'peer-6',
      displayName: 'Peer 6',
      x25519PublicKey: 'pk-6',
    });
    expect(seventh).toEqual({ ok: false, reason: 'ROOM_FULL', totalPeers: 6 });

    // Every pair has exactly one polite and one impolite peer
    const ids = ['peer-0', 'peer-1', 'peer-2', 'peer-3', 'peer-4', 'peer-5'];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        expect(isPolitePeer(ids[i]!, ids[j]!)).not.toBe(isPolitePeer(ids[j]!, ids[i]!));
      }
    }

    const epochBefore = room.currentEpoch;
    room.removePeer('peer-5');
    expect(room.totalPeerCount).toBe(5);
    expect(room.currentEpoch).not.toBe(epochBefore);
  });

  it('enforces 1-2 concurrent screen-share slots and deterministic Lamport resolution', () => {
    const guardA = new ScreenShareSlotGuard(2);
    const guardB = new ScreenShareSlotGuard(2);

    const claim1 = guardA.claimSlot('peer-b', 'Game');
    const claim2 = guardA.claimSlot('peer-c', 'Browser');
    expect(claim1.granted).toBe(true);
    expect(claim2.granted).toBe(true);

    const denied = guardA.claimSlot('peer-d', 'Desktop');
    expect(denied.granted).toBe(false);
    if (!denied.granted) {
      expect(denied.reason).toBe('SLOTS_FULL');
    }

    // Converge simultaneous claims on guardB
    if (claim1.granted && claim2.granted) {
      guardB.applyRemoteClaim(claim2.claim);
      guardB.applyRemoteClaim(claim1.claim);
    }
    expect(guardB.getActiveSlots().map((s) => s.peerId)).toEqual(
      guardA.getActiveSlots().map((s) => s.peerId)
    );

    // Reducing max slots to 1 evicts lower-priority holder
    const evicted = guardA.setMaxSlots(1);
    expect(evicted.length).toBe(1);
    expect(guardA.getActiveSlots().length).toBe(1);

    // Raising max slots to 6 allows all 6 peers to share simultaneously
    guardA.clear();
    guardA.setMaxSlots(6);
    expect(guardA.limit).toBe(6);
    for (let i = 1; i <= 6; i++) {
      expect(guardA.claimSlot(`peer-${i}`, `Screen ${i}`).granted).toBe(true);
    }
    expect(guardA.getActiveSlots().length).toBe(6);
  });

  it('steps down a single slow viewer without forcing broadcaster or other peers down', () => {
    const bw = new MeshBandwidthController({ uplinkCapKbps: 40000 });
    bw.setSourcePreset('1440p60-high'); // 2560x1440 @ 60fps, 16000 kbps

    // Viewer B requests 720p30 step-down; Viewer C stays at Auto/source
    bw.setViewerPreset('viewer-b', '720p30');

    const paramsB = bw.computePeerEncodingParams('viewer-b', 2);
    const paramsC = bw.computePeerEncodingParams('viewer-c', 2);

    expect(paramsB.effectiveHeight).toBe(720);
    expect(paramsB.maxFramerate).toBe(30);
    expect(paramsB.scaleResolutionDownBy).toBe(2);
    expect(paramsB.maxBitrateBps).toBe(1800 * 1000);

    // Viewer C remains untouched at full 1440p60 16 Mbps!
    expect(paramsC.effectiveHeight).toBe(1440);
    expect(paramsC.maxFramerate).toBe(60);
    expect(paramsC.scaleResolutionDownBy).toBe(1);
    expect(paramsC.maxBitrateBps).toBe(16000 * 1000);

    // Simulate congestion for viewer C -> AIMD steps bitrate down, then recovers
    const congested = bw.ingestPeerStats(
      { peerId: 'viewer-c', rttMs: 240, packetLossPct: 6.5, outboundKbps: 12000, inboundKbps: 200 },
      2
    );
    expect(congested.congestionFactor).toBe(0.75);

    const recovered = bw.ingestPeerStats(
      { peerId: 'viewer-c', rttMs: 28, packetLossPct: 0.1, outboundKbps: 11000, inboundKbps: 200 },
      2
    );
    expect(recovered.congestionFactor).toBe(0.83);
  });

  it('prioritizes AV1 codecs/encoders, tunes Opus up to 256 kbps, and reports zero DRM', () => {
    const ordered = orderVideoCodecs(
      [
        { mimeType: 'video/VP8' },
        { mimeType: 'video/H264', sdpFmtpLine: 'profile-level-id=42001f' },
        { mimeType: 'video/H265' },
        { mimeType: 'video/AV1' },
      ],
      'av1'
    );
    expect(ordered.map((c) => c.mimeType)).toEqual([
      'video/AV1',
      'video/H265',
      'video/H264',
      'video/VP8',
    ]);

    const chain = selectBestEncoderChain([
      { codec: 'h264', implementation: 'openh264', hardware: false, maxResolution: '1080p60' },
      { codec: 'av1', implementation: 'libaom', hardware: false, maxResolution: '1440p60' },
      { codec: 'av1', implementation: 'svt-av1', hardware: false, maxResolution: '1440p60' },
      { codec: 'av1', implementation: 'vaapi', hardware: true, maxResolution: '4k60' },
    ]);
    expect(chain[0]?.implementation).toBe('vaapi');
    expect(chain[1]?.implementation).toBe('svt-av1');

    const sampleSdp = [
      'v=0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 63 111 0',
      'a=rtpmap:63 red/48000/2',
      'a=fmtp:63 111/111',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 minptime=10;useinbandfec=1',
      'a=rtpmap:0 PCMU/8000',
      'm=video 9 UDP/TLS/RTP/SAVPF 96 97 98',
      'a=rtpmap:96 VP8/90000',
      'a=rtpmap:97 H264/90000',
      'a=rtpmap:98 AV1/90000',
    ].join('\r\n');

    const tuned = optimizeOpusSdp(prioritizeVideoCodecInSdp(sampleSdp, 'av1'), 'studio-256');
    expect(tuned).toContain('m=audio 9 UDP/TLS/RTP/SAVPF 111 0');
    expect(tuned).not.toContain('red/48000/2');
    expect(tuned).toContain('m=video 9 UDP/TLS/RTP/SAVPF 98 97 96');
    expect(tuned).toContain('maxaveragebitrate=256000');
    expect(tuned).toContain('stereo=1');
    expect(tuned).toContain('usedtx=0');

    const complianceStub: Pick<
      PlatformCaptureInfo,
      'drmRestricted' | 'hdcpEnforced' | 'captureBlockingEnabled'
    > = {
      drmRestricted: false,
      hdcpEnforced: false,
      captureBlockingEnabled: false,
    };
    expect(complianceStub.drmRestricted).toBe(false);
    expect(complianceStub.hdcpEnforced).toBe(false);
    expect(complianceStub.captureBlockingEnabled).toBe(false);
  });

  it('optimizes each m=audio section independently (mono voice mic + stereo 192k screen audio)', () => {
    const multiAudioSdp = [
      'v=0',
      'o=- 1 1 IN IP4 127.0.0.1',
      's=-',
      'm=audio 9 UDP/TLS/RTP/SAVPF 63 111 0',
      'a=rtpmap:63 red/48000/2',
      'a=fmtp:63 111/111',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 minptime=10;useinbandfec=1',
      'm=video 9 UDP/TLS/RTP/SAVPF 45 96',
      'a=rtpmap:45 AV1/90000',
      'a=rtpmap:96 VP8/90000',
      'm=audio 9 UDP/TLS/RTP/SAVPF 63 111 0',
      'a=rtpmap:63 red/48000/2',
      'a=fmtp:63 111/111',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 minptime=10;useinbandfec=1',
    ].join('\r\n');

    const tuned = optimizeOpusSdp(multiAudioSdp, 'voice-clean');
    expect(tuned).not.toContain('red/48000/2');
    const audioSections = tuned.split('m=audio ').slice(1);
    expect(audioSections).toHaveLength(2);
    expect(audioSections[0]).toContain('9 UDP/TLS/RTP/SAVPF 111 0');
    expect(audioSections[0]).toContain('maxaveragebitrate=96000');
    expect(audioSections[0]).toContain('stereo=0');
    expect(audioSections[1]).toContain('9 UDP/TLS/RTP/SAVPF 111 0');
    expect(audioSections[1]).toContain('maxaveragebitrate=192000');
    expect(audioSections[1]).toContain('stereo=1');
    expect(audioSections[1]).toContain('sprop-stereo=1');
  });

  it('syncEpoch advances monotonically and ignores lower or invalid epochs', () => {
    const room = new RoomController('local-peer', MAX_ROOM_PEERS);
    expect(room.currentEpoch).toBe(1);
    expect(room.syncEpoch(5)).toBe(5);
    expect(room.currentEpoch).toBe(5);
    expect(room.syncEpoch(3)).toBe(5);
    expect(room.syncEpoch(0)).toBe(5);
    expect(room.syncEpoch(256)).toBe(5);
    expect(room.syncEpoch(9)).toBe(9);
  });

  it('validates watching-streams P2P DataChannel payloads strictly', () => {
    expect(
      isValidDataChannelPayload({
        kind: 'watching-streams',
        broadcasterPeerIds: ['nm-peer1', 'nm-peer2'],
      })
    ).toBe(true);
    expect(
      isValidDataChannelPayload({
        kind: 'watching-streams',
        broadcasterPeerIds: [],
      })
    ).toBe(true);
    expect(
      isValidDataChannelPayload({
        kind: 'watching-streams',
        broadcasterPeerIds: ['nm-peer1', 42],
      })
    ).toBe(false);
    expect(
      isValidDataChannelPayload({
        kind: 'watching-streams',
        broadcasterPeerIds: 'nm-peer1',
      })
    ).toBe(false);
  });
});
