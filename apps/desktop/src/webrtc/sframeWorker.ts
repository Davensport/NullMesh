/// <reference lib="webworker" />
import {
  SFrameCryptoEngine,
  decryptVideoFrame,
  encryptVideoFrame,
} from '@nullmesh/core';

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
    }
  | {
      type: 'encoded-streams';
      readable: ReadableStream<{ data: ArrayBuffer }>;
      writable: WritableStream<{ data: ArrayBuffer }>;
      mode: 'encrypt' | 'decrypt';
      kind: 'audio' | 'video';
      peerId: string;
      localPeerId: string;
    };

interface TransformOptions {
  mode: 'encrypt' | 'decrypt';
  kind: 'audio' | 'video';
  peerId: string;
  localPeerId: string;
}

const engine = new SFrameCryptoEngine();
let keyQueue: Promise<void> = Promise.resolve();
let nextTransformId = 0;

self.addEventListener('message', (event: MessageEvent<SFrameWorkerCommand>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'set-key') {
    keyQueue = keyQueue
      .then(async () => {
        if (msg.makeActive === false && engine.hasEpoch(msg.epoch)) {
          return;
        }
        await engine.setEpochKey(msg.epoch, msg.keyBytes, msg.baseSalt, msg.makeActive ?? true);
      })
      .catch(() => {})
      .finally(() => {
        msg.keyBytes.fill(0);
        msg.baseSalt.fill(0);
      });
    return;
  }

  if (msg.type === 'rotate-key') {
    keyQueue = keyQueue
      .then(async () => {
        await engine.rotateEpoch(msg.epoch, msg.keyBytes, msg.baseSalt, true);
      })
      .catch(() => {})
      .finally(() => {
        msg.keyBytes.fill(0);
        msg.baseSalt.fill(0);
      });
    return;
  }

  if (msg.type === 'wipe') {
    keyQueue = keyQueue
      .then(() => {
        engine.destroy();
      })
      .catch(() => {});
    return;
  }

  if (msg.type === 'encoded-streams') {
    pipeEncodedFrames(msg.readable, msg.writable, {
      mode: msg.mode,
      kind: msg.kind,
      peerId: msg.peerId,
      localPeerId: msg.localPeerId,
    });
  }
});

function toFrameBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function pipeEncodedFrames(
  readable: ReadableStream<{ data: ArrayBuffer }>,
  writable: WritableStream<{ data: ArrayBuffer }>,
  options: TransformOptions
): void {
  const headerLen = 0;
  const scopedSenderId =
    options.mode === 'encrypt'
      ? `${options.localPeerId}:${options.kind}`
      : `${options.peerId}:${options.kind}`;
  const replayScope =
    options.mode === 'decrypt' ? `${scopedSenderId}:rx-${++nextTransformId}` : scopedSenderId;
  let reportedErrCount = 0;
  let encDelta = 0;
  let decDelta = 0;
  let encErrDelta = 0;
  let decErrDelta = 0;

  self.postMessage({
    type: 'sframe-attached',
    mode: options.mode,
    kind: options.kind,
    peerId: options.peerId,
  });

  const flushCounts = () => {
    if (encDelta + decDelta + encErrDelta + decErrDelta >= 50) {
      self.postMessage({ type: 'sframe-counts', encDelta, decDelta, encErrDelta, decErrDelta });
      encDelta = 0;
      decDelta = 0;
      encErrDelta = 0;
      decErrDelta = 0;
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
          await keyQueue;
        }
        if (!engine.hasEpoch(engine.currentEpoch)) {
          // Drop unencrypted frame until epoch key is installed (strict E2EE)
          return;
        }
        try {
          const encrypted =
            options.kind === 'video'
              ? await encryptVideoFrame(engine, bytes, scopedSenderId)
              : await engine.encryptFrame(bytes, scopedSenderId, headerLen);
          frame.data = toFrameBuffer(encrypted);
          encDelta++;
          flushCounts();
          controller.enqueue(frame);
        } catch (err) {
          encErrDelta++;
          flushCounts();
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
        if (!engine.hasEpoch(engine.currentEpoch)) {
          await keyQueue;
        }
        try {
          const plain =
            options.kind === 'video'
              ? await decryptVideoFrame(engine, bytes, scopedSenderId, replayScope)
              : (await engine.decryptFrame(bytes, scopedSenderId, headerLen, replayScope)).frame;
          frame.data = toFrameBuffer(plain);
          decDelta++;
          flushCounts();
          controller.enqueue(frame);
        } catch (err) {
          decErrDelta++;
          flushCounts();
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
}

// Handle RTCRtpScriptTransform events from Chromium's WebRTC media worker
const handleRtcTransform = (event: unknown) => {
  const ev = event as {
    transformer: {
      readable: ReadableStream<{ data: ArrayBuffer }>;
      writable: WritableStream<{ data: ArrayBuffer }>;
      options: TransformOptions;
    };
  };
  const { readable, writable, options } = ev.transformer;
  pipeEncodedFrames(readable, writable, options);
};

self.addEventListener('rtctransform', handleRtcTransform as EventListener);
