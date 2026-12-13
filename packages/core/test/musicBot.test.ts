import { describe, expect, it } from 'vitest';
import {
  createInitialMusicBotState,
  formatDurationSec,
  isValidDataChannelPayload,
  parseMusicCommand,
} from '../src/index.js';

describe('YouTube Music Bot Commands & DataChannel Payloads', () => {
  it('parses chat music commands and rejects non-commands or empty play queries', () => {
    expect(parseMusicCommand('hello everyone')).toBeNull();
    expect(parseMusicCommand('!play')).toBeNull();
    expect(parseMusicCommand('!p   ')).toBeNull();
    expect(parseMusicCommand('!unknowncmd test')).toBeNull();

    expect(parseMusicCommand('!play daft punk get lucky')).toEqual({
      command: 'play',
      query: 'daft punk get lucky',
    });
    expect(parseMusicCommand('  !P   https://music.youtube.com/watch?v=dQw4w9WgXcQ  ')).toEqual({
      command: 'play',
      query: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    expect(parseMusicCommand('!skip')).toEqual({ command: 'skip' });
    expect(parseMusicCommand('!next')).toEqual({ command: 'skip' });
    expect(parseMusicCommand('!s')).toEqual({ command: 'skip' });
    expect(parseMusicCommand('!pause')).toEqual({ command: 'pause' });
    expect(parseMusicCommand('!resume')).toEqual({ command: 'resume' });
    expect(parseMusicCommand('!unpause')).toEqual({ command: 'resume' });
    expect(parseMusicCommand('!stop')).toEqual({ command: 'stop' });
    expect(parseMusicCommand('!leave')).toEqual({ command: 'stop' });
    expect(parseMusicCommand('!queue')).toEqual({ command: 'queue' });
    expect(parseMusicCommand('!q')).toEqual({ command: 'queue' });
    expect(parseMusicCommand('!np')).toEqual({ command: 'nowplaying' });
    expect(parseMusicCommand('!nowplaying')).toEqual({ command: 'nowplaying' });
    expect(parseMusicCommand('!clear')).toEqual({ command: 'clear' });
    expect(parseMusicCommand('!remove 2')).toEqual({ command: 'remove', index: 2 });
    expect(parseMusicCommand('!rm 1')).toEqual({ command: 'remove', index: 1 });
    expect(parseMusicCommand('!remove 0')).toBeNull();
    expect(parseMusicCommand('!remove abc')).toBeNull();
    expect(parseMusicCommand('!help')).toEqual({ command: 'help' });
    expect(parseMusicCommand('!music')).toEqual({ command: 'help' });
  });

  it('formats track durations cleanly', () => {
    expect(formatDurationSec(null)).toBe('LIVE');
    expect(formatDurationSec(0)).toBe('LIVE');
    expect(formatDurationSec(65)).toBe('1:05');
    expect(formatDurationSec(3665)).toBe('1:01:05');
  });

  it('validates music-state and music-notice DataChannel payloads', () => {
    const initial = createInitialMusicBotState();
    expect(initial.active).toBe(false);
    expect(initial.queue).toEqual([]);

    expect(
      isValidDataChannelPayload({
        kind: 'music-state',
        state: {
          ...initial,
          active: true,
          hostPeerId: 'nm-host1',
          hostDisplayName: 'Dylan',
        },
      })
    ).toBe(true);

    expect(
      isValidDataChannelPayload({
        kind: 'music-state',
        state: { active: 'yes' },
      })
    ).toBe(false);

    expect(
      isValidDataChannelPayload({
        kind: 'music-notice',
        id: 'bot-1',
        text: 'Now Playing: Test Track',
        timestampMs: Date.now(),
      })
    ).toBe(true);

    expect(
      isValidDataChannelPayload({
        kind: 'music-notice',
        id: 'bot-1',
        text: 123,
      })
    ).toBe(false);
  });
});
