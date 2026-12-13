export interface MentionToken {
  text: string;
  isMention: boolean;
  isSelf: boolean;
}

export interface MentionQueryMatch {
  start: number;
  end: number;
  query: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildMentionRegex(targets: string[]): RegExp | null {
  const unique = Array.from(
    new Set(targets.map((t) => t.trim()).filter(Boolean))
  ).sort((a, b) => b.length - a.length);
  if (unique.length === 0) return null;
  const pattern = unique.map(escapeRegex).join('|');
  // Boundary: start or whitespace before '@', end or non-word/non-hyphen after name
  return new RegExp(`(^|\\s)(@(?:${pattern}))(?=$|[^\\w-])`, 'gi');
}

export function doesMessageMentionUser(text: string, localDisplayName: string): boolean {
  if (!text) return false;
  const targets = ['everyone', 'here'];
  if (localDisplayName.trim()) {
    targets.push(localDisplayName.trim());
  }
  const regex = buildMentionRegex(targets);
  if (!regex) return false;
  return regex.test(text);
}

export function tokenizeMentions(
  text: string,
  knownNames: string[],
  localDisplayName: string
): MentionToken[] {
  if (!text) return [];
  const targets = ['everyone', 'here', localDisplayName, ...knownNames];
  const regex = buildMentionRegex(targets);
  if (!regex) {
    return [{ text, isMention: false, isSelf: false }];
  }

  const selfLower = localDisplayName.trim().toLowerCase();
  const tokens: MentionToken[] = [];
  let cursor = 0;

  for (const match of text.matchAll(regex)) {
    const leading = match[1] ?? '';
    const mentionText = match[2] ?? '';
    const matchStart = (match.index ?? 0) + leading.length;
    if (matchStart > cursor) {
      tokens.push({
        text: text.slice(cursor, matchStart),
        isMention: false,
        isSelf: false,
      });
    }
    const targetLower = mentionText.slice(1).toLowerCase();
    const isSelf =
      targetLower === 'everyone' ||
      targetLower === 'here' ||
      (selfLower.length > 0 && targetLower === selfLower);
    tokens.push({
      text: mentionText,
      isMention: true,
      isSelf,
    });
    cursor = matchStart + mentionText.length;
  }

  if (cursor < text.length) {
    tokens.push({
      text: text.slice(cursor),
      isMention: false,
      isSelf: false,
    });
  }

  return tokens;
}

export function extractMentionQuery(draft: string, caretIndex: number): MentionQueryMatch | null {
  const clamped = Math.max(0, Math.min(draft.length, caretIndex));
  const before = draft.slice(0, clamped);
  const match = /(^|\s)@([^\s@]{0,32})$/.exec(before);
  if (!match) return null;
  const leadingLen = match[1]?.length ?? 0;
  const start = match.index + leadingLen;
  return {
    start,
    end: clamped,
    query: match[2] ?? '',
  };
}
