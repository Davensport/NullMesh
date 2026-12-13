export interface MusicTrackInfo {
  id: string;
  title: string;
  artist: string;
  durationSec: number | null;
  url: string;
  requestedBy: string;
}

export interface MusicBotRoomState {
  active: boolean;
  hostPeerId: string | null;
  hostDisplayName: string | null;
  paused: boolean;
  nowPlaying: MusicTrackInfo | null;
  queue: MusicTrackInfo[];
  musicTrackId: string | null;
  musicStreamId: string | null;
  startedAtMs?: number | null;
  pausedElapsedSec?: number;
}

export type ParsedMusicCommand =
  | { command: 'play'; query: string }
  | { command: 'skip' }
  | { command: 'pause' }
  | { command: 'resume' }
  | { command: 'stop' }
  | { command: 'queue' }
  | { command: 'nowplaying' }
  | { command: 'clear' }
  | { command: 'remove'; index: number }
  | { command: 'help' };

export function createInitialMusicBotState(): MusicBotRoomState {
  return {
    active: false,
    hostPeerId: null,
    hostDisplayName: null,
    paused: false,
    nowPlaying: null,
    queue: [],
    musicTrackId: null,
    musicStreamId: null,
    startedAtMs: null,
    pausedElapsedSec: 0,
  };
}

export function formatDurationSec(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) {
    return 'LIVE';
  }
  const total = Math.floor(sec);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function parseMusicCommand(text: string): ParsedMusicCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('!')) return null;

  const spaceIdx = trimmed.search(/\s/);
  const cmdToken = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const arg = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx).trim();

  switch (cmdToken) {
    case '!play':
    case '!p':
      if (!arg) return null;
      return { command: 'play', query: arg };
    case '!skip':
    case '!next':
    case '!s':
      return { command: 'skip' };
    case '!pause':
      return { command: 'pause' };
    case '!resume':
    case '!unpause':
      return { command: 'resume' };
    case '!stop':
    case '!leave':
    case '!disconnect':
      return { command: 'stop' };
    case '!queue':
    case '!q':
      return { command: 'queue' };
    case '!np':
    case '!nowplaying':
      return { command: 'nowplaying' };
    case '!clear':
      return { command: 'clear' };
    case '!remove':
    case '!rm': {
      const idx = Number.parseInt(arg, 10);
      if (!Number.isInteger(idx) || idx < 1 || String(idx) !== arg.trim()) return null;
      return { command: 'remove', index: idx };
    }
    case '!help':
    case '!music':
      return { command: 'help' };
    default:
      return null;
  }
}
