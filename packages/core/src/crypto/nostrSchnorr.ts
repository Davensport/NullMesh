const textEncoder = new TextEncoder();

// secp256k1 domain parameters
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

type Point = readonly [bigint, bigint] | null;

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

function mod(a: bigint, m: bigint): bigint {
  return ((a % m) + m) % m;
}

function powMod(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) !== 0n) {
      result = mod(result * b, m);
    }
    e >>= 1n;
    b = mod(b * b, m);
  }
  return result;
}

function invMod(a: bigint, m: bigint): bigint {
  return powMod(a, m - 2n, m);
}

function ptAdd(a: Point, b: Point): Point {
  if (!a) return b;
  if (!b) return a;
  const [x1, y1] = a;
  const [x2, y2] = b;
  if (x1 === x2) {
    if (y1 !== y2) return null;
    if (y1 === 0n) return null;
    const lam = mod(3n * x1 * x1 * invMod(2n * y1, P), P);
    const x3 = mod(lam * lam - 2n * x1, P);
    const y3 = mod(lam * (x1 - x3) - y1, P);
    return [x3, y3];
  }
  const lam = mod((y2 - y1) * invMod(x2 - x1, P), P);
  const x3 = mod(lam * lam - x1 - x2, P);
  const y3 = mod(lam * (x1 - x3) - y1, P);
  return [x3, y3];
}

function ptMul(k: bigint, pt: Point = [GX, GY]): Point {
  let r: Point = null;
  let add = pt;
  let scalar = k;
  while (scalar > 0n) {
    if ((scalar & 1n) !== 0n) {
      r = ptAdd(r, add);
    }
    add = ptAdd(add, add);
    scalar >>= 1n;
  }
  return r;
}

function liftX(x: bigint): Point {
  if (x >= P) return null;
  const ySq = mod(powMod(x, 3n, P) + 7n, P);
  const y = powMod(ySq, (P + 1n) / 4n, P);
  if (mod(y * y, P) !== ySq) {
    return null;
  }
  return [x, (y & 1n) === 0n ? y : P - y];
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bigIntToBytes32(n: bigint): Uint8Array {
  const hex = n.toString(16).padStart(64, '0');
  return hexToBytes(hex);
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  return BigInt('0x' + bytesToHex(bytes));
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const data = concatBytes(...parts);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(data));
  return new Uint8Array(digest);
}

async function taggedHash(tag: string, ...parts: Uint8Array[]): Promise<Uint8Array> {
  const tagDigest = await sha256(textEncoder.encode(tag));
  return sha256(tagDigest, tagDigest, ...parts);
}

/**
 * Derives the 32-byte x-only BIP-340 public key hex from a 32-byte secret key hex.
 */
export function getPublicKeyHex(secretKeyHex: string): string {
  const skBytes = hexToBytes(secretKeyHex);
  if (skBytes.byteLength !== 32) {
    throw new Error('Secret key must be 32 bytes');
  }
  const d0 = bytesToBigInt(skBytes);
  skBytes.fill(0);
  if (d0 <= 0n || d0 >= N) {
    throw new Error('Secret key out of secp256k1 range');
  }
  const pt = ptMul(d0);
  if (!pt) {
    throw new Error('Failed to derive public key');
  }
  return bytesToHex(bigIntToBytes32(pt[0]));
}

/**
 * Generates an ephemeral per-session Nostr secp256k1 keypair strictly in RAM.
 */
export function generateNostrKeypair(): { secretKeyHex: string; pubkeyHex: string } {
  const sk = new Uint8Array(32);
  let d = 0n;
  while (d <= 0n || d >= N) {
    globalThis.crypto.getRandomValues(sk);
    d = bytesToBigInt(sk);
  }
  const secretKeyHex = bytesToHex(sk);
  sk.fill(0);
  const pubkeyHex = getPublicKeyHex(secretKeyHex);
  return { secretKeyHex, pubkeyHex };
}

/**
 * Signs a 32-byte message hash hex using BIP-340 Schnorr.
 */
