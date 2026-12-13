import type { SFrameCryptoEngine } from './sframe.js';

const MAX_UNENCRYPTED_HEADER_BYTES = 63;

export function encodeLeb128(val: number): number[] {
  const bytes: number[] = [];
  let v = val >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return bytes;
}

export function decodeLeb128(
  buf: Uint8Array,
  offset: number
): { val: number; next: number } | null {
  let val = 0n;
  let shift = 0n;
  let i = offset;
  let bytesRead = 0;
  while (i < buf.byteLength && bytesRead < 8) {
    const b = buf[i++]!;
    bytesRead++;
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      if (val > 0xffffffffn) return null;
      return { val: Number(val), next: i };
    }
    shift += 7n;
  }
  return null;
}

/**
 * Checks whether a buffer looks like an AV1 OBU bitstream (`obu_forbidden_bit === 0`
 * and valid OBU header/size structure). Note VP9 (`0b10...`) and raw SFrame (`0x80...`)
 * always have bit 7 = 1, so they are cleanly disjoint from AV1.
 */
export function isAv1Bitstream(buf: Uint8Array): boolean {
  if (buf.byteLength < 2 || (buf[0]! & 0x80) !== 0 || isAnnexBBitstream(buf)) {
    return false;
  }
  let offset = 0;
  let obuCount = 0;
  while (offset < buf.byteLength) {
    const hdr = buf[offset]!;
    if ((hdr & 0x80) !== 0) return false;
    const obuType = (hdr >> 3) & 0x0f;
    if (obuType === 0 || (obuType >= 9 && obuType <= 14)) return false;
    const hasExt = (hdr & 0x04) !== 0;
    const hasSize = (hdr & 0x02) !== 0;
    const pos = offset + 1 + (hasExt ? 1 : 0);
    if (pos > buf.byteLength) return false;
    obuCount++;
    if (!hasSize) {
      return obuCount >= 1;
    }
    const leb = decodeLeb128(buf, pos);
    if (!leb || leb.next + leb.val > buf.byteLength) {
      return false;
    }
    offset = leb.next + leb.val;
  }
  return obuCount >= 1 && offset === buf.byteLength;
}

/**
 * Checks for H.264 / HEVC Annex-B NAL start codes (`00 00 01` or `00 00 00 01`).
 */
export function isAnnexBBitstream(buf: Uint8Array): boolean {
  if (buf.byteLength < 4) return false;
  if (buf[0] !== 0 || buf[1] !== 0) return false;
  return buf[2] === 1 || (buf[2] === 0 && buf[3] === 1);
}

/**
 * Escapes `00 00 00/01/02/03` sequences into `00 00 03 00/01/02/03` so arbitrary
 * ciphertext can be carried inside an H.264/HEVC Annex-B NAL unit.
 */
export function addEmulationPrevention(data: Uint8Array): Uint8Array {
  let insertCount = 0;
  let zeroCount = 0;
  for (let i = 0; i < data.byteLength; i++) {
    const b = data[i]!;
    if (zeroCount >= 2 && b <= 3) {
      insertCount++;
      zeroCount = 0;
    }
    zeroCount = b === 0 ? zeroCount + 1 : 0;
  }
  if (insertCount === 0) {
    return data;
  }

  const out = new Uint8Array(data.byteLength + insertCount);
  zeroCount = 0;
  let pos = 0;
  for (let i = 0; i < data.byteLength; i++) {
    const b = data[i]!;
    if (zeroCount >= 2 && b <= 3) {
      out[pos++] = 3;
      zeroCount = 0;
    }
    out[pos++] = b;
    zeroCount = b === 0 ? zeroCount + 1 : 0;
  }
  return out;
}

export function removeEmulationPrevention(data: Uint8Array): Uint8Array {
  let removeCount = 0;
  let zeroCount = 0;
  for (let i = 0; i < data.byteLength; i++) {
    const b = data[i]!;
    if (zeroCount >= 2 && b === 3 && i + 1 < data.byteLength && data[i + 1]! <= 3) {
      removeCount++;
      zeroCount = 0;
      continue;
    }
    zeroCount = b === 0 ? zeroCount + 1 : 0;
  }
  if (removeCount === 0) {
    return data;
  }

  const out = new Uint8Array(data.byteLength - removeCount);
  zeroCount = 0;
  let pos = 0;
  for (let i = 0; i < data.byteLength; i++) {
    const b = data[i]!;
    if (zeroCount >= 2 && b === 3 && i + 1 < data.byteLength && data[i + 1]! <= 3) {
      zeroCount = 0;
      continue;
    }
    out[pos++] = b;
    zeroCount = b === 0 ? zeroCount + 1 : 0;
  }
  return out;
}

