import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NOSTR_RELAYS,
  GUEST_PASS_URI_PREFIX,
  RELAY_TAG_WINDOW_SEC,
  buildOtpAuthUri,
  computeTotpCode,
  createPermanentGuestPassUri,
  createSignedNostrEvent,
  deriveGuestSignalingKeyBytes,
  deriveRelaySubscriptionTags,
  deriveRotatingRelayTag,
  deriveSecretFromPassphrase,
  generateNostrKeypair,
  generateStrongPassphrase,
  generateTotpSecretBase32,
  getPublicKeyHex,
  isGuestPassUri,
  parsePermanentGuestPassUri,
  signBip340Hex,
  toBase64Url,
  verifyBip340Hex,
  verifyGuestPassMac,
  verifyTotpCode,
} from '../src/index.js';

describe('RFC 6238 TOTP Authenticator', () => {
  // Official RFC 6238 SHA-1 ASCII secret "12345678901234567890" -> Base32
  const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

  it('matches official RFC 6238 SHA-1 test vectors (6 digits)', async () => {
    expect(await computeTotpCode(rfcSecret, 59_000)).toBe('287082');
    expect(await computeTotpCode(rfcSecret, 1_111_111_109_000)).toBe('081804');
  });

  it('accepts +/- 1 step clock skew and rejects out-of-window or bad codes', async () => {
    const now = 1_700_000_000_000;
    const prevCode = await computeTotpCode(rfcSecret, now - 30_000);
    const currCode = await computeTotpCode(rfcSecret, now);
    const nextCode = await computeTotpCode(rfcSecret, now + 30_000);
    const oldCode = await computeTotpCode(rfcSecret, now - 90_000);

    expect(await verifyTotpCode(rfcSecret, prevCode, now)).toBe(true);
    expect(await verifyTotpCode(rfcSecret, currCode, now)).toBe(true);
    expect(await verifyTotpCode(rfcSecret, nextCode, now)).toBe(true);
    expect(await verifyTotpCode(rfcSecret, oldCode, now)).toBe(false);
    expect(await verifyTotpCode(rfcSecret, 'abc123', now)).toBe(false);
  });

  it('builds valid otpauth URIs with normalized Base32 secret', () => {
    const generated = generateTotpSecretBase32();
    expect(generated.length).toBe(32);
    const uri = buildOtpAuthUri('Squad HQ', generated);
    expect(uri.startsWith('otpauth://totp/NullMesh:Squad%20HQ?')).toBe(true);
    expect(uri).toContain(`secret=${generated}`);
    expect(uri).toContain('issuer=NullMesh');
    expect(uri).toContain('digits=6');
    expect(uri).toContain('period=30');
  });
});

describe('Permanent Passphrase Room KDF & Rotating Dead-Drop Tags', () => {
  it('derives deterministic 256-bit secret from passphrase + optional TOTP secret', async () => {
    const a = await deriveSecretFromPassphrase('amber-falcon-quartz-drift');
    const b = await deriveSecretFromPassphrase('amber-falcon-quartz-drift');
    const c = await deriveSecretFromPassphrase('amber-falcon-quartz-other');
    const withTotp = await deriveSecretFromPassphrase(
      'amber-falcon-quartz-drift',
      'JBSWY3DPEHPK3PXP'
    );

    expect(a.byteLength).toBe(32);
    expect(a.toBase64Url()).toBe(b.toBase64Url());
    expect(a.toBase64Url()).not.toBe(c.toBase64Url());
    expect(a.toBase64Url()).not.toBe(withTotp.toBase64Url());

    a.zeroize();
    b.zeroize();
    c.zeroize();
    withTotp.zeroize();
  });

  it('rejects passphrases shorter than 6 characters', async () => {
    await expect(deriveSecretFromPassphrase('short')).rejects.toThrow();
  });

  it('derives rotating 15-minute dead-drop tags across [prev, current, next]', async () => {
    const secret = await deriveSecretFromPassphrase('cobalt-lynx-4829-quartz');
    const baseMs = RELAY_TAG_WINDOW_SEC * 1000 * 100;
    const tag0 = await deriveRotatingRelayTag(secret, 100);
    const tag1 = await deriveRotatingRelayTag(secret, 101);
    const sub = await deriveRelaySubscriptionTags(secret, baseMs);

    expect(tag0).toMatch(/^[a-f0-9]{32}$/);
    expect(tag0).not.toBe(tag1);
    expect(sub.slotIndex).toBe(100);
    expect(sub.currentTag).toBe(tag0);
    expect(sub.tags[1]).toBe(tag0);
    expect(sub.tags[2]).toBe(tag1);
    expect(DEFAULT_NOSTR_RELAYS.length).toBeGreaterThanOrEqual(3);

    secret.zeroize();
  });

  it('generates distinct high-entropy passphrases', () => {
    const p1 = generateStrongPassphrase();
    const p2 = generateStrongPassphrase();
    expect(p1.length).toBeGreaterThanOrEqual(16);
    expect(p1).not.toBe(p2);
  });
});

