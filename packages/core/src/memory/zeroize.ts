/**
 * Zero-trace RAM buffer & Panic Wipe registry.
 *
 * Uses strictly standard Web APIs (`crypto.getRandomValues`, `TextEncoder`,
 * `TextDecoder`) with zero filesystem or Node-only dependencies so it executes
 * identically in Node, Electron workers, and browser contexts.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(encoded: string): Uint8Array {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export class ZeroizeBuffer {
  private buf: Uint8Array | null;
  private readonly initialLength: number;
  private zeroed = false;

  private constructor(ownedBuffer: Uint8Array) {
    this.buf = ownedBuffer;
    this.initialLength = ownedBuffer.byteLength;
  }

  static alloc(size: number): ZeroizeBuffer {
    if (!Number.isInteger(size) || size < 0) {
      throw new RangeError(`Invalid ZeroizeBuffer size: ${size}`);
    }
    return new ZeroizeBuffer(new Uint8Array(size));
  }

  static random(size: number): ZeroizeBuffer {
    if (!Number.isInteger(size) || size < 0) {
      throw new RangeError(`Invalid ZeroizeBuffer random size: ${size}`);
    }
    const bytes = new Uint8Array(size);
    if (size > 0) {
      globalThis.crypto.getRandomValues(bytes);
    }
    return new ZeroizeBuffer(bytes);
  }

  /**
   * Copies input bytes into an owned buffer. Does not retain caller's reference.
   */
  static fromBytes(bytes: Uint8Array): ZeroizeBuffer {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new ZeroizeBuffer(copy);
  }

  static fromUtf8(text: string): ZeroizeBuffer {
    const encoded = textEncoder.encode(text);
    const copy = new Uint8Array(encoded.byteLength);
    copy.set(encoded);
    // Wipe temporary encoded view when distinct
    encoded.fill(0);
    return new ZeroizeBuffer(copy);
  }

  get byteLength(): number {
    return this.initialLength;
  }

  isZeroed(): boolean {
    return this.zeroed;
  }

  /**
   * Returns a live Uint8Array view of the secret buffer.
   * Throws if the buffer has already been zeroized.
   */
  view(): Uint8Array {
    if (this.zeroed || this.buf === null) {
      throw new Error('ZeroizeBuffer has been wiped');
    }
    return this.buf;
  }

  toUtf8(): string {
    return textDecoder.decode(this.view());
  }

  toBase64Url(): string {
    return toBase64Url(this.view());
  }

  /**
   * Two-pass memory scrub:
   * 1) Overwrite with CSPRNG bytes to defeat deterministic pattern retention.
   * 2) Overwrite with 0x00 and verify every byte is zeroed before dropping reference.
   */
  zeroize(): number {
    if (this.zeroed || this.buf === null) {
      return 0;
    }
    const len = this.buf.byteLength;
    if (len > 0) {
      // crypto.getRandomValues has a 65536-byte per-call quota
      const chunk = 65536;
      for (let offset = 0; offset < len; offset += chunk) {
        const end = Math.min(offset + chunk, len);
        globalThis.crypto.getRandomValues(this.buf.subarray(offset, end));
      }
      this.buf.fill(0);
      for (let i = 0; i < len; i++) {
        if (this.buf[i] !== 0) {
          this.buf[i] = 0;
        }
      }
    }
    this.buf = null;
    this.zeroed = true;
    return len;
  }
}

export interface WipeableStore {
  wipe(): number;
}

export interface CloseableResource {
  close(): void;
}

export interface PanicWipeReport {
  buffersZeroed: number;
  bytesWiped: number;
  storesWiped: number;
  connectionsDropped: number;
  hooksExecuted: number;
  durationMs: number;
}

/**
 * Tracks all ephemeral RAM secrets, stores, sockets, and teardown hooks so a
 * single Panic Wipe call scrubs everything deterministically.
 */
export class PanicWipeRegistry {
  private readonly buffers = new Set<ZeroizeBuffer>();
  private readonly stores = new Set<WipeableStore>();
  private readonly connections = new Set<CloseableResource>();
  private readonly hooks = new Set<() => void>();

  registerBuffer(buf: ZeroizeBuffer): ZeroizeBuffer {
    if (!buf.isZeroed()) {
      this.buffers.add(buf);
    }
    return buf;
  }

  unregisterBuffer(buf: ZeroizeBuffer): void {
    this.buffers.delete(buf);
  }

  registerStore(store: WipeableStore): void {
    this.stores.add(store);
  }

  registerConnection(conn: CloseableResource): void {
    this.connections.add(conn);
  }

  unregisterConnection(conn: CloseableResource): void {
    this.connections.delete(conn);
  }

  registerHook(hook: () => void): void {
    this.hooks.add(hook);
  }

  /**
   * Synchronously scrubs all buffers & stores, drops all active connections,
   * and executes teardown hooks. Individual errors never abort the wipe.
   */
  panicWipe(): PanicWipeReport {
    const started = performance.now();
    let buffersZeroed = 0;
    let bytesWiped = 0;
    let storesWiped = 0;
    let connectionsDropped = 0;
    let hooksExecuted = 0;

    for (const conn of this.connections) {
      try {
        conn.close();
      } catch {
        // Ignore close errors during panic teardown
      }
      connectionsDropped++;
    }
    this.connections.clear();

    for (const store of this.stores) {
      try {
        bytesWiped += store.wipe();
      } catch {
        // Ignore store wipe errors
      }
      storesWiped++;
    }
    this.stores.clear();

    for (const buf of this.buffers) {
      if (!buf.isZeroed()) {
        bytesWiped += buf.zeroize();
        buffersZeroed++;
      }
    }
    this.buffers.clear();

    for (const hook of this.hooks) {
      try {
        hook();
      } catch {
        // Ignore hook errors
      }
      hooksExecuted++;
    }
    this.hooks.clear();

    return {
      buffersZeroed,
      bytesWiped,
      storesWiped,
      connectionsDropped,
      hooksExecuted,
      durationMs: Math.max(0, performance.now() - started),
    };
  }
}
