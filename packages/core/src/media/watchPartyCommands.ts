export interface WatchPartyMediaItem {
  id: string;
  title: string;
  sourceSite: string;
  durationSec: number | null;
  isLive: boolean;
  url: string;
  requestedBy: string;
}

export interface WatchPartyRoomState {
  active: boolean;
  hostPeerId: string | null;
  hostDisplayName: string | null;
  paused: boolean;
  nowPlaying: WatchPartyMediaItem | null;
  queue: WatchPartyMediaItem[];
  videoTrackId: string | null;
  videoStreamId: string | null;
  audioTrackId: string | null;
  audioStreamId: string | null;
  startedAtMs?: number | null;
}

export type ParsedWatchPartyCommand =
  | { command: 'watch'; query: string }
  | { command: 'wscrape'; query: string }
  | { command: 'wbrowser'; query: string }
  | { command: 'wskip' }
  | { command: 'wpause' }
  | { command: 'wresume' }
  | { command: 'wstop' }
  | { command: 'wqueue' }
  | { command: 'wclear' }
  | { command: 'whelp' };

export function createInitialWatchPartyState(): WatchPartyRoomState {
  return {
    active: false,
    hostPeerId: null,
    hostDisplayName: null,
    paused: false,
    nowPlaying: null,
    queue: [],
    videoTrackId: null,
    videoStreamId: null,
    audioTrackId: null,
    audioStreamId: null,
    startedAtMs: null,
  };
}

export function parseWatchPartyCommand(text: string): ParsedWatchPartyCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('!')) return null;

  const spaceIdx = trimmed.search(/\s/);
  const cmdToken = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const arg = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx).trim();

  switch (cmdToken) {
    case '!watch':
    case '!w':
      if (!arg) return null;
      return { command: 'watch', query: arg };
    case '!wscrape':
    case '!scrape':
      if (!arg) return null;
      return { command: 'wscrape', query: arg };
    case '!wbrowser':
    case '!wb':
      if (!arg) return null;
      return { command: 'wbrowser', query: arg };
    case '!wskip':
    case '!wnext':
      return { command: 'wskip' };
    case '!wpause':
      return { command: 'wpause' };
    case '!wresume':
    case '!wunpause':
      return { command: 'wresume' };
    case '!wstop':
    case '!wleave':
      return { command: 'wstop' };
    case '!wqueue':
    case '!wq':
      return { command: 'wqueue' };
    case '!wclear':
      return { command: 'wclear' };
    case '!whelp':
      return { command: 'whelp' };
    default:
      return null;
  }
}
