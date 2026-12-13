import { ZeroizeBuffer } from '../memory/zeroize.js';
import { base32ToBytes, bytesToBase32 } from './totp.js';

const textEncoder = new TextEncoder();

export const MIN_PASSPHRASE_LENGTH = 6;
export const PBKDF2_ITERATIONS = 310_000;
export const RELAY_TAG_WINDOW_SEC = 900;

export const DEFAULT_NOSTR_RELAYS = [
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://nostr.mom',
  'wss://offchain.pub',
] as const;

const PASSPHRASE_WORDS = [
  'amber', 'anchor', 'anise', 'apex', 'arbor', 'arctic', 'argon', 'aspen',
  'atlas', 'aurora', 'badger', 'basalt', 'beacon', 'bison', 'blizzard', 'boulder',
  'bramble', 'breeze', 'bronze', 'canyon', 'carbon', 'cascade', 'cedar', 'chalice',
  'cinder', 'cipher', 'citadel', 'cobalt', 'comet', 'compass', 'condor', 'copper',
  'coral', 'cosmos', 'cougar', 'crater', 'crimson', 'crystal', 'cypress', 'dagger',
  'delta', 'drift', 'dune', 'dynamo', 'eclipse', 'ember', 'emerald', 'enigma',
  'equinox', 'falcon', 'fathom', 'ferret', 'fjord', 'flint', 'forge', 'fossil',
  'frost', 'galaxy', 'garnet', 'geyser', 'glacier', 'granite', 'griffin', 'harbor',
  'hazel', 'helium', 'heron', 'horizon', 'hyena', 'indigo', 'ion', 'iron',
  'ivory', 'jackal', 'jade', 'jaguar', 'jasper', 'kestrel', 'kinetic', 'krypton',
  'lagoon', 'lantern', 'lapis', 'laurel', 'linen', 'lotus', 'lunar', 'lynx',
  'magma', 'magnet', 'mammoth', 'mantis', 'maple', 'marble', 'matrix', 'meadow',
  'mercury', 'meteor', 'mirage', 'monarch', 'monolith', 'monsoon', 'mosaic', 'moss',
  'nebula', 'nectar', 'neon', 'nexus', 'nimbus', 'nomad', 'nova', 'obsidian',
  'ocelot', 'onyx', 'opal', 'orbit', 'osprey', 'otter', 'oxygen', 'panther',
  'paradox', 'pebble', 'pelican', 'phantom', 'phoenix', 'prism', 'pulse', 'quartz',
] as const;

const SUFFIX_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Generates a memorable high-entropy room passphrase (4 words + 4 alphanumeric chars).
 */
export function generateStrongPassphrase(): string {
  const rand = new Uint8Array(8);
  globalThis.crypto.getRandomValues(rand);
  const words = [
    PASSPHRASE_WORDS[rand[0]! % PASSPHRASE_WORDS.length]!,
    PASSPHRASE_WORDS[rand[1]! % PASSPHRASE_WORDS.length]!,
    PASSPHRASE_WORDS[rand[2]! % PASSPHRASE_WORDS.length]!,
    PASSPHRASE_WORDS[rand[3]! % PASSPHRASE_WORDS.length]!,
  ];
  let suffix = '';
  for (let i = 4; i < 8; i++) {
    suffix += SUFFIX_CHARS[rand[i]! % SUFFIX_CHARS.length]!;
  }
  rand.fill(0);
  return `${words.join('-')}-${suffix}`;
}

/**
 * Derives a deterministic 256-bit ZeroizeBuffer room secret in RAM from a shared passphrase
 * and optional Base32 TOTP secret using PBKDF2-HMAC-SHA256 + HKDF-SHA256.
 */
export async function deriveSecretFromPassphrase(
  passphrase: string,
  totpSecretBase32?: string
): Promise<ZeroizeBuffer> {
  const trimmed = passphrase.trim();
  if (trimmed.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
  }

  const passBytes = textEncoder.encode(trimmed);
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(passBytes),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  passBytes.fill(0);

  const saltBytes = textEncoder.encode('nullmesh-permanent-room-kdf-v1');
  const pbkdf2Bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: toArrayBuffer(saltBytes),
      iterations: PBKDF2_ITERATIONS,
    },
    baseKey,
    256
  );
  const pbkdf2Bytes = new Uint8Array(pbkdf2Bits);

  const cleanTotp = totpSecretBase32?.trim();
  if (cleanTotp && cleanTotp.length > 0) {
    const rawTotpBytes = base32ToBytes(cleanTotp);
    const canonicalTotp = bytesToBase32(rawTotpBytes);
    rawTotpBytes.fill(0);
    const infoBytes = textEncoder.encode(canonicalTotp);

    const hkdfKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(pbkdf2Bytes),
      'HKDF',
      false,
      ['deriveBits']
    );
    pbkdf2Bytes.fill(0);

    const boundBits = await globalThis.crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toArrayBuffer(textEncoder.encode('nullmesh-totp-bound-v1')),
        info: toArrayBuffer(infoBytes),
      },
      hkdfKey,
      256
    );
    infoBytes.fill(0);
    const boundBytes = new Uint8Array(boundBits);
    const secret = ZeroizeBuffer.fromBytes(boundBytes);
    boundBytes.fill(0);
    return secret;
  }

  const secret = ZeroizeBuffer.fromBytes(pbkdf2Bytes);
  pbkdf2Bytes.fill(0);
  return secret;
}

/**
 * Returns the current 15-minute rotating dead-drop slot index.
 */
export function getRelaySlotIndex(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000 / RELAY_TAG_WINDOW_SEC);
}

/**
 * Derives an opaque 32-hex-char rotating dead-drop tag for a specific time slot.
 */
export async function deriveRotatingRelayTag(
  roomSecret: ZeroizeBuffer,
  slotIndex: number
): Promise<string> {
  const hmacKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(roomSecret.view()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const data = textEncoder.encode(`nullmesh-nostr-slot-v1:${slotIndex}`);
  const sig = new Uint8Array(
    await globalThis.crypto.subtle.sign('HMAC', hmacKey, toArrayBuffer(data))
  );
  return bytesToHex(sig.subarray(0, 16));
}

/**
 * Computes [prev, current, next] rotating dead-drop tags to handle clock skew cleanly.
 */
export async function deriveRelaySubscriptionTags(
  roomSecret: ZeroizeBuffer,
  nowMs = Date.now()
): Promise<{
  slotIndex: number;
  currentTag: string;
  tags: [string, string, string];
}> {
  const slotIndex = getRelaySlotIndex(nowMs);
  const [prevTag, currentTag, nextTag] = await Promise.all([
    deriveRotatingRelayTag(roomSecret, slotIndex - 1),
    deriveRotatingRelayTag(roomSecret, slotIndex),
    deriveRotatingRelayTag(roomSecret, slotIndex + 1),
  ]);
  return {
    slotIndex,
    currentTag,
    tags: [prevTag, currentTag, nextTag],
  };
}
