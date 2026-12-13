import { ZeroizeBuffer } from '../memory/zeroize.js';

const textEncoder = new TextEncoder();

/**
 * SFrame-style frame-level AES-256-GCM media cipher for WebRTC Encoded Streams
 * (`RTCRtpScriptTransform` / `createEncodedStreams`).
 *
 * Wire format:
 *   [unencryptedHeader (0..63 bytes)] [flagsAndHdrLen (1B)] [epoch (1B)] [counter (4B BE)] [ciphertext + 16B GCM tag]
 *
 * - Keeps minimal codec framing header unencrypted if required by RTP packetizer
 *   (e.g. 1 byte for Opus TOC or VP8/AV1 header hint), while authenticating the
 *   unencrypted header, SFrame metadata, and senderId inside AES-GCM AAD.
 * - Zeroes previous epoch key material immediately upon epoch rotation.
 */

export const SFRAME_HEADER_BYTES = 6;
export const SFRAME_TAG_BYTES = 16;

interface EpochKeySlot {
  epoch: number;
  keyBytes: ZeroizeBuffer;
  baseSalt: ZeroizeBuffer;
  cryptoKey: CryptoKey;
}

interface SenderReplayState {
  epoch: number;
  highestCounter: number;
  bitmap: bigint;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export class SFrameCryptoEngine {
  private readonly epochs = new Map<number, EpochKeySlot>();
  private readonly senderReplay = new Map<string, SenderReplayState>();
  private activeEpoch = 0;
  private txCounter = 0;
  private destroyed = false;

  get currentEpoch(): number {
    return this.activeEpoch;
  }

  hasEpoch(epoch: number): boolean {
    return this.epochs.has(epoch);
  }

  async setEpochKey(
    epoch: number,
    rawKeyBytes: Uint8Array,
    baseSaltBytes: Uint8Array,
    makeActive = true
  ): Promise<void> {
    if (this.destroyed) {
      throw new Error('SFrameCryptoEngine has been destroyed');
    }
    if (!Number.isInteger(epoch) || epoch < 0 || epoch > 255) {
      throw new RangeError(`Invalid SFrame epoch: ${epoch}`);
    }
    if (rawKeyBytes.byteLength !== 32) {
      throw new RangeError(`SFrame AES-256 key must be 32 bytes, got ${rawKeyBytes.byteLength}`);
    }
    if (baseSaltBytes.byteLength !== 12) {
      throw new RangeError(`SFrame base salt must be 12 bytes, got ${baseSaltBytes.byteLength}`);
    }

    const keyCopy = ZeroizeBuffer.fromBytes(rawKeyBytes);
    const saltCopy = ZeroizeBuffer.fromBytes(baseSaltBytes);
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(keyCopy.view()),
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    const existing = this.epochs.get(epoch);
    if (existing) {
      existing.keyBytes.zeroize();
      existing.baseSalt.zeroize();
    }

    this.epochs.set(epoch, {
      epoch,
      keyBytes: keyCopy,
      baseSalt: saltCopy,
      cryptoKey,
    });

    if (makeActive) {
      this.activeEpoch = epoch;
      this.txCounter = 0;
    }
  }

  /**
   * Installs a new epoch key and immediately zeroizes & revokes superseded epochs.
   */
  async rotateEpoch(
    newEpoch: number,
    rawKeyBytes: Uint8Array,
    baseSaltBytes: Uint8Array,
    retainPreviousEpoch = false
  ): Promise<number> {
    const prevEpoch = this.activeEpoch;
    await this.setEpochKey(newEpoch, rawKeyBytes, baseSaltBytes, true);

    let zeroedCount = 0;
    for (const [epoch, slot] of this.epochs.entries()) {
      if (epoch === newEpoch) continue;
      if (retainPreviousEpoch && epoch === prevEpoch) continue;
      slot.keyBytes.zeroize();
      slot.baseSalt.zeroize();
      this.epochs.delete(epoch);
      zeroedCount++;
    }
    return zeroedCount;
  }

  private buildNonce(baseSalt: Uint8Array, epoch: number, counter: number): Uint8Array {
    const nonce = new Uint8Array(12);
    nonce.set(baseSalt);
    // XOR epoch into byte 7 and 32-bit BE counter into bytes 8..11
    nonce[7] = (nonce[7] ?? 0) ^ (epoch & 0xff);
    nonce[8] = (nonce[8] ?? 0) ^ ((counter >>> 24) & 0xff);
    nonce[9] = (nonce[9] ?? 0) ^ ((counter >>> 16) & 0xff);
    nonce[10] = (nonce[10] ?? 0) ^ ((counter >>> 8) & 0xff);
    nonce[11] = (nonce[11] ?? 0) ^ (counter & 0xff);
    return nonce;
  }

  async encryptFrame(
    frameBytes: Uint8Array,
    senderId: string,
    unencryptedHeaderBytes = 0
  ): Promise<Uint8Array> {
    if (this.destroyed) {
      throw new Error('SFrameCryptoEngine has been destroyed');
    }
    const slot = this.epochs.get(this.activeEpoch);
    if (!slot) {
      throw new Error(`No SFrame key installed for active epoch ${this.activeEpoch}`);
    }
    if (unencryptedHeaderBytes < 0 || unencryptedHeaderBytes > 63) {
      throw new RangeError(`unencryptedHeaderBytes must be 0..63, got ${unencryptedHeaderBytes}`);
    }
    const hdrLen = Math.min(unencryptedHeaderBytes, frameBytes.byteLength);
    const counter = this.txCounter++;
    if (counter > 0xffffffff) {
      throw new Error('SFrame frame counter exhausted; rotate epoch');
    }

    const sframeHeader = new Uint8Array(SFRAME_HEADER_BYTES);
    sframeHeader[0] = 0x80 | (hdrLen & 0x3f); // version bit + unencrypted header length
    sframeHeader[1] = slot.epoch & 0xff;
    sframeHeader[2] = (counter >>> 24) & 0xff;
    sframeHeader[3] = (counter >>> 16) & 0xff;
    sframeHeader[4] = (counter >>> 8) & 0xff;
    sframeHeader[5] = counter & 0xff;

    const unencryptedHeader = frameBytes.subarray(0, hdrLen);
    const payload = frameBytes.subarray(hdrLen);

    const senderBytes = textEncoder.encode(senderId);
    const aad = new Uint8Array(hdrLen + SFRAME_HEADER_BYTES + senderBytes.byteLength);
    aad.set(unencryptedHeader, 0);
    aad.set(sframeHeader, hdrLen);
    aad.set(senderBytes, hdrLen + SFRAME_HEADER_BYTES);

    const nonce = this.buildNonce(slot.baseSalt.view(), slot.epoch, counter);
    const encrypted = new Uint8Array(
      await globalThis.crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(nonce),
          additionalData: toArrayBuffer(aad),
          tagLength: 128,
        },
        slot.cryptoKey,
        toArrayBuffer(payload)
      )
    );

