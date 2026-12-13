import { describe, expect, it } from 'vitest';
import {
  createInitialWatchPartyState,
  isValidDataChannelPayload,
  parseWatchPartyCommand,
} from '../src/index.js';

describe('Watch Party command parser & protocol validation', () => {
  it('parses !watch / !w URLs and search queries cleanly', () => {
    expect(parseWatchPartyCommand('!watch https://example.com/live/stream.m3u8')).toEqual({
      command: 'watch',
      query: 'https://example.com/live/stream.m3u8',
    });
    expect(parseWatchPartyCommand('  !W  highlights reel  ')).toEqual({
      command: 'watch',
      query: 'highlights reel',
    });
    expect(parseWatchPartyCommand('!watch')).toBeNull();
  });

  it('parses !wscrape / !scrape URLs and iframe snippets', () => {
    expect(parseWatchPartyCommand('!wscrape https://example.com/embed-page')).toEqual({
      command: 'wscrape',
      query: 'https://example.com/embed-page',
    });
    expect(
      parseWatchPartyCommand('  !scrape <iframe src="https://cdn.example.com/player.html"></iframe>  ')
    ).toEqual({
      command: 'wscrape',
      query: '<iframe src="https://cdn.example.com/player.html"></iframe>',
    });
    expect(parseWatchPartyCommand('!wscrape')).toBeNull();
    expect(parseWatchPartyCommand('!scrape   ')).toBeNull();
  });

  it('parses !wbrowser / !wb commands cleanly', () => {
    expect(parseWatchPartyCommand('!wbrowser https://www.fox.com/watch/epg/test')).toEqual({
      command: 'wbrowser',
      query: 'https://www.fox.com/watch/epg/test',
    });
    expect(parseWatchPartyCommand('  !WB  https://example.com/live  ')).toEqual({
      command: 'wbrowser',
      query: 'https://example.com/live',
    });
    expect(parseWatchPartyCommand('!wbrowser')).toBeNull();
    expect(parseWatchPartyCommand('!wb   ')).toBeNull();
  });

  it('parses playback and queue control commands', () => {
    expect(parseWatchPartyCommand('!wpause')).toEqual({ command: 'wpause' });
    expect(parseWatchPartyCommand('!wresume')).toEqual({ command: 'wresume' });
    expect(parseWatchPartyCommand('!wunpause')).toEqual({ command: 'wresume' });
    expect(parseWatchPartyCommand('!wskip')).toEqual({ command: 'wskip' });
    expect(parseWatchPartyCommand('!wnext')).toEqual({ command: 'wskip' });
    expect(parseWatchPartyCommand('!wqueue')).toEqual({ command: 'wqueue' });
    expect(parseWatchPartyCommand('!wq')).toEqual({ command: 'wqueue' });
    expect(parseWatchPartyCommand('!wclear')).toEqual({ command: 'wclear' });
    expect(parseWatchPartyCommand('!wstop')).toEqual({ command: 'wstop' });
    expect(parseWatchPartyCommand('!whelp')).toEqual({ command: 'whelp' });
    expect(parseWatchPartyCommand('!play something')).toBeNull();
    expect(parseWatchPartyCommand('hello everyone')).toBeNull();
  });

  it('validates watch-state and watch-notice DataChannel payloads', () => {
    const initial = createInitialWatchPartyState();
    expect(initial.active).toBe(false);
    expect(
      isValidDataChannelPayload({
        kind: 'watch-state',
        state: { ...initial, active: true, hostPeerId: 'nm-1' },
      })
    ).toBe(true);
    expect(
      isValidDataChannelPayload({
        kind: 'watch-state',
        state: { active: 'bad' },
      })
    ).toBe(false);
    expect(
      isValidDataChannelPayload({
        kind: 'watch-notice',
        id: 'w1',
        text: 'Now Watching: Stream',
        timestampMs: 12345,
      })
    ).toBe(true);
  });
});
