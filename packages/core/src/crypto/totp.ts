export const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Encodes bytes into unpadded RFC 4648 Base32 uppercase string.
 */
export function bytesToBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }

  return output;
}

/**
 * Normalizes and decodes an RFC 4648 Base32 secret string into bytes.
 */
export function base32ToBytes(input: string): Uint8Array {
  const cleaned = input.replace(/[\s=-]+/g, '').toUpperCase();
  if (!cleaned) {
    throw new Error('Authenticator secret cannot be empty');
  }

  const out: number[] = [];
  let bits = 0;
  let value = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Invalid Base32 character in authenticator secret: "${ch}"`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return new Uint8Array(out);
}

/**
 * Generates a fresh 160-bit Base32 TOTP secret.
 */
export function generateTotpSecretBase32(byteLength = 20): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  const encoded = bytesToBase32(bytes);
  bytes.fill(0);
  return encoded;
}

/**
 * Formats a Base32 TOTP secret in 4-character groups for display.
 */
export function formatTotpSecretGrouped(secret: string): string {
  const cleaned = secret.replace(/[\s=-]+/g, '').toUpperCase();
  const groups: string[] = [];
  for (let i = 0; i < cleaned.length; i += 4) {
    groups.push(cleaned.slice(i, i + 4));
  }
  return groups.join(' ');
}

/**
 * Computes a standard RFC 6238 TOTP code (HMAC-SHA1, 30s period, 6 digits).
 */
export async function computeTotpCode(
  secretBase32: string,
  nowMs = Date.now(),
  stepSec = 30,
  digits = 6
): Promise<string> {
  const keyBytes = base32ToBytes(secretBase32);
  const counter = Math.floor(nowMs / 1000 / stepSec);
  const counterBuf = new Uint8Array(8);
  let tmp = BigInt(counter);
  for (let i = 7; i >= 0; i--) {
    counterBuf[i] = Number(tmp & 0xffn);
    tmp >>= 8n;
  }

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  keyBytes.fill(0);

  const macBuf = await globalThis.crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    toArrayBuffer(counterBuf)
  );
  const mac = new Uint8Array(macBuf);
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    ((mac[offset + 1]! & 0xff) << 16) |
    ((mac[offset + 2]! & 0xff) << 8) |
    (mac[offset + 3]! & 0xff);

  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, '0');
}

function constantTimeStringEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verifies a 6-digit TOTP code against the given secret across +/- windowSteps.
 */
export async function verifyTotpCode(
  secretBase32: string,
  code: string,
  nowMs = Date.now(),
  windowSteps = 1,
  stepSec = 30
): Promise<boolean> {
  const cleanedCode = code.replace(/[\s-]+/g, '');
  if (!/^\d{6}$/.test(cleanedCode)) {
    return false;
  }

  let matched = false;
  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const candidateMs = nowMs + offset * stepSec * 1000;
    const expected = await computeTotpCode(secretBase32, candidateMs, stepSec, 6);
    if (constantTimeStringEquals(cleanedCode, expected)) {
      matched = true;
    }
  }
  return matched;
}

/**
 * Returns remaining seconds (1..stepSec) in the current TOTP time window.
 */
export function getTotpSecondsRemaining(nowMs = Date.now(), stepSec = 30): number {
  const elapsedInWindow = Math.floor(nowMs / 1000) % stepSec;
  return stepSec - elapsedInWindow;
}

/**
 * Builds an otpauth:// URI compatible with Google Authenticator, Authy, and 1Password.
 */
export function buildOtpAuthUri(
  roomLabel: string,
  secretBase32: string,
  issuer = 'NullMesh'
): string {
  const cleanSecret = bytesToBase32(base32ToBytes(secretBase32));
  const label = encodeURIComponent((roomLabel.trim() || 'Permanent Room').slice(0, 48));
  const encIssuer = encodeURIComponent(issuer);
  return `otpauth://totp/${encIssuer}:${label}?secret=${cleanSecret}&issuer=${encIssuer}&algorithm=SHA1&digits=6&period=30`;
}
