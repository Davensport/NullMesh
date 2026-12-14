import { describe, expect, it } from 'vitest';
import {
  EphemeralIdentity,
  FILE_CHUNK_SIZE,
  ReplayGuard,
  SFrameCryptoEngine,
  bytesToTransferId,
  decodeLeb128,
  decryptEnvelope,
  decryptFileChunk,
  decryptVideoFrame,
  deriveRendezvousToken,
  deriveRoomMediaKeyMaterial,
  deriveRoomSignalingKey,
  encryptEnvelope,
  encryptFileChunk,
  encryptVideoFrame,
  formatFileSize,
  formatRoomInviteUri,
  generateRoomInvite,
  generateTransferId,
  parseRoomInvite,
  parseRoomInviteDetails,
  transferIdToBytes,
} from '@nullmesh/core';

describe('E2EE Room Secrets, ECDH P-256 Pairwise Keys, ReplayGuard, and SFrame', () => {
  it('generates/parses invite URIs and isolates opaque rendezvous tokens', async () => {
    const invite = await generateRoomInvite();
    expect(invite.uri.startsWith('nullmesh://join#')).toBe(true);
    expect(invite.rendezvousToken).toMatch(/^[a-f0-9]{64}$/);
    expect(invite.uri).not.toContain(invite.rendezvousToken);

    const parsed = parseRoomInvite(invite.uri);
    expect(parsed.view()).toEqual(invite.secret.view());
    expect(await deriveRendezvousToken(parsed)).toBe(invite.rendezvousToken);

    expect(() => parseRoomInvite('nullmesh://join#bad!')).toThrow();
    expect(() => parseRoomInvite('nullmesh://join#AQID')).toThrow();

    // Single-link invite embedding public WSS signaling URL
    const publicUri = formatRoomInviteUri(invite.secret, 'wss://abc123.app.lhr.life');
    expect(publicUri).toContain('nullmesh://join?s=wss%3A%2F%2Fabc123.app.lhr.life#');
    const details = parseRoomInviteDetails(publicUri);
    expect(details.signalingUrl).toBe('wss://abc123.app.lhr.life');
    expect(details.secret.view()).toEqual(invite.secret.view());
    details.secret.zeroize();

    // Loopback URLs are omitted from invite URI
    const loopbackUri = formatRoomInviteUri(invite.secret, 'ws://127.0.0.1:8443');
    expect(loopbackUri.startsWith('nullmesh://join#')).toBe(true);

    // Non-WebSocket schemes must be rejected
    expect(() =>
      parseRoomInviteDetails(`nullmesh://join?s=https://evil.example#${invite.secret.toBase64Url()}`)
    ).toThrow(/Unsupported signaling protocol/i);

    invite.secret.zeroize();
    parsed.zeroize();
  });

  it('encrypts/decrypts blind signaling & ECDH P-256 pairwise envelopes with tamper & replay rejection', async () => {
    const invite = await generateRoomInvite();
    const sigKey = await deriveRoomSignalingKey(invite.secret);

    const aad = `sig:${invite.rendezvousToken}:peerA:peerB`;
    const env = await encryptEnvelope(sigKey, { kind: 'ice', candidate: null }, aad, 1);
    const guard = new ReplayGuard();

    const dec = await decryptEnvelope<{ kind: string }>(sigKey, env, aad, {
      guard,
      streamKey: 'peerA',
    });
    expect(dec.kind).toBe('ice');

    // Replay with same seq=1 must reject
    await expect(
      decryptEnvelope(sigKey, env, aad, { guard, streamKey: 'peerA' })
    ).rejects.toThrow(/Replay/i);

    // Tampered AAD must reject
    await expect(
      decryptEnvelope(sigKey, { ...env, seq: 2 }, `${aad}-wrong`)
    ).rejects.toThrow();

    // Pairwise ECDH P-256 agreement between Alice and Bob
    const alice = await EphemeralIdentity.create();
    const bob = await EphemeralIdentity.create();

    const aliceKey = await alice.derivePeerKey(
      bob.publicKeyBase64Url,
      invite.rendezvousToken,
      'alice',
      'bob'
    );
    const bobKey = await bob.derivePeerKey(
      alice.publicKeyBase64Url,
      invite.rendezvousToken,
      'bob',
      'alice'
    );

    const chatEnv = await encryptEnvelope(
      aliceKey,
      { kind: 'chat', text: 'Zero trace hello' },
      'dc:chat',
      1
    );
    const plain = await decryptEnvelope<{ kind: string; text: string }>(bobKey, chatEnv, 'dc:chat');
    expect(plain.text).toBe('Zero trace hello');

    alice.wipe();
    bob.wipe();
    invite.secret.zeroize();
  });

  it('encrypts SFrame media frames preserving unencrypted header and revoking rotated epochs', async () => {
    const invite = await generateRoomInvite();
    const epoch1 = await deriveRoomMediaKeyMaterial(invite.secret, 1);
    const epoch2 = await deriveRoomMediaKeyMaterial(invite.secret, 2);

    const senderEngine = new SFrameCryptoEngine();
    const receiverEngine = new SFrameCryptoEngine();

    await senderEngine.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    await receiverEngine.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);

    // Simulate Opus frame with 1-byte TOC header preserved
    const opusFrame = new Uint8Array([0xfc, 11, 22, 33, 44, 55, 66, 77]);
    const encrypted = await senderEngine.encryptFrame(opusFrame, 'peer-1', 1);
    expect(encrypted[0]).toBe(0xfc); // unencrypted TOC preserved
    expect(encrypted.byteLength).toBeGreaterThan(opusFrame.byteLength);

    const decrypted = await receiverEngine.decryptFrame(encrypted, 'peer-1', 1);
    expect(decrypted.epoch).toBe(1);
    expect(decrypted.frame).toEqual(opusFrame);

    // Replay of same frame must fail
    await expect(receiverEngine.decryptFrame(encrypted, 'peer-1', 1)).rejects.toThrow(/replay/i);

    // Rotate to epoch 2 without retaining epoch 1 -> old epoch 1 key is wiped & rejected
    await senderEngine.rotateEpoch(2, epoch2.keyBytes.view(), epoch2.baseSalt.view(), false);
    await receiverEngine.rotateEpoch(2, epoch2.keyBytes.view(), epoch2.baseSalt.view(), false);
    expect(senderEngine.hasEpoch(1)).toBe(false);
    expect(receiverEngine.hasEpoch(1)).toBe(false);

    const videoFrame = new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]);
    const enc2 = await senderEngine.encryptFrame(videoFrame, 'peer-1', 0);
    const dec2 = await receiverEngine.decryptFrame(enc2, 'peer-1', 0);
    expect(dec2.epoch).toBe(2);
    expect(dec2.frame).toEqual(videoFrame);

    // Late epoch 1 frame must be rejected after rotation
    await expect(receiverEngine.decryptFrame(encrypted, 'peer-1', 1)).rejects.toThrow(/epoch/i);

    senderEngine.destroy();
    receiverEngine.destroy();
    epoch1.keyBytes.zeroize();
    epoch1.baseSalt.zeroize();
    epoch2.keyBytes.zeroize();
    epoch2.baseSalt.zeroize();
    invite.secret.zeroize();
  });

  it('supports 512-packet SFrame replay window across separated audio and video scopes', async () => {
    const invite = await generateRoomInvite();
    const epoch1 = await deriveRoomMediaKeyMaterial(invite.secret, 1);
    const sender = new SFrameCryptoEngine();
    const receiver = new SFrameCryptoEngine();

    await sender.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    await receiver.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);

    const earlyAudio = await sender.encryptFrame(new Uint8Array([1, 2, 3]), 'peer-1:audio', 0);
    // Simulate 300 video frames arriving ahead of an out-of-order audio packet
    for (let i = 0; i < 300; i++) {
      const vid = await sender.encryptFrame(new Uint8Array([i & 0xff, 9]), 'peer-1:video', 0);
      await receiver.decryptFrame(vid, 'peer-1:video', 0);
    }

    // Audio has its own scope AND 512 window -> decrypts cleanly
    const decAudio = await receiver.decryptFrame(earlyAudio, 'peer-1:audio', 0);
    expect(decAudio.frame).toEqual(new Uint8Array([1, 2, 3]));

    sender.destroy();
    receiver.destroy();
    epoch1.keyBytes.zeroize();
    epoch1.baseSalt.zeroize();
    invite.secret.zeroize();
  });

  it('round-trips AV1 keyframes (with stripped Temporal Delimiter), AV1 delta frames, H.264 Annex-B, and VP9 via video SFrame framing', async () => {
    const invite = await generateRoomInvite();
    const epoch1 = await deriveRoomMediaKeyMaterial(invite.secret, 1);
    const sender = new SFrameCryptoEngine();
    const receiver = new SFrameCryptoEngine();

    await sender.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    await receiver.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);

    // 1. AV1 Keyframe: OBU_TEMPORAL_DELIMITER (0x12 0x00) + OBU_SEQUENCE_HEADER (0x0a 0x04 ...) + OBU_FRAME (0x32 0x05 ...)
    const seqHdr = [0x0a, 0x04, 0x11, 0x22, 0x33, 0x44];
    const frameObu = [0x32, 0x05, 0xaa, 0xbb, 0xcc, 0xdd, 0xee];
    const av1Key = new Uint8Array([0x12, 0x00, ...seqHdr, ...frameObu]);
    const encAv1Key = await encryptVideoFrame(sender, av1Key, 'peer-1:video');
    expect(encAv1Key[0]).toBe(0x0a); // Starts with unencrypted Sequence Header (TD stripped)
    const decAv1Key = await decryptVideoFrame(receiver, encAv1Key, 'peer-1:video');
    expect(decAv1Key).toEqual(new Uint8Array([...seqHdr, ...frameObu]));

    // 2. AV1 Delta frame: single OBU_FRAME
    const av1Delta = new Uint8Array([0x32, 0x04, 10, 20, 30, 40]);
    const encAv1Delta = await encryptVideoFrame(sender, av1Delta, 'peer-1:video');
    expect((encAv1Delta[0]! >> 3) & 0x0f).toBe(6); // Valid OBU_FRAME wrapper
    const decAv1Delta = await decryptVideoFrame(receiver, encAv1Delta, 'peer-1:video');
    expect(decAv1Delta).toEqual(av1Delta);

    // 3. H.264 Annex-B containing 00 00 01 emulation sequences
    const h264Frame = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65, 0x00, 0x00, 0x01, 0x99, 0x00, 0x00, 0x00]);
    const encH264 = await encryptVideoFrame(sender, h264Frame, 'peer-1:video');
    expect(encH264.subarray(0, 5)).toEqual(new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65]));
    const decH264 = await decryptVideoFrame(receiver, encH264, 'peer-1:video');
    expect(decH264).toEqual(h264Frame);

    // 4. VP9 frame (bit 7 = 1)
    const vp9Frame = new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00, 0x13, 0xf0]);
    const encVp9 = await encryptVideoFrame(sender, vp9Frame, 'peer-1:video');
    expect(encVp9[0]).toBe(0x80);
    const decVp9 = await decryptVideoFrame(receiver, encVp9, 'peer-1:video');
    expect(decVp9).toEqual(vp9Frame);

    sender.destroy();
    receiver.destroy();
    epoch1.keyBytes.zeroize();
    epoch1.baseSalt.zeroize();
    invite.secret.zeroize();
  });

  it('round-trips a large 128 KB Annex-B H.264 frame with heavy emulation-prevention patterns', async () => {
    const invite = await generateRoomInvite();
    const epoch1 = await deriveRoomMediaKeyMaterial(invite.secret, 1);
    const sender = new SFrameCryptoEngine();
    const receiver = new SFrameCryptoEngine();

    await sender.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    await receiver.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);

    const frame = new Uint8Array(128 * 1024);
    frame[0] = 0x00;
    frame[1] = 0x00;
    frame[2] = 0x00;
    frame[3] = 0x01;
    frame[4] = 0x65;
    for (let i = 5; i < frame.byteLength; i += 4) {
      frame[i] = 0x00;
      if (i + 1 < frame.byteLength) frame[i + 1] = 0x00;
      if (i + 2 < frame.byteLength) frame[i + 2] = (i >> 2) & 0x03;
      if (i + 3 < frame.byteLength) frame[i + 3] = 0x42;
    }

    const encrypted = await encryptVideoFrame(sender, frame, 'peer-1:video');
    expect(encrypted.subarray(0, 5)).toEqual(new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65]));
    const decrypted = await decryptVideoFrame(receiver, encrypted, 'peer-1:video');
    expect(decrypted).toEqual(frame);

    sender.destroy();
    receiver.destroy();
    epoch1.keyBytes.zeroize();
    epoch1.baseSalt.zeroize();
    invite.secret.zeroize();
  });

  it('canonicalizes non-minimal padded LEB128 AV1 hardware sequence headers across WebRTC packetization', async () => {
    const invite = await generateRoomInvite();
    const epoch1 = await deriveRoomMediaKeyMaterial(invite.secret, 1);
    const sender = new SFrameCryptoEngine();
    const receiver = new SFrameCryptoEngine();

    await sender.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    await receiver.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);

    // Hardware AV1 encoder (e.g. MediaFoundation / AMD AMF) emitting 4-byte padded LEB128 lengths
    const tdPadded = [0x12, 0x80, 0x80, 0x80, 0x00]; // OBU_TEMPORAL_DELIMITER, 4-byte LEB128 len=0
    const paddingObu = [0x7a, 0x02, 0x00, 0x00]; // OBU_PADDING (type=15, len=2)
    const seqPayload = [0x11, 0x22, 0x33, 0x44];
    const seqPadded = [0x0a, 0x84, 0x80, 0x80, 0x00, ...seqPayload]; // OBU_SEQUENCE_HEADER, 4-byte LEB128 len=4
    const frameObu = [0x32, 0x05, 0xaa, 0xbb, 0xcc, 0xdd, 0xee];

    const hwKeyFrame = new Uint8Array([...tdPadded, ...paddingObu, ...seqPadded, ...frameObu]);
    const encWire = await encryptVideoFrame(sender, hwKeyFrame, 'peer-1:video');

    // Canonical wire output begins with minimal 1-byte LEB128 OBU_SEQUENCE_HEADER followed by OBU_FRAME (0x32)
    expect(encWire.subarray(0, 6)).toEqual(new Uint8Array([0x0a, 0x04, ...seqPayload]));
    expect(encWire[6]).toBe(0x32);

    // Simulate Chromium VideoRtpDepacketizerAv1 re-assembling the frame:
    // Case A: trailing OBU_FRAME keeps obu_has_size_field=1 (minimal LEB128)
    const decMinimal = await decryptVideoFrame(receiver, encWire, 'peer-1:video');
    expect(decMinimal).toEqual(new Uint8Array([0x0a, 0x04, ...seqPayload, ...frameObu]));

    // Case B: trailing OBU_FRAME has obu_has_size_field=0 (0x30) and implicit size to end of packet
    const sframeCipherLen = encWire.byteLength - (6 + 1 + 1); // minus seqHdr(6) + 0x32(1) + 1-byte len
    const wireWithoutSize = new Uint8Array(6 + 1 + sframeCipherLen);
    wireWithoutSize.set(encWire.subarray(0, 6), 0);
    wireWithoutSize[6] = 0x30; // OBU_FRAME without obu_has_size_field
    wireWithoutSize.set(encWire.subarray(encWire.byteLength - sframeCipherLen), 7);

    // Replay window rejects duplicate counter=0 on same sender, so verify with fresh receiver engine
    const receiver2 = new SFrameCryptoEngine();
    await receiver2.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    const decImplicit = await decryptVideoFrame(receiver2, wireWithoutSize, 'peer-1:video');
    expect(decImplicit).toEqual(new Uint8Array([0x0a, 0x04, ...seqPayload, ...frameObu]));

    // Verify decodeLeb128 handles 1-byte, 4-byte padded, 8-byte padded, and rejects >8 bytes
    expect(decodeLeb128(new Uint8Array([0x04]), 0)).toEqual({ val: 4, next: 1 });
    expect(decodeLeb128(new Uint8Array([0x84, 0x80, 0x80, 0x00]), 0)).toEqual({ val: 4, next: 4 });
    expect(
      decodeLeb128(new Uint8Array([0x84, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00]), 0)
    ).toEqual({ val: 4, next: 8 });
    expect(
      decodeLeb128(new Uint8Array([0x84, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00]), 0)
    ).toBeNull();

    sender.destroy();
    receiver.destroy();
    receiver2.destroy();
    epoch1.keyBytes.zeroize();
    epoch1.baseSalt.zeroize();
    invite.secret.zeroize();
  });

  it('isolates per-track SFrame replayScope while still rejecting replays within the same track', async () => {
    const invite = await generateRoomInvite();
    const epoch1 = await deriveRoomMediaKeyMaterial(invite.secret, 1);

    const senderTrackA = new SFrameCryptoEngine();
    const senderTrackB = new SFrameCryptoEngine();
    const receiver = new SFrameCryptoEngine();
    await senderTrackA.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    await senderTrackB.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    await receiver.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);

    const pktA = await senderTrackA.encryptFrame(new Uint8Array([1, 2, 3, 4]), 'peer-1:audio', 0);
    const pktB = await senderTrackB.encryptFrame(new Uint8Array([5, 6, 7, 8]), 'peer-1:audio', 0);

    // Both start at txCounter=0 with same wire senderId 'peer-1:audio' (compat with v0.1.42)
    const decA = await receiver.decryptFrame(pktA, 'peer-1:audio', 0, 'peer-1:audio:rx-1');
    const decB = await receiver.decryptFrame(pktB, 'peer-1:audio', 0, 'peer-1:audio:rx-2');
    expect(decA.frame).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(decB.frame).toEqual(new Uint8Array([5, 6, 7, 8]));

    // Replaying pktA on the same replayScope must still be rejected
    await expect(
      receiver.decryptFrame(pktA, 'peer-1:audio', 0, 'peer-1:audio:rx-1')
    ).rejects.toThrow(/replay/i);

    senderTrackA.destroy();
    senderTrackB.destroy();
    receiver.destroy();
    epoch1.keyBytes.zeroize();
    epoch1.baseSalt.zeroize();
    invite.secret.zeroize();
  });

  it('encrypts/decrypts binary P2P file chunks with AAD binding and transferId validation', async () => {
    const alice = await EphemeralIdentity.create();
    const bob = await EphemeralIdentity.create();
    const token = 'file-test-room';
    const aliceKey = await alice.derivePeerKey(bob.publicKeyBase64Url, token, 'alice', 'bob');
    const bobKey = await bob.derivePeerKey(alice.publicKeyBase64Url, token, 'bob', 'alice');

    const transferId = generateTransferId();
    expect(transferId).toMatch(/^[a-f0-9]{32}$/);
    expect(bytesToTransferId(transferIdToBytes(transferId))).toBe(transferId);
    expect(FILE_CHUNK_SIZE).toBe(32 * 1024);
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(1536)).toBe('1.50 KB');
    expect(formatFileSize(500 * 1024 * 1024)).toBe('500 MB');

    const payload = new Uint8Array([10, 20, 30, 40, 50]);
    const aad = `file:${token}:alice:bob`;
    const frame = await encryptFileChunk(aliceKey, {
      transferId,
      chunkIndex: 0,
      totalChunks: 2,
      plaintext: payload,
      aadContext: aad,
    });

    const dec = await decryptFileChunk(bobKey, frame, aad);
    expect(dec.transferId).toBe(transferId);
    expect(dec.chunkIndex).toBe(0);
    expect(dec.totalChunks).toBe(2);
    expect(dec.plaintext).toEqual(payload);

    // Wrong AAD context must fail authentication
    await expect(decryptFileChunk(bobKey, frame, 'file:wrong:alice:bob')).rejects.toThrow();

    // Tampered ciphertext must fail authentication
    const tampered = new Uint8Array(frame);
    tampered[tampered.byteLength - 1]! ^= 0xff;
    await expect(decryptFileChunk(bobKey, tampered, aad)).rejects.toThrow();

    alice.wipe();
    bob.wipe();
  });

  it('preserves H.264 SPS/PPS parameter sets in clear and normalizes 3-byte start codes across RTP depacketization', async () => {
    const invite = await generateRoomInvite();
    const epoch1 = await deriveRoomMediaKeyMaterial(invite.secret, 1);
    const sender = new SFrameCryptoEngine();
    const receiver = new SFrameCryptoEngine();

    await sender.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);
    await receiver.setEpochKey(1, epoch1.keyBytes.view(), epoch1.baseSalt.view(), true);

    // Hardware H.264 keyframe with leading AUD + 3-byte SPS + 3-byte PPS + SEI + 3-byte multi-slice IDR
    const spsBody = [0x67, 0x42, 0xe0, 0x28, 0xda, 0x01, 0xe0, 0x08, 0x9f];
    const ppsBody = [0x68, 0xce, 0x38, 0x80];
    const idrSlice1 = [0x65, 0x88, 0x84, 0x21, 0xaa, 0xbb, 0xcc];
    const idrSlice2 = [0x65, 0x01, 0x02, 0x03, 0x04];
    const hwKeyFrame = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, 0x09, 0xf0, // AUD
      0x00, 0x00, 0x01, ...spsBody,       // 3-byte SPS
      0x00, 0x00, 0x01, ...ppsBody,       // 3-byte PPS
      0x00, 0x00, 0x00, 0x01, 0x06, 0x05, 0xaa, // SEI
      0x00, 0x00, 0x01, ...idrSlice1,     // 3-byte IDR slice 1
      0x00, 0x00, 0x01, ...idrSlice2,     // 3-byte IDR slice 2
    ]);

    const encKeyFrame = await encryptVideoFrame(sender, hwKeyFrame, 'peer-1:video');

    // Wire begins with unencrypted 4-byte SPS + 4-byte PPS + 4-byte IDR header
    const expectedSpsLen = 4 + spsBody.length;
    const expectedPpsLen = 4 + ppsBody.length;
    expect(encKeyFrame.subarray(0, expectedSpsLen)).toEqual(
      new Uint8Array([0x00, 0x00, 0x00, 0x01, ...spsBody])
    );
    expect(encKeyFrame.subarray(expectedSpsLen, expectedSpsLen + expectedPpsLen)).toEqual(
      new Uint8Array([0x00, 0x00, 0x00, 0x01, ...ppsBody])
    );
    const idrStart = expectedSpsLen + expectedPpsLen;
    // IDR keeps [00 00 00 01 65 88 84] (NAL + slice header prefix) unencrypted ahead of SFrame header (0x87)
    expect(encKeyFrame.subarray(idrStart, idrStart + 7)).toEqual(
      new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84])
    );
    expect(encKeyFrame[idrStart + 7]).toBe(0x80 | 7);
    // Verify no unescaped 00 00 00 or 00 00 01 exists inside encrypted IDR payload
    const escapedPayload = encKeyFrame.subarray(idrStart + 5);
    for (let i = 0; i <= escapedPayload.byteLength - 3; i++) {
      if (escapedPayload[i] === 0 && escapedPayload[i + 1] === 0) {
        expect(escapedPayload[i + 2]).not.toBe(0);
        expect(escapedPayload[i + 2]).not.toBe(1);
      }
    }

    const decKeyFrame = await decryptVideoFrame(receiver, encKeyFrame, 'peer-1:video');
    expect(decKeyFrame).toEqual(
      new Uint8Array([
        0x00, 0x00, 0x00, 0x01, ...spsBody,
        0x00, 0x00, 0x00, 0x01, ...ppsBody,
        0x00, 0x00, 0x00, 0x01, ...idrSlice1,
        0x00, 0x00, 0x01, ...idrSlice2,
      ])
    );

    // 3-byte start-code P-slice delta frame emits 4-byte start code + slice header prefix (0x9a) + 0x86
    const delta3Byte = new Uint8Array([0x00, 0x00, 0x01, 0x41, 0x9a, 0x11, 0x22, 0x33]);
    const encDelta = await encryptVideoFrame(sender, delta3Byte, 'peer-1:video');
    expect(encDelta.subarray(0, 6)).toEqual(new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a]));
    expect(encDelta[6]).toBe(0x80 | 6);
    const decDelta = await decryptVideoFrame(receiver, encDelta, 'peer-1:video');
    expect(decDelta).toEqual(new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a, 0x11, 0x22, 0x33]));

    sender.destroy();
    receiver.destroy();
    epoch1.keyBytes.zeroize();
    epoch1.baseSalt.zeroize();
    invite.secret.zeroize();
  });
});
