import type { NullMeshDesktopAPI } from '../electron/preload.js';

declare global {
  interface Window {
    nullmeshAPI?: NullMeshDesktopAPI;
  }

  interface RTCEncodedAudioFrame {
    data: ArrayBuffer;
    timestamp: number;
    getMetadata(): { synchronizationSource?: number };
  }

  interface RTCEncodedVideoFrame {
    data: ArrayBuffer;
    timestamp: number;
    type: 'key' | 'delta' | 'empty';
    getMetadata(): { synchronizationSource?: number };
  }

  interface RTCTransformEvent extends Event {
    readonly transformer: {
      readable: ReadableStream<RTCEncodedAudioFrame | RTCEncodedVideoFrame>;
      writable: WritableStream<RTCEncodedAudioFrame | RTCEncodedVideoFrame>;
      options: {
        mode: 'encrypt' | 'decrypt';
        kind: 'audio' | 'video';
        peerId: string;
        localPeerId: string;
      };
    };
  }

  interface RTCRtpSender {
    transform?: unknown;
    createEncodedStreams?: () => {
      readable: ReadableStream<RTCEncodedAudioFrame | RTCEncodedVideoFrame>;
      writable: WritableStream<RTCEncodedAudioFrame | RTCEncodedVideoFrame>;
    };
  }

  interface RTCRtpReceiver {
    transform?: unknown;
    createEncodedStreams?: () => {
      readable: ReadableStream<RTCEncodedAudioFrame | RTCEncodedVideoFrame>;
      writable: WritableStream<RTCEncodedAudioFrame | RTCEncodedVideoFrame>;
    };
  }

  var RTCRtpScriptTransform:
    | {
        new (
          worker: Worker,
          options?: Record<string, unknown>,
          transfer?: Transferable[]
        ): unknown;
      }
    | undefined;
}

export {};