/**
 * Walks leading `OBU_TEMPORAL_DELIMITER` (type=2), `OBU_PADDING` (type=15), and
 * `OBU_SEQUENCE_HEADER` (type=1).
 * Strips temporal delimiters and padding (which RtpPacketizerAv1 strips on the wire)
 * and re-serializes sequence headers using minimal canonical LEB128 lengths so sender
 * and receiver authenticate the exact same `unencSeq` bytes in AES-GCM AAD even when
 * hardware encoders emit non-minimal padded LEB128 sizes.
 */
function splitAv1LeadingPrefix(buf: Uint8Array): {
  unencSeq: Uint8Array;
  remainderStart: number;
} {
  let offset = 0;
  const seqChunks: Uint8Array[] = [];
  let seqLen = 0;

  while (offset < buf.byteLength) {
    const hdr = buf[offset]!;
    if ((hdr & 0x80) !== 0) break;
    const obuType = (hdr >> 3) & 0x0f;
    const hasExt = (hdr & 0x04) !== 0;
    const hasSize = (hdr & 0x02) !== 0;
    const pos = offset + 1 + (hasExt ? 1 : 0);
    if (!hasSize || pos > buf.byteLength) break;
    const leb = decodeLeb128(buf, pos);
    if (!leb || leb.next + leb.val > buf.byteLength) break;
    const obuEnd = leb.next + leb.val;

    if (obuType === 2 || obuType === 15) {
      // TEMPORAL_DELIMITER / PADDING: advance past without emitting to wire/AAD
      offset = obuEnd;
      continue;
    }
    if (obuType === 1) {
      const payload = buf.subarray(leb.next, obuEnd);
      const minLeb = encodeLeb128(payload.byteLength);
      const extLen = hasExt ? 1 : 0;
      const canonicalLen = 1 + extLen + minLeb.length + payload.byteLength;
      if (seqLen + canonicalLen <= MAX_UNENCRYPTED_HEADER_BYTES) {
        const canonical = new Uint8Array(canonicalLen);
        canonical[0] = (hdr | 0x02) & 0x7e;
        if (hasExt) {
          canonical[1] = buf[offset + 1]!;
        }
        canonical.set(minLeb, 1 + extLen);
        canonical.set(payload, 1 + extLen + minLeb.length);
        seqChunks.push(canonical);
        seqLen += canonicalLen;
        offset = obuEnd;
        continue;
      }
    }
    break;
  }

  if (seqChunks.length === 0) {
    return { unencSeq: new Uint8Array(0), remainderStart: offset };
  }
  if (seqChunks.length === 1) {
    return { unencSeq: seqChunks[0]!, remainderStart: offset };
  }
  const unencSeq = new Uint8Array(seqLen);
  let p = 0;
  for (const chunk of seqChunks) {
    unencSeq.set(chunk, p);
    p += chunk.byteLength;
  }
  return { unencSeq, remainderStart: offset };
}

/**
 * Encrypts an encoded video frame while preserving the minimal framing headers
 * required by WebRTC RTP packetizers (AV1 OBU framing, H.264/HEVC Annex-B NAL
 * start-code safety, or raw SFrame for VP9/VP8).
 */
