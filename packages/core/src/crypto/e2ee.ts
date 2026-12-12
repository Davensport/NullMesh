import { ZeroizeBuffer, fromBase64Url, toBase64Url } from '../memory/zeroize.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const ROOM_SECRET_BYTES = 32;
export const INVITE_URI_PREFIX = 'nullmesh://join#';

export interface EncryptedEnvelope {
  iv: string; // base64url 12 bytes
  ciphertext: string; // base64url
  seq: number;
}

export interface RoomInvite {
  secret: ZeroizeBuffer;
  uri: string;
  rendezvousToken: string;
}

export interface MediaEpochMaterial {
  epoch: number;
  keyBytes: ZeroizeBuffer;
  baseSalt: ZeroizeBuffer;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export interface ParsedRoomInvite {
  secret: ZeroizeBuffer;
  signalingUrl: string | null;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === '127.0.0.1' ||
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower === '0.0.0.0'
  );
}

/**
 * Formats an invite URI, embedding a reachable non-loopback signaling URL in
 * the query string while keeping the 256-bit room secret strictly in `#`.
 */
export function formatRoomInviteUri(
  secret: ZeroizeBuffer,
  signalingUrl?: string | null
): string {
  const token = secret.toBase64Url();
  if (signalingUrl && signalingUrl.trim()) {
    try {
      const parsed = new URL(signalingUrl.trim());
      if (
        (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') &&
        !isLoopbackHost(parsed.hostname)
      ) {
        return `nullmesh://join?s=${encodeURIComponent(signalingUrl.trim())}#${token}`;
      }
    } catch {
      // Ignore malformed signaling URL and fall back to bare invite URI
    }
  }
  return `${INVITE_URI_PREFIX}${token}`;
}

/**
 * Generates a fresh 256-bit ephemeral room secret and its invite URI + opaque
 * signaling rendezvous token.
 */
export async function generateRoomInvite(signalingUrl?: string | null): Promise<RoomInvite> {
  const secret = ZeroizeBuffer.random(ROOM_SECRET_BYTES);
  const rendezvousToken = await deriveRendezvousToken(secret);
  return {
    secret,
    uri: formatRoomInviteUri(secret, signalingUrl),
    rendezvousToken,
  };
}

/**
 * Parses `nullmesh://join?s=<ws/wss>#<token>`, `nullmesh://join#<token>`,
 * or a raw base64url room token.
 */
export function parseRoomInviteDetails(input: string): ParsedRoomInvite {
  const trimmed = input.trim();
  let rawToken = trimmed;
  let signalingUrl: string | null = null;

  if (trimmed.startsWith('nullmesh://')) {
    const hashIdx = trimmed.indexOf('#');
    if (hashIdx === -1) {
      throw new Error('Invalid NullMesh room invite format (missing secret fragment)');
    }
    const beforeHash = trimmed.slice(0, hashIdx);
    rawToken = trimmed.slice(hashIdx + 1);

    const basePrefix = 'nullmesh://join';
    if (!beforeHash.startsWith(basePrefix)) {
      throw new Error('Invalid NullMesh room invite scheme');
    }

    const afterPrefix = beforeHash.slice(basePrefix.length);
    if (afterPrefix.startsWith('?')) {
      const params = new URLSearchParams(afterPrefix.slice(1));
      const sVal = params.get('s');
      if (sVal) {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(sVal);
        } catch {
          throw new Error('Invalid signaling URL in NullMesh invite');
        }
        if (parsedUrl.protocol !== 'ws:' && parsedUrl.protocol !== 'wss:') {
          throw new Error('Unsupported signaling protocol in NullMesh invite (must be ws:// or wss://)');
        }
        signalingUrl = sVal;
      }
    } else if (afterPrefix.length > 0 && afterPrefix !== '/') {
      throw new Error('Invalid NullMesh room invite format');
    }
  }

  if (!rawToken || !/^[A-Za-z0-9_-]+$/.test(rawToken)) {
    throw new Error('Invalid NullMesh room invite format');
  }

  const decoded = fromBase64Url(rawToken);
  if (decoded.byteLength !== ROOM_SECRET_BYTES) {
    decoded.fill(0);
    throw new Error(
      `Invalid room secret length: expected ${ROOM_SECRET_BYTES} bytes, got ${decoded.byteLength}`
    );
  }
  const secret = ZeroizeBuffer.fromBytes(decoded);
  decoded.fill(0);
  return { secret, signalingUrl };
}