describe('BIP-340 Schnorr & NIP-01 Nostr Event Signing', () => {
  it('passes official BIP-340 test vector #0', async () => {
    const secretKey = '0000000000000000000000000000000000000000000000000000000000000003';
    const expectedPub = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
    const msg = '0000000000000000000000000000000000000000000000000000000000000000';
    const aux = '0000000000000000000000000000000000000000000000000000000000000000';
    const expectedSig =
      'e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca8215' +
      '25f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0';

    expect(getPublicKeyHex(secretKey)).toBe(expectedPub);
    const sig = await signBip340Hex(msg, secretKey, aux);
    expect(sig).toBe(expectedSig);
    expect(await verifyBip340Hex(msg, expectedPub, sig)).toBe(true);
    expect(
      await verifyBip340Hex(
        '0000000000000000000000000000000000000000000000000000000000000001',
        expectedPub,
        sig
      )
    ).toBe(false);
  });

  it('creates verifiable signed ephemeral Nostr events', async () => {
    const kp = generateNostrKeypair();
    const ev = await createSignedNostrEvent({
      secretKeyHex: kp.secretKeyHex,
      pubkeyHex: kp.pubkeyHex,
      kind: 25050,
      tags: [['t', 'abcd1234abcd1234abcd1234abcd1234']],
      content: '{"iv":"aa","ciphertext":"bb","seq":1}',
    });

    expect(ev.kind).toBe(25050);
    expect(ev.pubkey).toBe(kp.pubkeyHex);
    expect(ev.id).toMatch(/^[a-f0-9]{64}$/);
    expect(ev.sig).toMatch(/^[a-f0-9]{128}$/);
    expect(await verifyBip340Hex(ev.id, ev.pubkey, ev.sig)).toBe(true);
  });
});

describe('1-Time Permanent Room Guest Pass', () => {
  it('mints and verifies a 1-time guest pass without leaking the permanent secret or passphrase', async () => {
    const passphrase = 'amber-falcon-quartz-drift';
    const roomSecret = await deriveSecretFromPassphrase(passphrase, 'JBSWY3DPEHPK3PXP');
    const nowMs = 1_750_000_000_000;

    const { uri, pass } = await createPermanentGuestPassUri({
      roomSecret,
      roomName: 'Toxic',
      ttlMs: 15 * 60_000,
      nowMs,
    });

    expect(uri.startsWith(GUEST_PASS_URI_PREFIX)).toBe(true);
    expect(isGuestPassUri(uri)).toBe(true);
    expect(uri).not.toContain(passphrase);
    expect(uri).not.toContain(roomSecret.toBase64Url());

    const parsed = parsePermanentGuestPassUri(uri);
    expect(parsed).toEqual(pass);
    expect(parsed.n).toBe('Toxic');
    expect(parsed.exp).toBe(nowMs + 15 * 60_000);
    expect(await verifyGuestPassMac(roomSecret, parsed.id, parsed.exp, parsed.mac)).toBe(true);

    // Derive guest signaling key from roomSecret matches parsed.sk
    const expectedSk = await deriveGuestSignalingKeyBytes(roomSecret, parsed.id, parsed.exp);
    expect(toBase64Url(expectedSk)).toBe(parsed.sk);
    expectedSk.fill(0);

    // Tampering with expiry or pass id must fail MAC verification
    expect(await verifyGuestPassMac(roomSecret, parsed.id, parsed.exp + 1, parsed.mac)).toBe(false);
    expect(await verifyGuestPassMac(roomSecret, '0000000000000000', parsed.exp, parsed.mac)).toBe(
      false
    );

    roomSecret.zeroize();
  });
});