export async function encryptVideoFrame(
  engine: SFrameCryptoEngine,
  raw: Uint8Array,
  senderId: string
): Promise<Uint8Array> {
  if (isAnnexBBitstream(raw)) {
    const startCodeLen = raw[2] === 1 ? 3 : 4;
    const hdrLen = Math.min(raw.byteLength, startCodeLen + 1);
    const encrypted = await engine.encryptFrame(raw, senderId, hdrLen);
    const escapedTail = addEmulationPrevention(encrypted.subarray(hdrLen));
    const wire = new Uint8Array(hdrLen + escapedTail.byteLength);
    wire.set(encrypted.subarray(0, hdrLen), 0);
    wire.set(escapedTail, hdrLen);
    return wire;
  }

  if (isAv1Bitstream(raw)) {
    const { unencSeq, remainderStart } = splitAv1LeadingPrefix(raw);
    const toEncrypt = raw.subarray(remainderStart);
    const combined = new Uint8Array(unencSeq.byteLength + toEncrypt.byteLength);
    combined.set(unencSeq, 0);
    combined.set(toEncrypt, unencSeq.byteLength);

    const encrypted = await engine.encryptFrame(combined, senderId, unencSeq.byteLength);
    const sframePayload = encrypted.subarray(unencSeq.byteLength);
    const leb = encodeLeb128(sframePayload.byteLength);

    // Emit optional Sequence Header OBU + valid OBU_FRAME (0x32) carrying SFrame ciphertext
    const wire = new Uint8Array(unencSeq.byteLength + 1 + leb.length + sframePayload.byteLength);
    wire.set(unencSeq, 0);
    wire[unencSeq.byteLength] = 0x32; // obu_type=6 (OBU_FRAME), obu_has_size_field=1
    wire.set(leb, unencSeq.byteLength + 1);
    wire.set(sframePayload, unencSeq.byteLength + 1 + leb.length);
    return wire;
  }

  // VP9 / VP8 / raw packetizers pass SFrame bytes verbatim
  return engine.encryptFrame(raw, senderId, 0);
}

/**
 * Self-describing decryption counterpart to `encryptVideoFrame`.
 */
export async function decryptVideoFrame(
  engine: SFrameCryptoEngine,
  wire: Uint8Array,
  senderId: string,
  replayScope?: string
): Promise<Uint8Array> {
  if (wire.byteLength === 0) {
    return wire;
  }

  // Raw SFrame (VP9 / VP8 / headerLen=0)
  if (wire[0] === 0x80) {
    const { frame } = await engine.decryptFrame(wire, senderId, 0, replayScope);
    return frame;
  }

  // H.264 / HEVC Annex-B wrapped SFrame
  if (isAnnexBBitstream(wire)) {
    const startCodeLen = wire[2] === 1 ? 3 : 4;
    const hdrLen = Math.min(wire.byteLength, startCodeLen + 1);
    const unescapedTail = removeEmulationPrevention(wire.subarray(hdrLen));
    const sframeBuf = new Uint8Array(hdrLen + unescapedTail.byteLength);
    sframeBuf.set(wire.subarray(0, hdrLen), 0);
    sframeBuf.set(unescapedTail, hdrLen);
    const { frame } = await engine.decryptFrame(sframeBuf, senderId, hdrLen, replayScope);
    return frame;
  }

  // AV1 OBU-wrapped SFrame
  const { unencSeq, remainderStart } = splitAv1LeadingPrefix(wire);
  if (remainderStart >= wire.byteLength) {
    throw new Error('Truncated AV1 SFrame wrapper');
  }
  const obuHdr = wire[remainderStart]!;
  const obuType = (obuHdr >> 3) & 0x0f;
  const hasExt = (obuHdr & 0x04) !== 0;
  const hasSize = (obuHdr & 0x02) !== 0;
  if (obuType !== 6) {
    throw new Error(`Expected AV1 OBU_FRAME (type 6), got type ${obuType} (b0=${obuHdr})`);
  }
  let sfStart = remainderStart + 1 + (hasExt ? 1 : 0);
  let sfLen = wire.byteLength - sfStart;
  if (hasSize) {
    const leb = decodeLeb128(wire, sfStart);
    if (!leb) {
      throw new Error('Invalid LEB128 length inside AV1 SFrame OBU');
    }
    sfStart = leb.next;
    sfLen = leb.val;
  }
  if (sfStart + sfLen > wire.byteLength) {
    throw new Error('Truncated AV1 SFrame payload');
  }

  const sframePayload = wire.subarray(sfStart, sfStart + sfLen);
  const combined = new Uint8Array(unencSeq.byteLength + sframePayload.byteLength);
  combined.set(unencSeq, 0);
  combined.set(sframePayload, unencSeq.byteLength);

  const { frame } = await engine.decryptFrame(combined, senderId, unencSeq.byteLength, replayScope);
  return frame;
}