/**
 * Parses either a `nullmesh://join...#<token>` URI or a raw base64url room token.
 */
export function parseRoomInvite(input: string): ZeroizeBuffer {
  return parseRoomInviteDetails(input).secret;
}

/**
 * Derives an opaque 64-hex-char SHA-256 rendezvous token from the room secret.
 * The signaling server only ever observes this hash, never the room secret.
 */
export async function deriveRendezvousToken(roomSecret: ZeroizeBuffer): Promise<string> {
  const prefix = textEncoder.encode('nullmesh-rendezvous-v1:');
  const secretBytes = roomSecret.view();
  const input = new Uint8Array(prefix.byteLength + secretBytes.byteLength);
  input.set(prefix, 0);
  input.set(secretBytes, prefix.byteLength);

  const digest = await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(input));
  input.fill(0);
  return bytesToHex(new Uint8Array(digest));
}

async function hkdfDeriveBytes(
  ikm: Uint8Array,
  saltStr: string,
  infoStr: string,
  lengthBytes: number
): Promise<Uint8Array> {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(ikm),
    'HKDF',
    false,
    ['deriveBits']
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(textEncoder.encode(saltStr)),
      info: toArrayBuffer(textEncoder.encode(infoStr)),
    },
    keyMaterial,
    lengthBytes * 8
  );
  return new Uint8Array(bits);
}

/**
 * Derives the room-wide AES-256-GCM key used exclusively to encrypt signaling
 * envelopes (SDP offers/answers & ICE candidates) end-to-end across the blind server.
 */
export async function deriveRoomSignalingKey(roomSecret: ZeroizeBuffer): Promise<CryptoKey> {
  const derived = await hkdfDeriveBytes(
    roomSecret.view(),
    'nullmesh-signaling-salt-v1',
    'nullmesh-signaling-aes256-gcm',
    32
  );
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(derived),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  derived.fill(0);
  return key;
}

/**
 * Derives epoch-bound SFrame AES-256-GCM key material (32B key + 12B salt).
 * Incrementing `epoch` on peer join/leave provides forward & post-compromise isolation.
 */
export async function deriveRoomMediaKeyMaterial(
  roomSecret: ZeroizeBuffer,
  epoch: number
): Promise<MediaEpochMaterial> {
  if (!Number.isInteger(epoch) || epoch < 0 || epoch > 255) {
    throw new RangeError(`Invalid media epoch (must be 0..255): ${epoch}`);
  }
  const derived = await hkdfDeriveBytes(
    roomSecret.view(),
    'nullmesh-sframe-salt-v1',
    `nullmesh-sframe-epoch-${epoch}`,
    44
  );
  const keyBytes = ZeroizeBuffer.fromBytes(derived.subarray(0, 32));
  const baseSalt = ZeroizeBuffer.fromBytes(derived.subarray(32, 44));
  derived.fill(0);
  return { epoch, keyBytes, baseSalt };
}

/**
 * Ephemeral ECDH P-256 identity generated strictly in RAM for a single room session.
 * Private key is non-extractable inside WebCrypto and discarded on teardown.
 */
export class EphemeralIdentity {
  readonly publicKeyBase64Url: string;
  private privateKey: CryptoKey | null;

  private constructor(privateKey: CryptoKey, publicKeyBase64Url: string) {
    this.privateKey = privateKey;
    this.publicKeyBase64Url = publicKeyBase64Url;
  }

  static async create(): Promise<EphemeralIdentity> {
    const keyPair = (await globalThis.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits']
    )) as CryptoKeyPair;

