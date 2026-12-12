/// <reference lib="webworker" />
import { SFrameCryptoEngine } from '@nullmesh/core';

export type SFrameWorkerCommand =
  | {
      type: 'set-key';
      epoch: number;
      keyBytes: Uint8Array;
      baseSalt: Uint8Array;
      makeActive?: boolean;
    }
  | {
      type: 'rotate-key';
      epoch: number;
      keyBytes: Uint8Array;
      baseSalt: Uint8Array;
    }
  | {
      type: 'wipe';
    };

interface TransformOptions {
  mode: 'encrypt' | 'decrypt';
  kind: 'audio' | 'video';
  peerId: string;
  localPeerId: string;
}

const engine = new SFrameCryptoEngine();

self.addEventListener('message', (event: MessageEvent<SFrameWorkerCommand>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'set-key') {
    void engine
      .setEpochKey(msg.epoch, msg.keyBytes, msg.baseSalt, msg.makeActive ?? true)
      .then(() => {
        msg.keyBytes.fill(0);
        msg.baseSalt.fill(0);
      });
    return;
  }

  if (msg.type === 'rotate-key') {
    void engine
      .rotateEpoch(msg.epoch, msg.keyBytes, msg.baseSalt, true)
      .then(() => {
        msg.keyBytes.fill(0);
        msg.baseSalt.fill(0);
      });
    return;
  }

  if (msg.type === 'wipe') {
    engine.destroy();
  }
});

// Handle RTCRtpScriptTransform events from Chromium's WebRTC media worker
(self as unknown as { onrtctransform?: (ev: unknown) => void }).onrtctransform = (
  event: unknown
) => {
  const ev = event as {
    transformer: {
      readable: ReadableStream<{ data: ArrayBuffer }>;
      writable: WritableStream<{ data: ArrayBuffer }>;
      options: TransformOptions;
    };
  };
  const { readable, writable, options } = ev.transformer;
  const headerLen = options.kind === 'audio' ? 1 : 0;

  const transformStream = new TransformStream<{ data: ArrayBuffer }, { data: ArrayBuffer }>({
    async transform(frame, controller) {
      const bytes = new Uint8Array(frame.data);
      if (bytes.byteLength === 0) {
        controller.enqueue(frame);
        return;
      }

      if (options.mode === 'encrypt') {
        if (!engine.hasEpoch(engine.currentEpoch)) {
          // Drop unencrypted frame until epoch key is installed (strict E2EE)
          return;
        }
        try {
          const effHdr = bytes.byteLength > headerLen ? headerLen : 0;
          const encrypted = await engine.encryptFrame(bytes, options.localPeerId, effHdr);
          const outBuf = new ArrayBuffer(encrypted.byteLength);
          new Uint8Array(outBuf).set(encrypted);
          frame.data = outBuf;
          controller.enqueue(frame);
        } catch {
          // Drop failed frame rather than leaking plaintext
        }
      } else {
        try {
          const effHdr = headerLen;
          const { frame: plain } = await engine.decryptFrame(bytes, options.peerId, effHdr);
          const outBuf = new ArrayBuffer(plain.byteLength);
          new Uint8Array(outBuf).set(plain);
          plain.fill(0);
          frame.data = outBuf;
          controller.enqueue(frame);
        } catch {
          // Drop unauthenticated or replayed frames silently
        }
      }
    },
  });

  void readable.pipeThrough(transformStream).pipeTo(writable).catch(() => {
    // Stream closed on track teardown
  });
};
