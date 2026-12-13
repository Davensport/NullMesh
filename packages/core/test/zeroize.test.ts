import { describe, expect, it } from 'vitest';
import {
  DiagnosticLogStore,
  EphemeralChatStore,
  PanicWipeRegistry,
  ZeroizeBuffer,
} from '@nullmesh/core';

describe('ZeroizeBuffer & EphemeralChatStore & PanicWipeRegistry', () => {
  it('allocates, reads, and two-pass zeroes raw secret buffers', () => {
    const buf = ZeroizeBuffer.fromUtf8('super-secret-room-key-material');
    const rawView = buf.view();
    expect(buf.isZeroed()).toBe(false);
    expect(buf.toUtf8()).toBe('super-secret-room-key-material');
    expect(rawView.some((b) => b !== 0)).toBe(true);

    const wipedBytes = buf.zeroize();
    expect(wipedBytes).toBeGreaterThan(0);
    expect(buf.isZeroed()).toBe(true);
    // Underlying typed array view held by caller must also be zeroed
    expect(rawView.every((b) => b === 0)).toBe(true);
    expect(() => buf.view()).toThrow(/wiped/i);
  });

  it('evicts oldest ring buffer entries and zeroes evicted secret buffers', () => {
    const store = new EphemeralChatStore(3);
    store.push({ id: '1', senderId: 'a', senderName: 'A', text: 'first-secret' });
    const firstRaw = store.getActiveBuffers()[0]!.view();

    store.push({ id: '2', senderId: 'b', senderName: 'B', text: 'second-secret' });
    store.push({ id: '3', senderId: 'c', senderName: 'C', text: 'third-secret' });
    expect(store.size).toBe(3);

    // 4th message evicts slot 1 and must zeroize its underlying buffer
    store.push({ id: '4', senderId: 'd', senderName: 'D', text: 'fourth-secret' });
    expect(store.size).toBe(3);
    expect(store.totalEvicted).toBe(1);
    expect(firstRaw.every((b) => b === 0)).toBe(true);

    const visible = store.listMessages().map((m) => m.text);
    expect(visible).toEqual(['second-secret', 'third-secret', 'fourth-secret']);

    const exported = store.serializeForOneOffExport('TestRoom', 'txt');
    expect(exported).toContain('fourth-secret');

    const wiped = store.wipe();
    expect(wiped).toBeGreaterThan(0);
    expect(store.size).toBe(0);
    expect(store.listMessages()).toEqual([]);
  });

  it('PanicWipeRegistry zeroes all buffers, wipes stores, drops connections, and runs hooks', () => {
    const registry = new PanicWipeRegistry();
    const secretA = registry.registerBuffer(ZeroizeBuffer.random(32));
    const secretB = registry.registerBuffer(ZeroizeBuffer.fromUtf8('ephemeral-token'));
    const rawA = secretA.view();

    const chat = new EphemeralChatStore(10);
    chat.push({ id: 'm1', senderId: 'p1', senderName: 'Peer1', text: 'sensitive-chat-line' });
    const chatRaw = chat.getActiveBuffers()[0]!.view();
    registry.registerStore(chat);

    let closedCount = 0;
    registry.registerConnection({
      close() {
        closedCount++;
      },
    });
    registry.registerConnection({
      close() {
        throw new Error('socket already dead');
      },
    });

    let hookRan = false;
    registry.registerHook(() => {
      hookRan = true;
    });

    const report = registry.panicWipe();
    expect(report.buffersZeroed).toBe(2);
    expect(report.storesWiped).toBe(1);
    expect(report.connectionsDropped).toBe(2);
    expect(report.hooksExecuted).toBe(1);
    expect(closedCount).toBe(1);
    expect(hookRan).toBe(true);
    expect(rawA.every((b) => b === 0)).toBe(true);
    expect(chatRaw.every((b) => b === 0)).toBe(true);
    expect(secretB.isZeroed()).toBe(true);
    expect(chat.size).toBe(0);
  });

  it('DiagnosticLogStore enforces RAM ring capacity, serializes text, and wipes cleanly', () => {
    const diag = new DiagnosticLogStore(50);
    for (let i = 1; i <= 65; i++) {
      diag.log('webrtc', `event-${i}`, { seqNum: i });
    }
    expect(diag.count).toBe(50);
    expect(diag.list()[0]?.message).toBe('event-16');

    const dumped = diag.serializeText({ version: '0.1.5' });
    expect(dumped).toContain('event-65');
    expect(dumped).toContain('"version": "0.1.5"');

    const wiped = diag.wipe();
    expect(wiped).toBeGreaterThan(0);
    expect(diag.count).toBe(0);
    expect(diag.list()).toEqual([]);
  });

  it('stores chat images in ZeroizeBuffer and scrubs image buffers on eviction and wipe', () => {
    const store = new EphemeralChatStore(2);
    const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    store.push({
      id: 'img-1',
      senderId: 'p1',
      senderName: 'Dylan',
      text: 'check this out',
      imageDataUrl: samplePng,
    });

    const bufs = store.getActiveBuffers();
    expect(bufs.length).toBe(2);
    const imgRaw = bufs[1]!.view();
    expect(store.listMessages()[0]?.imageDataUrl).toBe(samplePng);

    // Push two more messages to evict img-1 and confirm its image buffer is wiped
    store.push({ id: '2', senderId: 'p2', senderName: 'Shadow', text: 'nice' });
    store.push({ id: '3', senderId: 'p2', senderName: 'Shadow', text: 'lol', imageDataUrl: samplePng });
    expect(imgRaw.every((b) => b === 0)).toBe(true);

    const remainingImgRaw = store.getActiveBuffers().at(-1)!.view();
    const wiped = store.wipe();
    expect(wiped).toBeGreaterThan(samplePng.length);
    expect(remainingImgRaw.every((b) => b === 0)).toBe(true);
  });

  it('tracks separate chat and music channels inside EphemeralChatStore', () => {
    const store = new EphemeralChatStore(10);
    store.push({ id: '1', senderId: 'p1', senderName: 'Dylan', text: 'yo hop on' });
    store.push({
      id: '2',
      senderId: 'p1',
      senderName: 'Dylan',
      text: '!play seven nation army',
      channel: 'music',
    });
    store.push({
      id: '3',
      senderId: 'music-bot',
      senderName: 'Music Bot',
      text: 'Now Playing: Seven Nation Army',
      system: true,
      channel: 'music',
    });

    const msgs = store.listMessages();
    expect(msgs.map((m) => m.channel)).toEqual(['chat', 'music', 'music']);
    expect(msgs.filter((m) => m.channel === 'chat').map((m) => m.text)).toEqual(['yo hop on']);
    expect(msgs.filter((m) => m.channel === 'music').length).toBe(2);

    store.wipe();
  });
});
