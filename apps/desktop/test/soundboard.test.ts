import { describe, expect, it } from 'vitest';
import { decodeDataUrlToArrayBuffer } from '../src/webrtc/soundboard.js';

describe('Soundboard Custom Audio Data URL Decoding', () => {
  it('decodes base64 data:audio/mpeg payloads without fetch()', () => {
    const sampleUrl = 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAA==';
    const buf = decodeDataUrlToArrayBuffer(sampleUrl);
    const bytes = new Uint8Array(buf);
    // "ID3" header bytes
    expect(bytes[0]).toBe(0x49);
    expect(bytes[1]).toBe(0x44);
    expect(bytes[2]).toBe(0x33);
    expect(bytes.byteLength).toBe(16);
  });

  it('rejects non-audio or malformed data URLs', () => {
    expect(() => decodeDataUrlToArrayBuffer('data:text/plain;base64,SGVsbG8=')).toThrow();
    expect(() => decodeDataUrlToArrayBuffer('https://example.com/sound.mp3')).toThrow();
    expect(() => decodeDataUrlToArrayBuffer('data:audio/wav;base64,')).toThrow();
  });
});
