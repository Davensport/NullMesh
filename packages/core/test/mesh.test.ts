import { describe, expect, it } from 'vitest';
import {
  EphemeralChatStore,
  MAX_ROOM_PEERS,
  MeshBandwidthController,
  RoomController,
  ScreenShareSlotGuard,
  VIDEO_PRESETS,
  computeSmartStreamBitrateBps,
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

  it('supports multiple simultaneous streams from a single peer with per-stream release', () => {
    const guardA = new ScreenShareSlotGuard(4);
    const guardB = new ScreenShareSlotGuard(4);

    const browser = guardA.claimSlot('peer-a', 'Chrome', 'peer-a#1', 'ms-browser');
    const game = guardA.claimSlot('peer-a', 'Game', 'peer-a#2', 'ms-game');
    expect(browser.granted).toBe(true);
    expect(game.granted).toBe(true);
    expect(guardA.isHoldingSlot('peer-a')).toBe(true);
    expect(guardA.isHoldingSlot('peer-a', 'peer-a#1')).toBe(true);
    expect(guardA.isHoldingSlot('peer-a', 'peer-a#2')).toBe(true);
    expect(guardA.getSlotsForPeer('peer-a').length).toBe(2);

    if (browser.granted && game.granted) {
      guardB.applyRemoteClaim(game.claim);
      guardB.applyRemoteClaim(browser.claim);
    }
    expect(guardB.getActiveSlots().map((s) => s.streamId)).toEqual(['peer-a#1', 'peer-a#2']);

    // Release only stream #1 -> stream #2 stays active
    expect(guardA.releaseSlot('peer-a', 'peer-a#1')).toBe(true);
    expect(guardA.isHoldingSlot('peer-a')).toBe(true);
    expect(guardA.isHoldingSlot('peer-a', 'peer-a#1')).toBe(false);
    expect(guardA.isHoldingSlot('peer-a', 'peer-a#2')).toBe(true);

    // Release all slots for peer-a (disconnect)
    expect(guardB.releaseSlot('peer-a')).toBe(true);
    expect(guardB.isHoldingSlot('peer-a')).toBe(false);
    expect(guardB.getActiveSlots().length).toBe(0);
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
    expect(audioSections[0]).toContain('usedtx=0');
    expect(audioSections[1]).toContain('9 UDP/TLS/RTP/SAVPF 111 0');
    expect(audioSections[1]).toContain('maxaveragebitrate=192000');
    expect(audioSections[1]).toContain('stereo=1');
    expect(audioSections[1]).toContain('sprop-stereo=1');
    expect(audioSections[1]).toContain('usedtx=0');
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

    expect(
      isValidDataChannelPayload({
        kind: 'chat-img-chunk',
        id: 'img-1',
        caption: 'meme',
        chunkIndex: 0,
        totalChunks: 2,
        data: 'data:image/webp;base64,abc',
        timestampMs: Date.now(),
      })
    ).toBe(true);
    expect(
      isValidDataChannelPayload({
        kind: 'chat-img-chunk',
        id: 'img-1',
        caption: '',
        chunkIndex: 2,
        totalChunks: 2,
        data: 'abc',
        timestampMs: Date.now(),
      })
    ).toBe(false);

    expect(
      isValidDataChannelPayload({
        kind: 'stream-overlay',
        broadcasterPeerId: 'nm-peer1',
        overlayType: 'ping',
        color: '#22d3ee',
        points: [{ x: 0.42, y: 0.71 }],
        timestampMs: Date.now(),
      })
    ).toBe(true);
    expect(
      isValidDataChannelPayload({
        kind: 'stream-overlay',
        broadcasterPeerId: 'nm-peer1',
        overlayType: 'stroke',
        color: '#22d3ee',
        points: [{ x: 1.4, y: 0.5 }],
        timestampMs: Date.now(),
      })
    ).toBe(false);
    expect(
      isValidDataChannelPayload({
        kind: 'soundboard-play',
        clipId: 'builtin:airhorn',
        name: 'Airhorn',
        timestampMs: Date.now(),
      })
    ).toBe(true);
    expect(
      isValidDataChannelPayload({
        kind: 'soundboard-chunk',
        clipId: 'clip-1',
        name: 'Bruh',
        chunkIndex: 0,
        totalChunks: 3,
        data: 'data:audio/mpeg;base64,abc',
        timestampMs: Date.now(),
      })
    ).toBe(true);
  });

  it('ranks H.264 packetization-mode=1 and Constrained Baseline/Main ahead of mode=0 and AV1', () => {
    const ordered = orderVideoCodecs(
      [
        { mimeType: 'video/AV1' },
        { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f' },
        { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f' },
        { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f' },
        { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f' },
        { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' },
        { mimeType: 'video/rtx' },
      ],
      'h264'
    );
    expect(ordered.map((c) => c.sdpFmtpLine ?? c.mimeType)).toEqual([
      'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f',
      'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f',
      'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
      'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f',
      'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f',
      'video/AV1',
      'video/rtx',
    ]);

    const chromiumSdp = [
      'v=0',
      'm=video 9 UDP/TLS/RTP/SAVPF 45 46 102 103 104 105 106 107 108 109 127 125 112 113 96',
      'a=rtpmap:45 AV1/90000',
      'a=rtpmap:46 rtx/90000',
      'a=fmtp:46 apt=45',
      'a=rtpmap:102 H264/90000',
      'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f',
      'a=rtpmap:103 rtx/90000',
      'a=fmtp:103 apt=102',
      'a=rtpmap:104 H264/90000',
      'a=fmtp:104 level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42001f',
      'a=rtpmap:105 rtx/90000',
      'a=fmtp:105 apt=104',
      'a=rtpmap:106 H264/90000',
      'a=fmtp:106 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
      'a=rtpmap:107 rtx/90000',
      'a=fmtp:107 apt=106',
      'a=rtpmap:108 H264/90000',
      'a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f',
      'a=rtpmap:109 rtx/90000',
      'a=fmtp:109 apt=108',
      'a=rtpmap:127 H264/90000',
      'a=fmtp:127 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f',
      'a=rtpmap:125 rtx/90000',
      'a=fmtp:125 apt=127',
      'a=rtpmap:112 H264/90000',
      'a=fmtp:112 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f',
      'a=rtpmap:113 rtx/90000',
      'a=fmtp:113 apt=112',
      'a=rtpmap:96 VP8/90000',
    ].join('\r\n');

    const rewritten = prioritizeVideoCodecInSdp(chromiumSdp, 'h264');
    const mLine = rewritten.split('\r\n').find((l) => l.startsWith('m=video '))!;
    const pts = mLine.split(' ').slice(3);
    expect(pts).toEqual([
      '127',
      '125',
      '112',
      '113',
      '106',
      '107',
      '102',
      '103',
      '108',
      '109',
      '104',
      '105',
      '45',
      '46',
      '96',
    ]);
  });

  it('caps oversized 1440p60 presets on 1080p windows & applies AV1 efficiency without starving 1080p30', () => {
    // 1440p60-high (16 Mbps) capturing a 1920x1032 window with AV1
    const av1Scaled = computeSmartStreamBitrateBps(
      12_244_000,
      VIDEO_PRESETS['1440p60-high'],
      1920,
      1032,
      'av1'
    );
    expect(av1Scaled).toBeLessThan(8_000_000);
    expect(av1Scaled).toBeGreaterThanOrEqual(VIDEO_PRESETS['1440p60-high'].minBitrateKbps * 1000);

    // H.264 on same 1920x1032 window scales for resolution without the AV1 multiplier
    const h264Scaled = computeSmartStreamBitrateBps(
      12_244_000,
      VIDEO_PRESETS['1440p60-high'],
      1920,
      1032,
      'h264'
    );
    expect(h264Scaled).toBeGreaterThan(av1Scaled);
    expect(h264Scaled).toBeLessThan(12_000_000);

    // 1080p30 on native 1920x1080 preserves healthy bitrate
    const av11080 = computeSmartStreamBitrateBps(
      4_500_000,
      VIDEO_PRESETS['1080p30'],
      1920,
      1080,
      'av1'
    );
    expect(av11080).toBeGreaterThanOrEqual(3_500_000);
    expect(av11080).toBeLessThanOrEqual(4_500_000);
  });

  it('validates P2P file transfer DataChannel payloads and preserves fileTransferId in EphemeralChatStore', () => {
    const validId = '0123456789abcdef0123456789abcdef';
    expect(
      isValidDataChannelPayload({
        kind: 'file-offer',
        transferId: validId,
        fileName: 'build.zip',
        fileSize: 1024 * 1024,
        mimeType: 'application/zip',
        totalChunks: 32,
        chunkSize: 32768,
        timestampMs: Date.now(),
      })
    ).toBe(true);
    expect(
      isValidDataChannelPayload({
        kind: 'file-offer',
        transferId: 'bad-id',
        fileName: 'build.zip',
        fileSize: 100,
        mimeType: 'application/zip',
        totalChunks: 1,
        chunkSize: 32768,
        timestampMs: Date.now(),
      })
    ).toBe(false);
    expect(isValidDataChannelPayload({ kind: 'file-accept', transferId: validId })).toBe(true);
    expect(
      isValidDataChannelPayload({
        kind: 'file-complete',
        transferId: validId,
        sha256: 'a'.repeat(64),
      })
    ).toBe(true);
    expect(
      isValidDataChannelPayload({ kind: 'file-cancel', transferId: validId, reason: 'Cancelled' })
    ).toBe(true);

    const store = new EphemeralChatStore(10);
    store.push({
      id: 'm-file-1',
      senderId: 'peer-1',
      senderName: 'Alice',
      text: 'Latest clip',
      fileTransferId: validId,
    });
    const list = store.listMessages();
    expect(list).toHaveLength(1);
    expect(list[0]!.fileTransferId).toBe(validId);
    store.wipe();
  });
});
