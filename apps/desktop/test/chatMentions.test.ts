import { describe, expect, it } from 'vitest';
import {
  doesMessageMentionUser,
  extractMentionQuery,
  tokenizeMentions,
} from '../src/webrtc/chatMentions.js';

describe('Zero-Trace Chat @Mentions & Autocomplete', () => {
  it('detects direct @Name, @everyone, and @here pings case-insensitively without false positives', () => {
    expect(doesMessageMentionUser('@Davensport check this', 'Davensport')).toBe(true);
    expect(doesMessageMentionUser('yo @davensport!', 'Davensport')).toBe(true);
    expect(doesMessageMentionUser('hey @everyone update is live', 'Fish')).toBe(true);
    expect(doesMessageMentionUser('ping @here', 'Shadow')).toBe(true);

    // Must not match inside email addresses or partial word suffixes
    expect(doesMessageMentionUser('mail foo@Davensport.com', 'Davensport')).toBe(false);
    expect(doesMessageMentionUser('hello @Davensport2', 'Davensport')).toBe(false);
    expect(doesMessageMentionUser('normal chat message', 'Davensport')).toBe(false);
  });

  it('tokenizes multiple mentions in a single message and highlights self/everyone pings', () => {
    const tokens = tokenizeMentions(
      'Hey @Fish @everyone look at @Shadow',
      ['Fish', 'Shadow'],
      'Davensport'
    );
    expect(tokens.filter((t) => t.isMention)).toEqual([
      { text: '@Fish', isMention: true, isSelf: false },
      { text: '@everyone', isMention: true, isSelf: true },
      { text: '@Shadow', isMention: true, isSelf: false },
    ]);
  });

  it('extracts active @query at the cursor for autocomplete', () => {
    expect(extractMentionQuery('yo @fi', 6)).toEqual({ start: 3, end: 6, query: 'fi' });
    expect(extractMentionQuery('@', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(extractMentionQuery('test@gmail.com', 14)).toBeNull();
    expect(extractMentionQuery('done @Fish now', 14)).toBeNull();
  });
});
