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
    if (msg.makeActive === false && engine.hasEpoch(msg.epoch)) {
      msg.keyBytes.fill(0);
      msg.baseSalt.fill(0);
      return;
    }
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
  const headerLen = 0;
  const scopedSenderId =
    options.mode === 'encrypt'
      ? `${options.localPeerId}:${options.kind}`
      : `${options.peerId}:${options.kind}`;
  let reportedErrCount = 0;
  let encDelta = 0;
  let decDelta = 0;

  const flushCounts = () => {
    if (encDelta + decDelta >= 50) {
      self.postMessage({ type: 'sframe-counts', encDelta, decDelta });
      encDelta = 0;
      decDelta = 0;
    }
  };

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
          const encrypted = await engine.encryptFrame(bytes, scopedSenderId, headerLen);
          const outBuf = new ArrayBuffer(encrypted.byteLength);
          new Uint8Array(outBuf).set(encrypted);
          frame.data = outBuf;
          encDelta++;
          flushCounts();
          controller.enqueue(frame);
        } catch (err) {
          if (reportedErrCount < 10) {
            reportedErrCount++;
            self.postMessage({
              type: 'sframe-error',
              mode: options.mode,
              kind: options.kind,
              peerId: options.peerId,
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
      } else {
        try {
          const { frame: plain } = await engine.decryptFrame(bytes, scopedSenderId, headerLen);
          const outBuf = new ArrayBuffer(plain.byteLength);
          new Uint8Array(outBuf).set(plain);
          plain.fill(0);
          frame.data = outBuf;
          decDelta++;
          flushCounts();
          controller.enqueue(frame);
        } catch (err) {
          if (reportedErrCount < 10) {
            reportedErrCount++;
            self.postMessage({
              type: 'sframe-error',
              mode: options.mode,
              kind: options.kind,
              peerId: options.peerId,
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    },
  });

  void readable.pipeThrough(transformStream).pipeTo(writable).catch(() => {
    // Stream closed on track teardown
  });
};