export async function signBip340Hex(
  msgHex32: string,
  secretKeyHex: string,
  auxRandHex32?: string
): Promise<string> {
  const msgBytes = hexToBytes(msgHex32);
  const skBytes = hexToBytes(secretKeyHex);
  if (msgBytes.byteLength !== 32 || skBytes.byteLength !== 32) {
    throw new Error('BIP-340 requires 32-byte message hash and 32-byte secret key');
  }

  let auxBytes: Uint8Array;
  if (auxRandHex32) {
    auxBytes = hexToBytes(auxRandHex32);
    if (auxBytes.byteLength !== 32) {
      throw new Error('BIP-340 aux randomness must be 32 bytes');
    }
  } else {
    auxBytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(auxBytes);
  }

  const d0 = bytesToBigInt(skBytes);
  skBytes.fill(0);
  if (d0 <= 0n || d0 >= N) {
    throw new Error('Secret key out of range');
  }

  const pubPt = ptMul(d0);
  if (!pubPt) {
    throw new Error('Invalid secret key point');
  }

  const d = (pubPt[1] & 1n) === 0n ? d0 : N - d0;
  const pubBytes = bigIntToBytes32(pubPt[0]);

  const auxHash = await taggedHash('BIP0340/aux', auxBytes);
  const t = d ^ bytesToBigInt(auxHash);
  const tBytes = bigIntToBytes32(t);

  const rand = await taggedHash('BIP0340/nonce', tBytes, pubBytes, msgBytes);
  const k0 = mod(bytesToBigInt(rand), N);
  if (k0 === 0n) {
    throw new Error('BIP-340 nonce generation failed (k0 == 0)');
  }

  const rPt = ptMul(k0);
  if (!rPt) {
    throw new Error('BIP-340 nonce point at infinity');
  }
  const k = (rPt[1] & 1n) === 0n ? k0 : N - k0;
  const rxBytes = bigIntToBytes32(rPt[0]);

  const eBytes = await taggedHash('BIP0340/challenge', rxBytes, pubBytes, msgBytes);
  const e = mod(bytesToBigInt(eBytes), N);
  const s = mod(k + e * d, N);

  return bytesToHex(concatBytes(rxBytes, bigIntToBytes32(s)));
}

/**
 * Verifies a BIP-340 Schnorr signature against a 32-byte message hash hex and x-only pubkey hex.
 */
export async function verifyBip340Hex(
  msgHex32: string,
  pubkeyHex: string,
  sigHex: string
): Promise<boolean> {
  try {
    const msgBytes = hexToBytes(msgHex32);
    const pubBytes = hexToBytes(pubkeyHex);
    const sigBytes = hexToBytes(sigHex);
    if (msgBytes.byteLength !== 32 || pubBytes.byteLength !== 32 || sigBytes.byteLength !== 64) {
      return false;
    }

    const rBytes = sigBytes.subarray(0, 32);
    const sBytes = sigBytes.subarray(32, 64);
    const r = bytesToBigInt(rBytes);
    const s = bytesToBigInt(sBytes);
    if (r >= P || s >= N) {
      return false;
    }

    const pubPt = liftX(bytesToBigInt(pubBytes));
    if (!pubPt) {
      return false;
    }

    const eBytes = await taggedHash('BIP0340/challenge', rBytes, pubBytes, msgBytes);
    const e = mod(bytesToBigInt(eBytes), N);

    const sG = ptMul(s);
    const negEP = ptMul(e, [pubPt[0], P - pubPt[1]]);
    const rPt = ptAdd(sG, negEP);
    if (!rPt || (rPt[1] & 1n) !== 0n || rPt[0] !== r) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Serializes, hashes, and BIP-340 signs a NIP-01 Nostr event.
 */
export async function createSignedNostrEvent(params: {
  secretKeyHex: string;
  pubkeyHex: string;
  kind: number;
  tags: string[][];
  content: string;
  createdAt?: number;
}): Promise<NostrEvent> {
  const created_at = params.createdAt ?? Math.floor(Date.now() / 1000);
  const serialized = JSON.stringify([
    0,
    params.pubkeyHex,
    created_at,
    params.kind,
    params.tags,
    params.content,
  ]);
  const idBytes = await sha256(textEncoder.encode(serialized));
  const id = bytesToHex(idBytes);
  const sig = await signBip340Hex(id, params.secretKeyHex);
  return {
    id,
    pubkey: params.pubkeyHex,
    created_at,
    kind: params.kind,
    tags: params.tags,
    content: params.content,
    sig,
  };
}
