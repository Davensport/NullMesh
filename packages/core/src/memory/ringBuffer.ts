import { ZeroizeBuffer, type WipeableStore } from './zeroize.js';

export const DEFAULT_CHAT_CAPACITY = 250;
export const MAX_CHAT_MESSAGE_BYTES = 4096;
export const MAX_CHAT_IMAGE_BYTES = 1_200_000;

export type ChatChannel = 'chat' | 'music';

export interface EphemeralChatSlot {
  id: string;
  senderId: string;
  senderName: string;
  timestampMs: number;
  system: boolean;
  channel: ChatChannel;
  payload: ZeroizeBuffer;
  imagePayload?: ZeroizeBuffer;
  fileTransferId?: string;
}

export interface EphemeralChatView {
  id: string;
  senderId: string;
  senderName: string;
  timestampMs: number;
  system: boolean;
  channel: ChatChannel;
  text: string;
  byteLength: number;
  imageDataUrl?: string;
  fileTransferId?: string;
}

export interface AppendMessageInput {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestampMs?: number;
  system?: boolean;
  channel?: ChatChannel;
  imageDataUrl?: string;
  fileTransferId?: string;
}

/**
 * Bounded RAM-only ring buffer for ephemeral chat messages.
 *
 * Message bodies are stored in `ZeroizeBuffer` instances rather than retained
 * string objects. Evicted slots and wiped sessions explicitly zero their buffers.
 */
export class EphemeralChatStore implements WipeableStore {
  readonly capacity: number;
  private readonly slots: Array<EphemeralChatSlot | null>;
  private head = 0; // index of oldest element
  private count = 0;
  private evictedCount = 0;

  constructor(capacity = DEFAULT_CHAT_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`Invalid ring buffer capacity: ${capacity}`);
    }
    this.capacity = capacity;
    this.slots = new Array<EphemeralChatSlot | null>(capacity).fill(null);
  }

  get size(): number {
    return this.count;
  }

  get totalEvicted(): number {
    return this.evictedCount;
  }

  push(input: AppendMessageInput): EphemeralChatView {
    const buf = ZeroizeBuffer.fromUtf8(input.text);
    if (buf.byteLength > MAX_CHAT_MESSAGE_BYTES) {
      buf.zeroize();
      throw new RangeError(
        `Chat message exceeds ${MAX_CHAT_MESSAGE_BYTES} bytes (${buf.byteLength} bytes)`
      );
    }

    let imagePayload: ZeroizeBuffer | undefined;
    if (input.imageDataUrl !== undefined) {
      if (!input.imageDataUrl.startsWith('data:image/')) {
        buf.zeroize();
        throw new RangeError('Chat image must be a data:image/ URL');
      }
      imagePayload = ZeroizeBuffer.fromUtf8(input.imageDataUrl);
      if (imagePayload.byteLength > MAX_CHAT_IMAGE_BYTES) {
        imagePayload.zeroize();
        buf.zeroize();
        throw new RangeError(
          `Chat image exceeds ${MAX_CHAT_IMAGE_BYTES} bytes (${imagePayload.byteLength} bytes)`
        );
      }
    }

    const slot: EphemeralChatSlot = {
      id: input.id,
      senderId: input.senderId,
      senderName: input.senderName,
      timestampMs: input.timestampMs ?? Date.now(),
      system: input.system ?? false,
      channel: input.channel ?? 'chat',
      payload: buf,
      ...(imagePayload ? { imagePayload } : {}),
      ...(input.fileTransferId ? { fileTransferId: input.fileTransferId } : {}),
    };

    const writeIndex = (this.head + this.count) % this.capacity;
    const existing = this.slots[writeIndex];
    if (existing !== null && existing !== undefined) {
      // Explicitly zeroize evicted slot payload before overwriting
      existing.payload.zeroize();
      existing.imagePayload?.zeroize();
    }

    this.slots[writeIndex] = slot;

    if (this.count < this.capacity) {
      this.count++;
    } else {
      this.head = (this.head + 1) % this.capacity;
      this.evictedCount++;
    }

    return {
      id: slot.id,
      senderId: slot.senderId,
      senderName: slot.senderName,
      timestampMs: slot.timestampMs,
      system: slot.system,
      channel: slot.channel,
      text: input.text,
      byteLength: buf.byteLength + (imagePayload?.byteLength ?? 0),
      ...(input.imageDataUrl !== undefined ? { imageDataUrl: input.imageDataUrl } : {}),
      ...(slot.fileTransferId !== undefined ? { fileTransferId: slot.fileTransferId } : {}),
    };
  }

  listMessages(): EphemeralChatView[] {
    const result: EphemeralChatView[] = [];
    for (let i = 0; i < this.count; i++) {
      const idx = (this.head + i) % this.capacity;
      const slot = this.slots[idx];
      if (!slot || slot.payload.isZeroed()) continue;
      const hasImage = Boolean(slot.imagePayload && !slot.imagePayload.isZeroed());
      result.push({
        id: slot.id,
        senderId: slot.senderId,
        senderName: slot.senderName,
        timestampMs: slot.timestampMs,
        system: slot.system,
        channel: slot.channel,
        text: slot.payload.toUtf8(),
        byteLength: slot.payload.byteLength + (hasImage ? slot.imagePayload!.byteLength : 0),
        ...(hasImage ? { imageDataUrl: slot.imagePayload!.toUtf8() } : {}),
        ...(slot.fileTransferId !== undefined ? { fileTransferId: slot.fileTransferId } : {}),
      });
    }
    return result;
  }

  /**
   * Inspects internal slot buffer references (primarily for memory-wipe tests).
   */
  getActiveBuffers(): ZeroizeBuffer[] {
    const out: ZeroizeBuffer[] = [];
    for (let i = 0; i < this.count; i++) {
      const idx = (this.head + i) % this.capacity;
      const slot = this.slots[idx];
      if (slot) {
        out.push(slot.payload);
        if (slot.imagePayload) {
          out.push(slot.imagePayload);
        }
      }
    }
    return out;
  }

  /**
   * Builds a one-off export payload strictly in memory without performing any
   * disk I/O. Only called when the user explicitly triggers a manual export.
   */
  serializeForOneOffExport(roomLabel: string, format: 'txt' | 'json' = 'txt'): string {
    const messages = this.listMessages();
    if (format === 'json') {
      return JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          room: roomLabel,
          note: 'One-off manual export from NullMesh RAM ring buffer. Not stored by NullMesh.',
          messages,
        },
        null,
        2
      );
    }

    const lines = [
      `NullMesh One-Off Ephemeral Transcript Export`,
      `Room: ${roomLabel}`,
      `Exported: ${new Date().toISOString()}`,
      `Messages in RAM: ${messages.length} / ${this.capacity}`,
      `------------------------------------------------------------`,
    ];
    for (const msg of messages) {
      const time = new Date(msg.timestampMs).toISOString();
      const prefix = msg.system ? '[SYSTEM]' : msg.senderName;
      const imgSuffix = msg.imageDataUrl ? (msg.text ? ' [image]' : '[image]') : '';
      lines.push(`[${time}] ${prefix}: ${msg.text}${imgSuffix}`);
    }
    return lines.join('\n') + '\n';
  }

  wipe(): number {
    let bytesWiped = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot) {
        bytesWiped += slot.payload.zeroize();
        if (slot.imagePayload) {
          bytesWiped += slot.imagePayload.zeroize();
        }
        this.slots[i] = null;
      }
    }
    this.head = 0;
    this.count = 0;
    return bytesWiped;
  }
}
