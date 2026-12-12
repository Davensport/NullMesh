import type { WipeableStore } from './zeroize.js';

export type DiagnosticLogCategory =
  | 'lifecycle'
  | 'signaling'
  | 'webrtc'
  | 'sframe'
  | 'audio'
  | 'media'
  | 'stats'
  | 'error';

export interface DiagnosticLogEntry {
  seq: number;
  ts: string;
  category: DiagnosticLogCategory;
  message: string;
  data?: Record<string, unknown>;
}

/**
 * Strict RAM-only ring buffer for diagnostic events (signaling, WebRTC SDP/ICE,
 * SFrame counters, audio device/track state, and RTP stats). Never writes to disk
 * unless explicitly exported by the user, and wipes cleanly on Panic Wipe.
 */
export class DiagnosticLogStore implements WipeableStore {
  readonly capacity: number;
  private entries: DiagnosticLogEntry[] = [];
  private nextSeq = 1;

  constructor(capacity = 2000) {
    if (!Number.isInteger(capacity) || capacity < 50) {
      throw new RangeError('DiagnosticLogStore capacity must be >= 50');
    }
    this.capacity = capacity;
  }

  get count(): number {
    return this.entries.length;
  }

  log(
    category: DiagnosticLogCategory,
    message: string,
    data?: Record<string, unknown>
  ): DiagnosticLogEntry {
    const entry: DiagnosticLogEntry = {
      seq: this.nextSeq++,
      ts: new Date().toISOString(),
      category,
      message,
      ...(data !== undefined ? { data } : {}),
    };
    if (this.entries.length >= this.capacity) {
      this.entries.shift();
    }
    this.entries.push(entry);
    return entry;
  }

  list(): DiagnosticLogEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  clear(): void {
    this.entries = [];
  }

  wipe(): number {
    let approxBytes = 0;
    for (const entry of this.entries) {
      approxBytes += entry.ts.length + entry.category.length + entry.message.length;
      if (entry.data) {
        approxBytes += JSON.stringify(entry.data).length;
        for (const key of Object.keys(entry.data)) {
          delete entry.data[key];
        }
      }
      entry.ts = '';
      entry.message = '';
      entry.data = undefined;
    }
    this.entries.length = 0;
    this.nextSeq = 1;
    return approxBytes;
  }

  serializeText(headerMeta?: Record<string, unknown>): string {
    const lines: string[] = [
      '=== NullMesh Zero-Trace Diagnostic Log (RAM-Only Export) ===',
      `ExportedAt: ${new Date().toISOString()}`,
      `Entries: ${this.entries.length} / ${this.capacity}`,
    ];
    if (headerMeta) {
      lines.push(`Snapshot: ${JSON.stringify(headerMeta, null, 2)}`);
    }
    lines.push('--- Events ---');
    for (const entry of this.entries) {
      const suffix = entry.data ? ` | ${JSON.stringify(entry.data)}` : '';
      lines.push(
        `#${entry.seq} [${entry.ts}] [${entry.category.toUpperCase()}] ${entry.message}${suffix}`
      );
    }
    lines.push('=== End of NullMesh Diagnostic Log ===');
    return lines.join('\n');
  }
}