    const rawPublic = new Uint8Array(
      await globalThis.crypto.subtle.exportKey('raw', keyPair.publicKey)
    );
    const publicKeyBase64Url = toBase64Url(rawPublic);
    rawPublic.fill(0);
    return new EphemeralIdentity(keyPair.privateKey, publicKeyBase64Url);
  }

  /**
   * Derives a pairwise AES-256-GCM CryptoKey with a remote peer via ECDH P-256 + HKDF-SHA256,
   * domain-separated by the room rendezvous token and canonically sorted peer IDs.
   */
  async derivePeerKey(
    remotePublicKeyBase64Url: string,
    rendezvousToken: string,
    localPeerId: string,
    remotePeerId: string
  ): Promise<CryptoKey> {
    if (!this.privateKey) {
      throw new Error('EphemeralIdentity has been wiped');
    }
    const remoteRaw = fromBase64Url(remotePublicKeyBase64Url);
    if (remoteRaw.byteLength !== 65 || remoteRaw[0] !== 0x04) {
      const len = remoteRaw.byteLength;
      remoteRaw.fill(0);
      throw new Error(`Invalid ECDH P-256 uncompressed public key length: ${len}`);
    }
    const remotePubKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(remoteRaw),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
    remoteRaw.fill(0);

    const sharedSecret = new Uint8Array(
      await globalThis.crypto.subtle.deriveBits(
        { name: 'ECDH', public: remotePubKey },
        this.privateKey,
        256
      )
    );

    const sortedIds =
      localPeerId < remotePeerId
        ? `${localPeerId}:${remotePeerId}`
        : `${remotePeerId}:${localPeerId}`;
    const derived = await hkdfDeriveBytes(
      sharedSecret,
      `nullmesh-peer-ecdh-p256-v1:${rendezvousToken}`,
      `nullmesh-dc-aes256-gcm:${sortedIds}`,
      32
    );
    sharedSecret.fill(0);

    const aesKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(derived),
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    derived.fill(0);
    return aesKey;
  }

  wipe(): void {
    this.privateKey = null;
  }
}

/**
 * 64-sequence sliding replay window per sender/stream to reject duplicated or
 * stale out-of-window encrypted envelopes.
 */
export class ReplayGuard {
  private readonly maxWindow = 64;
  private readonly windows = new Map<string, { highest: number; bitmap: bigint }>();

  accept(streamKey: string, seq: number): boolean {
    if (!Number.isInteger(seq) || seq < 0) {
      return false;
    }

    const state = this.windows.get(streamKey);
    if (!state) {
      this.windows.set(streamKey, { highest: seq, bitmap: 1n });
      return true;
    }

    if (seq > state.highest) {
      const shift = seq - state.highest;
      if (shift >= this.maxWindow) {
        state.bitmap = 1n;
      } else {
        state.bitmap = ((state.bitmap << BigInt(shift)) | 1n) & ((1n << BigInt(this.maxWindow)) - 1n);
      }
      state.highest = seq;
      return true;
    }

    const diff = state.highest - seq;
    if (diff >= this.maxWindow) {
      return false;
    }
    const mask = 1n << BigInt(diff);
    if ((state.bitmap & mask) !== 0n) {
      return false; // Replay!
    }
    state.bitmap |= mask;
    return true;
  }

  clear(): void {
    this.windows.clear();
  }
}

export async function encryptEnvelope(
  key: CryptoKey,
  payload: unknown,
  aadString: string,
  seq: number
): Promise<EncryptedEnvelope> {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const aad = textEncoder.encode(`${aadString}#seq=${seq}`);

  const ciphertextBuf = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    key,
    toArrayBuffer(plaintext)
  );
  plaintext.fill(0);

  return {
    iv: toBase64Url(iv),
    ciphertext: toBase64Url(new Uint8Array(ciphertextBuf)),
    seq,
  };
}

export async function decryptEnvelope<T = unknown>(
  key: CryptoKey,
  envelope: EncryptedEnvelope,
  aadString: string,
  replay?: { guard: ReplayGuard; streamKey: string }
): Promise<T> {
  if (!envelope || typeof envelope.iv !== 'string' || typeof envelope.ciphertext !== 'string') {
    throw new Error('Malformed encrypted envelope');
  }
  if (!Number.isInteger(envelope.seq) || envelope.seq < 0) {
    throw new Error('Invalid envelope sequence number');
  }

  const iv = fromBase64Url(envelope.iv);
  if (iv.byteLength !== 12) {
    throw new Error(`Invalid AES-GCM IV length: ${iv.byteLength}`);
  }
  const ciphertext = fromBase64Url(envelope.ciphertext);
  const aad = textEncoder.encode(`${aadString}#seq=${envelope.seq}`);

  const plainBuf = await globalThis.crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    key,
    toArrayBuffer(ciphertext)
  );

  // Only advance replay window after GCM tag authentication succeeds
  if (replay && !replay.guard.accept(replay.streamKey, envelope.seq)) {
    throw new Error(`Replay detected for stream ${replay.streamKey} seq=${envelope.seq}`);
  }

  const plainBytes = new Uint8Array(plainBuf);
  const decoded = textDecoder.decode(plainBytes);
  plainBytes.fill(0);
  return JSON.parse(decoded) as T;
}