    const out = new Uint8Array(hdrLen + SFRAME_HEADER_BYTES + encrypted.byteLength);
    out.set(unencryptedHeader, 0);
    out.set(sframeHeader, hdrLen);
    out.set(encrypted, hdrLen + SFRAME_HEADER_BYTES);
    return out;
  }

  async decryptFrame(
    encryptedFrameBytes: Uint8Array,
    senderId: string,
    expectedUnencryptedHeaderBytes = 0,
    replayScope?: string
  ): Promise<{ frame: Uint8Array; epoch: number; counter: number }> {
    return this.decryptFrameWithHeaderLen(
      encryptedFrameBytes,
      senderId,
      expectedUnencryptedHeaderBytes,
      replayScope
    );
  }

  async decryptFrameWithHeaderLen(
    encryptedFrameBytes: Uint8Array,
    senderId: string,
    expectedUnencryptedHeaderBytes = 0,
    replayScope?: string
  ): Promise<{ frame: Uint8Array; epoch: number; counter: number }> {
    if (this.destroyed) {
      throw new Error('SFrameCryptoEngine has been destroyed');
    }
    const hdrLen = Math.max(0, Math.min(63, expectedUnencryptedHeaderBytes));
    const minLen = hdrLen + SFRAME_HEADER_BYTES + SFRAME_TAG_BYTES;
    if (encryptedFrameBytes.byteLength < minLen) {
      throw new Error(`Truncated SFrame payload (${encryptedFrameBytes.byteLength} < ${minLen})`);
    }

    const sframeHeader = encryptedFrameBytes.subarray(hdrLen, hdrLen + SFRAME_HEADER_BYTES);
    const tagByte = sframeHeader[0]!;
    if ((tagByte & 0x80) === 0 || (tagByte & 0x3f) !== hdrLen) {
      throw new Error(
        `Invalid SFrame framing marker or header length mismatch (tag=0x${tagByte.toString(16).padStart(2, '0')}, expectedHdrLen=${hdrLen}, encodedHdrLen=${tagByte & 0x3f}, len=${encryptedFrameBytes.byteLength})`
      );
    }

    const epoch = sframeHeader[1]!;
    const counter =
      ((sframeHeader[2]! << 24) |
        (sframeHeader[3]! << 16) |
        (sframeHeader[4]! << 8) |
        sframeHeader[5]!) >>>
      0;

    const slot = this.epochs.get(epoch);
    if (!slot) {
      throw new Error(`Unknown or revoked SFrame epoch ${epoch}`);
    }

    const unencryptedHeader = encryptedFrameBytes.subarray(0, hdrLen);
    const ciphertext = encryptedFrameBytes.subarray(hdrLen + SFRAME_HEADER_BYTES);
    const senderBytes = textEncoder.encode(senderId);

    const aad = new Uint8Array(hdrLen + SFRAME_HEADER_BYTES + senderBytes.byteLength);
    aad.set(unencryptedHeader, 0);
    aad.set(sframeHeader, hdrLen);
    aad.set(senderBytes, hdrLen + SFRAME_HEADER_BYTES);

    const nonce = this.buildNonce(slot.baseSalt.view(), epoch, counter);
    const decrypted = new Uint8Array(
      await globalThis.crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(nonce),
          additionalData: toArrayBuffer(aad),
          tagLength: 128,
        },
        slot.cryptoKey,
        toArrayBuffer(ciphertext)
      )
    );

    if (!this.acceptReplay(replayScope ?? senderId, epoch, counter)) {
      decrypted.fill(0);
      throw new Error(`SFrame replay rejected from ${senderId} epoch=${epoch} ctr=${counter}`);
    }

    const out = new Uint8Array(hdrLen + decrypted.byteLength);
    out.set(unencryptedHeader, 0);
    out.set(decrypted, hdrLen);
    decrypted.fill(0);
    return { frame: out, epoch, counter };
  }

  private acceptReplay(senderId: string, epoch: number, counter: number): boolean {
    const windowSize = 1024;
    const key = `${senderId}:${epoch}`;
    const state = this.senderReplay.get(key);
    if (!state) {
      this.senderReplay.set(key, { epoch, highestCounter: counter, bitmap: 1n });
      return true;
    }
    if (counter > state.highestCounter) {
      const shift = counter - state.highestCounter;
      if (shift >= windowSize) {
        state.bitmap = 1n;
      } else {
        state.bitmap =
          ((state.bitmap << BigInt(shift)) | 1n) & ((1n << BigInt(windowSize)) - 1n);
      }
      state.highestCounter = counter;
      return true;
    }
    const diff = state.highestCounter - counter;
    if (diff >= windowSize) {
      return false;
    }
    const mask = 1n << BigInt(diff);
    if ((state.bitmap & mask) !== 0n) {
      return false;
    }
    state.bitmap |= mask;
    return true;
  }

  destroy(): number {
    let bytesWiped = 0;
    for (const slot of this.epochs.values()) {
      bytesWiped += slot.keyBytes.zeroize();
      bytesWiped += slot.baseSalt.zeroize();
    }
    this.epochs.clear();
    this.senderReplay.clear();
    this.destroyed = true;
    return bytesWiped;
  }
}
