export const FILE_CHUNK_SIZE = 32 * 1024;
export const MAX_RAM_FILE_BYTES = 250 * 1024 * 1024;
export const FILE_FRAME_VERSION = 0x01;
export const FILE_FRAME_HEADER_BYTES = 37;

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function generateTransferId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function transferIdToBytes(transferId: string): Uint8Array {
  if (!/^[a-f0-9]{32}$/.test(transferId)) {
    throw new RangeError(`Invalid transferId format: ${transferId}`);
  }
  return hexToBytes(transferId);
}

export function bytesToTransferId(bytes: Uint8Array): string {
  if (bytes.byteLength !== 16) {
    throw new RangeError(`transferId bytes must be 16 bytes, got ${bytes.byteLength}`);
  }
  return bytesToHex(bytes);
}

/**
 * Encrypts a single file chunk with AES-256-GCM using a pairwise key and
 * authenticated header prefix (version, transferId, chunkIndex, totalChunks).
 */
export async function encryptFileChunk(
  key: CryptoKey,
  params: {
    transferId: string;
    chunkIndex: number;
    totalChunks: number;
    plaintext: Uint8Array;
    aadContext: string;
  }
): Promise<Uint8Array> {
  const { transferId, chunkIndex, totalChunks, plaintext, aadContext } = params;
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
    throw new RangeError(`Invalid chunkIndex: ${chunkIndex}`);
  }
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || chunkIndex >= totalChunks) {
    throw new RangeError(`Invalid totalChunks/chunkIndex: ${chunkIndex}/${totalChunks}`);
  }

  const headerPrefix = new Uint8Array(25);
  headerPrefix[0] = FILE_FRAME_VERSION;
  headerPrefix.set(transferIdToBytes(transferId), 1);
  const view = new DataView(headerPrefix.buffer);
  view.setUint32(17, chunkIndex >>> 0, false);
  view.setUint32(21, totalChunks >>> 0, false);

  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);

  const contextBytes = textEncoder.encode(aadContext);
  const aad = new Uint8Array(headerPrefix.byteLength + contextBytes.byteLength);
  aad.set(headerPrefix, 0);
  aad.set(contextBytes, headerPrefix.byteLength);

  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
        tagLength: 128,
      },
      key,
      toArrayBuffer(plaintext)
    )
  );

  const frame = new Uint8Array(FILE_FRAME_HEADER_BYTES + ciphertext.byteLength);
  frame.set(headerPrefix, 0);
  frame.set(iv, 25);
  frame.set(ciphertext, FILE_FRAME_HEADER_BYTES);
  return frame;
}

/**
 * Authenticates and decrypts a binary file chunk frame emitted by `encryptFileChunk`.
 */
export async function decryptFileChunk(
  key: CryptoKey,
  frame: Uint8Array,
  aadContext: string
): Promise<{
  transferId: string;
  chunkIndex: number;
  totalChunks: number;
  plaintext: Uint8Array;
}> {
  if (frame.byteLength < FILE_FRAME_HEADER_BYTES + 16) {
    throw new Error(`Truncated encrypted file chunk (${frame.byteLength} bytes)`);
  }
  if (frame[0] !== FILE_FRAME_VERSION) {
    throw new Error(`Unsupported file chunk version: ${frame[0]}`);
  }

  const headerPrefix = frame.subarray(0, 25);
  const transferId = bytesToTransferId(frame.subarray(1, 17));
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const chunkIndex = view.getUint32(17, false);
  const totalChunks = view.getUint32(21, false);
  if (totalChunks < 1 || chunkIndex >= totalChunks) {
    throw new Error(`Invalid file chunk indices ${chunkIndex}/${totalChunks}`);
  }

  const iv = frame.subarray(25, 37);
  const ciphertext = frame.subarray(FILE_FRAME_HEADER_BYTES);

  const contextBytes = textEncoder.encode(aadContext);
  const aad = new Uint8Array(headerPrefix.byteLength + contextBytes.byteLength);
  aad.set(headerPrefix, 0);
  aad.set(contextBytes, headerPrefix.byteLength);

  const plaintextBuf = await globalThis.crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    key,
    toArrayBuffer(ciphertext)
  );

  return {
    transferId,
    chunkIndex,
    totalChunks,
    plaintext: new Uint8Array(plaintextBuf),
  };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}
