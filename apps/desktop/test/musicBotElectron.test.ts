import { describe, expect, it } from 'vitest';
import { MusicBotManager } from '../electron/musicBot.js';

describe('Electron MusicBotManager', () => {
  it('checks dependency readiness and rejects unsafe URL schemes without spawning', async () => {
    const bot = new MusicBotManager();
    const deps = bot.checkDependencies();

    expect(typeof deps.ready).toBe('boolean');
    expect(Array.isArray(deps.missing)).toBe(true);
    expect(deps.canAutoInstall).toBe(process.platform === 'win32');

    await expect(bot.resolveTrack('file:///C:/Windows/System32/calc.exe', 'Tester')).rejects.toThrow(
      /Unsupported URL scheme|not installed/i
    );
    await expect(bot.resolveTrack('   ', 'Tester')).rejects.toThrow(/enter a song name/i);

    bot.stop();
  });
});
