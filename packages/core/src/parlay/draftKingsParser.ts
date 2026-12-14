import type {
  ParlayDirection,
  ParlayLeg,
  ParlaySport,
  ParlayStatType,
  ParsedDraftKingsSlip,
} from './parlayTypes.js';

const NFL_TEAMS = new Set([
  'ARI', 'ATL', 'BAL', 'BUF', 'CAR', 'CHI', 'CIN', 'CLE', 'DAL', 'DEN', 'DET',
  'GB', 'GNB', 'HOU', 'IND', 'JAX', 'JAC', 'KC', 'KAN', 'LV', 'LVR', 'LAC', 'LAR',
  'LA', 'MIA', 'MIN', 'NE', 'NWE', 'NO', 'NOR', 'NYG', 'NYJ', 'PHI', 'PIT', 'SEA',
  'SF', 'SFO', 'TB', 'TAM', 'TEN', 'WAS', 'WSH',
]);

const NBA_TEAMS = new Set([
  'ATL', 'BOS', 'BKN', 'BRK', 'CHA', 'CHO', 'CHI', 'CLE', 'DAL', 'DEN', 'DET',
  'GS', 'GSW', 'HOU', 'IND', 'LAC', 'LAL', 'MEM', 'MIA', 'MIL', 'MIN', 'NO', 'NOP',
  'NY', 'NYK', 'OKC', 'ORL', 'PHI', 'PHX', 'PHO', 'POR', 'SAC', 'SA', 'SAS', 'TOR',
  'UTA', 'WAS',
]);

const NHL_TEAMS = new Set([
  'ANA', 'BOS', 'BUF', 'CGY', 'CAR', 'CHI', 'COL', 'CBJ', 'DAL', 'DET', 'EDM',
  'FLA', 'LA', 'LAK', 'MIN', 'MTL', 'NSH', 'NJ', 'NJD', 'NYI', 'NYR', 'OTT',
  'PHI', 'PIT', 'SJ', 'SJS', 'SEA', 'STL', 'TB', 'TBL', 'TOR', 'UTA', 'VAN',
  'VGK', 'WSH', 'WPG',
]);

const TEAM_ALIASES: Record<string, string> = {
  GNB: 'GB',
  JAC: 'JAX',
  KAN: 'KC',
  LVR: 'LV',
  NWE: 'NE',
  NOR: 'NO',
  SFO: 'SF',
  TAM: 'TB',
  WSH: 'WAS',
  BRK: 'BKN',
  CHO: 'CHA',
  PHO: 'PHX',
};

const TEAM_NAME_TO_ABBR: Array<[RegExp, string]> = [
  [/\bbills?\b|\bbuffalo\b/i, 'BUF'],
  [/\bpackers?\b|\bgreen bay\b/i, 'GB'],
  [/\bchiefs?\b|\bkansas city\b/i, 'KC'],
  [/\beagles?\b|\bphiladelphia\b/i, 'PHI'],
  [/\b49ers\b|\bsan francisco\b/i, 'SF'],
  [/\brams?\b|\blos angeles rams\b/i, 'LAR'],
  [/\bchargers?\b|\blos angeles chargers\b/i, 'LAC'],
  [/\braiders?\b|\blas vegas\b/i, 'LV'],
  [/\bseahawks?\b|\bseattle\b/i, 'SEA'],
  [/\bgiants?\b|\bnew york giants\b/i, 'NYG'],
  [/\bjets?\b|\bnew york jets\b/i, 'NYJ'],
  [/\bravens?\b|\bbaltimore\b/i, 'BAL'],
  [/\blions?\b|\bdetroit\b/i, 'DET'],
  [/\bvikings?\b|\bminnesota\b/i, 'MIN'],
  [/\bbengals?\b|\bcincinnati\b/i, 'CIN'],
  [/\bcowboys?\b|\bdallas\b/i, 'DAL'],
  [/\bbears?\b|\bchicago\b/i, 'CHI'],
  [/\btexans?\b|\bhouston\b/i, 'HOU'],
  [/\bcolts?\b|\bindianapolis\b/i, 'IND'],
  [/\bbroncos?\b|\bdenver\b/i, 'DEN'],
  [/\bsteelers?\b|\bpittsburgh\b/i, 'PIT'],
  [/\bbrowns?\b|\bcleveland\b/i, 'CLE'],
  [/\bcommanders?\b|\bwashington\b/i, 'WAS'],
  [/\bfalcons?\b|\batlanta\b/i, 'ATL'],
  [/\bsaints?\b|\bnew orleans\b/i, 'NO'],
  [/\bbucs?\b|\bbuccaneers?\b|\btampa bay\b/i, 'TB'],
  [/\bpanthers?\b|\bcarolina\b/i, 'CAR'],
  [/\bcardinals?\b|\barizona\b/i, 'ARI'],
  [/\bpatriots?\b|\bnew england\b/i, 'NE'],
  [/\bdolphins?\b|\bmiami\b/i, 'MIA'],
  [/\bjaguars?\b|\bjacksonville\b/i, 'JAX'],
  [/\btitans?\b|\btennessee\b/i, 'TEN'],
  [/\blakers?\b/i, 'LAL'],
  [/\bceltics?\b|\bboston\b/i, 'BOS'],
  [/\bwarriors?\b|\bgolden state\b/i, 'GS'],
  [/\bknicks?\b/i, 'NYK'],
  [/\bnuggets?\b/i, 'DEN'],
  [/\bthunder\b|\bokc\b/i, 'OKC'],
  [/\bbucks?\b|\bmilwaukee\b/i, 'MIL'],
  [/\b76ers\b|\bsixers\b/i, 'PHI'],
  [/\bheat\b/i, 'MIA'],
  [/\bsuns\b|\bphoenix\b/i, 'PHX'],
  [/\bmavericks?\b|\bmavs\b/i, 'DAL'],
  [/\btimberwolves\b|\bwolves\b/i, 'MIN'],
  [/\bcavaliers?\b|\bcavs\b/i, 'CLE'],
];

const STAT_PATTERNS: Array<{ re: RegExp; statType: ParlayStatType; sportHint?: ParlaySport }> = [
  { re: /\brushing\s*(?:\+|and|&|\/)\s*receiving\s*(?:yards?|yds?)\b/i, statType: 'rush_rec_yards', sportHint: 'nfl' },
  { re: /\brush\s*(?:\+|and|&|\/)\s*rec(?:eiving)?\s*(?:yards?|yds?)\b/i, statType: 'rush_rec_yards', sportHint: 'nfl' },
  { re: /\bpassing\s*(?:\+|and|&|\/)\s*rushing\s*(?:yards?|yds?)\b/i, statType: 'pass_rush_yards', sportHint: 'nfl' },
  { re: /\bpass\s*(?:\+|and|&|\/)\s*rush\s*(?:yards?|yds?)\b/i, statType: 'pass_rush_yards', sportHint: 'nfl' },
  { re: /\bpassing\s*(?:touchdowns?|tds?)\b/i, statType: 'passing_tds', sportHint: 'nfl' },
  { re: /\bpass\s*(?:touchdowns?|tds?)\b/i, statType: 'passing_tds', sportHint: 'nfl' },
  { re: /\bpassing\s*(?:yards?|yds?)\b/i, statType: 'passing_yards', sportHint: 'nfl' },
  { re: /\bpass\s*(?:yards?|yds?)\b/i, statType: 'passing_yards', sportHint: 'nfl' },
  { re: /\brushing\s*(?:yards?|yds?)\b/i, statType: 'rushing_yards', sportHint: 'nfl' },
  { re: /\brush\s*(?:yards?|yds?)\b/i, statType: 'rushing_yards', sportHint: 'nfl' },
  { re: /\breceiving\s*(?:yards?|yds?)\b/i, statType: 'receiving_yards', sportHint: 'nfl' },
  { re: /\brec\s*(?:yards?|yds?)\b/i, statType: 'receiving_yards', sportHint: 'nfl' },
  { re: /\breceptions?\b/i, statType: 'receptions', sportHint: 'nfl' },
  { re: /\b(?:anytime|first|1st|last|2\+|3\+)?\s*(?:td|touchdown)\s*(?:scorer)?\b/i, statType: 'anytime_td', sportHint: 'nfl' },
  { re: /\binterceptions?\s*(?:thrown)?\b/i, statType: 'interceptions', sportHint: 'nfl' },
  { re: /\bpts\s*\+\s*reb\s*\+\s*ast\b|\bpoints\s*\+\s*rebounds\s*\+\s*assists\b|\bpra\b/i, statType: 'pra', sportHint: 'nba' },
  { re: /\bpts\s*\+\s*reb\b|\bpoints\s*\+\s*rebounds\b/i, statType: 'pr', sportHint: 'nba' },
  { re: /\bpts\s*\+\s*ast\b|\bpoints\s*\+\s*assists\b/i, statType: 'pa', sportHint: 'nba' },
  { re: /\breb\s*\+\s*ast\b|\brebounds\s*\+\s*assists\b/i, statType: 'ra', sportHint: 'nba' },
  { re: /\b(?:3\s*-?\s*pointers?|three\s*pointers?|threes|3pt|3pm)\s*(?:made)?\b/i, statType: 'threes', sportHint: 'nba' },
  { re: /\brebounds?\b/i, statType: 'rebounds', sportHint: 'nba' },
  { re: /\bpoints?\b/i, statType: 'points', sportHint: 'nba' },
  { re: /\bsteals?\b/i, statType: 'steals', sportHint: 'nba' },
  { re: /\bblocks?\b/i, statType: 'blocks', sportHint: 'nba' },
  { re: /\bshots?\s*on\s*goal\b|\bsog\b/i, statType: 'shots_on_goal', sportHint: 'nhl' },
  { re: /\bsaves?\b/i, statType: 'saves', sportHint: 'nhl' },
  { re: /\bgoals?\b/i, statType: 'goals', sportHint: 'nhl' },
  { re: /\bassists?\b/i, statType: 'assists' },
  { re: /\bstrikeouts?\b/i, statType: 'strikeouts', sportHint: 'mlb' },
  { re: /\bhome\s*runs?\b/i, statType: 'home_runs', sportHint: 'mlb' },
  { re: /\btotal\s*bases\b/i, statType: 'total_bases', sportHint: 'mlb' },
  { re: /\brbis?\b/i, statType: 'rbis', sportHint: 'mlb' },
  { re: /\bhits?\b/i, statType: 'hits', sportHint: 'mlb' },
];

function canonicalAbbr(token: string): string {
  const upper = token.toUpperCase().replace(/[^A-Z]/g, '');
  return TEAM_ALIASES[upper] ?? upper;
}

function isKnownTeamAbbr(token: string): boolean {
  const upper = token.toUpperCase().replace(/[^A-Z]/g, '');
  return NFL_TEAMS.has(upper) || NBA_TEAMS.has(upper) || NHL_TEAMS.has(upper);
}

function cleanOcrLine(raw: string): string {
  return raw
    .replace(/^[\s()[\]{}|•·○◯◉◎●~.`'"“‘_—\-=*]+/, '')
    .replace(/[\s|]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isNoiseLine(line: string): boolean {
  if (!line) return true;
  if (/^(?:open|watch|live|settled|won|lost|void|cashed out|cash out|share|reuse|hide)$/i.test(line)) {
    return true;
  }
  if (/^(?:if the bet is cashed out|the boost will be canceled)/i.test(line)) {
    return true;
  }
  if (/^\+?\d+%\s*parlay boost/i.test(line)) return true;
  if (/^wager[:\s]/i.test(line) || /^to\s*pay[:\s]/i.test(line)) return true;
  if (/^\d{1,3}$/.test(line)) return true; // standalone jersey numbers e.g. 0, 8, 83, 2, 4, 9, 10
  if (/^[oO0Q@()]{1,3}$/.test(line)) return true; // radio button circles
  // Short sprite/jersey OCR garbage like "“<7", "2s", "Ro", "Pw", "Oo Cs eo" (no stat keyword, no 2-word name, no + target)
  if (!/\d+\+/.test(line) && !/\b(?:over|under|td|yards?|yds?|points?|pts?|rebounds?|assists?|threes?|goals?|saves?|hits?|strikeouts?|ml)\b/i.test(line)) {
    if (line.length <= 4) return true;
    const words = line.split(/\s+/);
    if (words.every((w) => w.length <= 2 || !/[a-zA-Z]{2,}/.test(w))) return true;
  }
  // Summary line like "Matthew Golden, 50+, 22+, 40+, 100+, 60+, 60+, 2+, 260+, James Cook"
  const commaTokens = line.split(',');
  if (commaTokens.length >= 4 && /\d+\+/.test(line)) return true;
  return false;
}

function extractSummaryHintTargets(rawLines: string[]): Array<number | null> {
  for (const line of rawLines.slice(0, 8)) {
    const commaTokens = line.split(',');
    if (commaTokens.length >= 3 && /\d+\+/.test(line)) {
      return commaTokens.map((tok) => {
        const m = /(\d+(?:\.\d+)?)\+/.exec(tok.trim());
        return m ? Number(m[1]) : null;
      });
    }
  }
  return [];
}

function matchStatInText(
  text: string
): { statType: ParlayStatType; playerName: string; sportHint?: ParlaySport } | null {
  for (const entry of STAT_PATTERNS) {
    const m = entry.re.exec(text);
    if (m) {
      const before = text.slice(0, m.index).trim();
      const playerName = before
        .replace(/^[oO0Q()[\]|•·\s]+/, '')
        .replace(/[-–:,\s]+$/, '')
        .trim();
      return {
        statType: entry.statType,
        playerName,
        sportHint: entry.sportHint,
      };
    }
  }
  return null;
}

function parseThresholdLine(
  line: string
): { target: number; direction: ParlayDirection; remainder: string } | null {
  // 1. Leading threshold e.g. "50+", "260+ Jordan Love Passing Yards", "Over 249.5 Passing Yards"
  const plusMatch = /^(\d+(?:\.\d+)?)\+\s*(.*)$/.exec(line);
  if (plusMatch) {
    const val = Number(plusMatch[1]);
    if (Number.isFinite(val) && val > 0 && val < 2000) {
      return { target: val, direction: 'over', remainder: plusMatch[2]!.trim() };
    }
  }
  const ouMatch = /^(?:over|o|under|u)\s+(\d+(?:\.\d+)?)\s*(.*)$/i.exec(line);
  if (ouMatch) {
    const dir: ParlayDirection = /^u/i.test(line) ? 'under' : 'over';
    const val = Number(ouMatch[1]);
    if (Number.isFinite(val) && val > 0 && val < 2000) {
      return { target: val, direction: dir, remainder: ouMatch[2]!.trim() };
    }
  }

  // 2. Trailing threshold after left-hand radio/jersey OCR noise: "oO ge 50+", "O - 10+ 2+"
  // Ignore if the line already looks like a full 1-line prop ("Josh Jacobs 50+ Rush + Rec Yards")
  if (!matchStatInText(line)) {
    const trailingPlus = /(?:^|[\s.])(\d+(?:\.\d+)?)\+$/.exec(line);
    if (trailingPlus) {
      const val = Number(trailingPlus[1]);
      if (Number.isFinite(val) && val > 0 && val < 2000) {
        return { target: val, direction: 'over', remainder: '' };
      }
    }
  }

  return null;
}

function extractMatchupFromText(lines: string[]): [string, string] | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    // Formats: "BUF Today 7:20 PM Watch GB", "BUF @ GB", "BUF vs GB"
    const vsMatch = /\b([A-Z]{2,3})\b(?:\s+(?:@|at|vs\.?|today|tonight|watch|final|q\d|\d{1,2}:\d{2}\s*(?:am|pm)?).*?|\s+)\b([A-Z]{2,3})\b/i.exec(
      line
    );
    if (vsMatch) {
      const a = vsMatch[1]!.toUpperCase();
      const b = vsMatch[2]!.toUpperCase();
      if (a !== b && isKnownTeamAbbr(a) && isKnownTeamAbbr(b)) {
        return [canonicalAbbr(a), canonicalAbbr(b)];
      }
    }
    // Check two separate known team tokens on the same line
    const tokens = line.toUpperCase().match(/\b[A-Z]{2,3}\b/g) ?? [];
    const teamTokens = tokens.filter((t) => isKnownTeamAbbr(t) && t !== 'TD' && t !== 'SGP' && t !== 'PM' && t !== 'AM');
    if (teamTokens.length >= 2 && canonicalAbbr(teamTokens[0]!) !== canonicalAbbr(teamTokens[1]!)) {
      return [canonicalAbbr(teamTokens[0]!), canonicalAbbr(teamTokens[1]!)];
    }
  }
  return undefined;
}

function cleanPlayerNameCandidate(raw: string): string {
  const cleaned = raw
    .replace(/^[oO0Q@()[\]|•·\s\d#%<>+="'“‘~.\\/-]+/, '')
    .replace(/\b(?:open|watch|live)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // If radio+jersey OCR left junk tokens ahead of a Proper Name (e.g. "Sp James Cook" or "ge Matthew Golden"),
  // strip leading short lowercase/symbol tokens until we hit a plausible capitalized name token
  const tokens = cleaned.split(/\s+/);
  while (tokens.length > 2) {
    const first = tokens[0]!;
    if (/^[a-z<%>+=~*'"\d]{1,3}$/.test(first) || !/^[A-Z]/.test(first)) {
      tokens.shift();
    } else {
      break;
    }
  }
  return tokens.join(' ').trim();
}

function parseTeamOrGameLine(
  line: string,
  defaultSport: ParlaySport
): Omit<ParlayLeg, 'id'> | null {
  // Game total: "Over 47.5" / "Under 224.5" (no player stat)
  const gameOu = /^(over|under)\s+(\d+(?:\.\d+)?)(?:\s+points?)?$/i.exec(line);
  if (gameOu) {
    const dir = gameOu[1]!.toLowerCase() === 'under' ? 'under' : 'over';
    return {
      sport: defaultSport,
      statType: dir === 'under' ? 'total_under' : 'total_over',
      target: Number(gameOu[2]),
      direction: dir,
      rawText: line,
    };
  }

  // Spread: "Chiefs -3.5", "BUF +2.5", "Green Bay Packers -6.5"
  const spreadMatch = /^(.+?)\s+([+-]\d+(?:\.\d+)?)$/.exec(line);
  if (spreadMatch && !/parlay|pick|odds|boost|wager|pay/i.test(line)) {
    const teamRaw = spreadMatch[1]!.trim();
    const target = Number(spreadMatch[2]);
    let abbr: string | undefined;
    if (/^[A-Za-z]{2,4}$/.test(teamRaw) && isKnownTeamAbbr(teamRaw)) {
      abbr = canonicalAbbr(teamRaw);
    } else {
      for (const [re, a] of TEAM_NAME_TO_ABBR) {
        if (re.test(teamRaw)) {
          abbr = a;
          break;
        }
      }
    }
    if (abbr && Number.isFinite(target) && Math.abs(target) < 80) {
      return {
        sport: defaultSport,
        teamAbbr: abbr,
        statType: 'spread',
        target,
        direction: 'over',
        rawText: line,
      };
    }
  }

  // Moneyline: "Packers ML", "Green Bay Moneyline"
  const mlMatch = /^(.+?)\s+(?:ml|money\s*line)$/i.exec(line);
  if (mlMatch) {
    const teamRaw = mlMatch[1]!.trim();
    let abbr: string | undefined;
    if (/^[A-Za-z]{2,4}$/.test(teamRaw) && isKnownTeamAbbr(teamRaw)) {
      abbr = canonicalAbbr(teamRaw);
    } else {
      for (const [re, a] of TEAM_NAME_TO_ABBR) {
        if (re.test(teamRaw)) {
          abbr = a;
          break;
        }
      }
    }
    if (abbr) {
      return {
        sport: defaultSport,
        teamAbbr: abbr,
        statType: 'moneyline',
        target: 1,
        direction: 'over',
        rawText: line,
      };
    }
  }

  return null;
}

/**
 * Parses DraftKings bet slip text (OCR output or pasted slip text) into a
 * structured parlay with typed legs ready for live boxscore tracking.
 */
export function parseDraftKingsSlipText(rawText: string): ParsedDraftKingsSlip {
  const rawLines = rawText
    .split(/\r?\n/)
    .map(cleanOcrLine)
    .filter((l) => l.length > 0);

  const warnings: string[] = [];
  let title = '';
  let isSgp = false;
  let oddsText: string | undefined;
  let boostLabel: string | undefined;
  let wagerUsd: number | undefined;
  let toPayUsd: number | undefined;

  for (const line of rawLines.slice(0, 10)) {
    if (/\bsgp\b|\bsame game parlay\b/i.test(line)) {
      isSgp = true;
    }
    const pickMatch = /(\d+\s*Pick\s*Parlay|\bSGP\b.*?Parlay|\bParlay\b)/i.exec(line);
    if (!title && pickMatch) {
      const cleanedTitle = pickMatch[1]!.replace(/\s{2,}/g, ' ').trim();
      if (cleanedTitle) {
        title = isSgp && !/sgp/i.test(cleanedTitle) ? `SGP · ${cleanedTitle}` : cleanedTitle;
      }
    }
    const oddsMatches = line.match(/[+-]\d{3,6}/g);
    if (oddsMatches && oddsMatches.length > 0 && !/parlay boost/i.test(line)) {
      // DraftKings displays struck-through pre-boost odds followed by boosted odds; keep the final value
      oddsText = oddsMatches[oddsMatches.length - 1];
    }
    const wagerMatch = /wager[:\s]*\$?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i.exec(line);
    if (wagerMatch) {
      wagerUsd = Number(wagerMatch[1]!.replace(/,/g, ''));
    }
    const payMatch = /to\s*pay[:\s]*\$?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i.exec(line);
    if (payMatch) {
      toPayUsd = Number(payMatch[1]!.replace(/,/g, ''));
    }
    const boostMatch = /(\+?\d+%\s*Parlay\s*Boost)/i.exec(line);
    if (boostMatch) {
      boostLabel = boostMatch[1]!;
    }
  }

  const matchupTeams = extractMatchupFromText(rawLines);
  const summaryHints = extractSummaryHintTargets(rawLines);
  const contentLines = rawLines.filter((l) => !isNoiseLine(l));

  const legs: Array<Omit<ParlayLeg, 'id'> & { sportHint?: ParlaySport }> = [];
  const sportVotes: Record<ParlaySport, number> = {
    nfl: 0,
    nba: 0,
    mlb: 0,
    nhl: 0,
    ncaaf: 0,
    ncaab: 0,
  };

  for (let i = 0; i < contentLines.length; i++) {
    const line = contentLines[i]!;
    const next = i + 1 < contentLines.length ? contentLines[i + 1]! : '';

    // Skip matchup footer line once we've reached it
    if (matchupTeams && /\btoday\b|\bwatch\b|@/i.test(line) && line.toUpperCase().includes(matchupTeams[0])) {
      continue;
    }

    // Pattern 1: Leading threshold ("50+", "Over 249.5", etc.)
    const thr = parseThresholdLine(line);
    if (thr) {
      if (thr.remainder) {
        // Inline: "50+ Josh Jacobs Rushing + Receiving Yards" or "Over 249.5 Patrick Mahomes Passing Yards"
        const statMatch = matchStatInText(thr.remainder);
        if (statMatch) {
          if (statMatch.sportHint) sportVotes[statMatch.sportHint] += 2;
          legs.push({
            sport: statMatch.sportHint ?? 'nfl',
            playerName: cleanPlayerNameCandidate(statMatch.playerName) || undefined,
            matchupTeams,
            statType: statMatch.statType,
            target: thr.target,
            direction: thr.direction,
            rawText: line,
            sportHint: statMatch.sportHint,
          });
          continue;
        }
      } else if (next) {
        // Two-line DraftKings SGP format: Line 1 = "50+", Line 2 = "Josh Jacobs Rushing + Receiving Yards"
        const nextStat = matchStatInText(next);
        if (nextStat && nextStat.playerName.length >= 2) {
          if (nextStat.sportHint) sportVotes[nextStat.sportHint] += 2;
          legs.push({
            sport: nextStat.sportHint ?? 'nfl',
            playerName: cleanPlayerNameCandidate(nextStat.playerName),
            matchupTeams,
            statType: nextStat.statType,
            target: thr.target,
            direction: thr.direction,
            rawText: `${line} ${next}`,
            sportHint: nextStat.sportHint,
          });
          i++; // consumed next
          continue;
        }
      }
    }

    // Pattern 2: Player name + stat on one line (e.g. "Josh Jacobs 50+ Rush + Rec Yards" or "James Cook Anytime TD")
    const inlineThr = /^([A-Za-z][A-Za-z.'\-\s]{1,36}?)\s+(\d+(?:\.\d+)?)\+\s+(.+)$/.exec(line);
    if (inlineThr) {
      const statMatch = matchStatInText(inlineThr[3]!);
      if (statMatch) {
        if (statMatch.sportHint) sportVotes[statMatch.sportHint] += 2;
        legs.push({
          sport: statMatch.sportHint ?? 'nfl',
          playerName: cleanPlayerNameCandidate(inlineThr[1]!),
          matchupTeams,
          statType: statMatch.statType,
          target: Number(inlineThr[2]),
          direction: 'over',
          rawText: line,
          sportHint: statMatch.sportHint,
        });
        continue;
      }
    }

    const inlineOu = /^([A-Za-z][A-Za-z.'\-\s]{1,36}?)\s+(over|o|under|u)\s+(\d+(?:\.\d+)?)\s+(.+)$/i.exec(
      line
    );
    if (inlineOu) {
      const statMatch = matchStatInText(inlineOu[4]!);
      if (statMatch) {
        if (statMatch.sportHint) sportVotes[statMatch.sportHint] += 2;
        const dir: ParlayDirection = /^u/i.test(inlineOu[2]!) ? 'under' : 'over';
        legs.push({
          sport: statMatch.sportHint ?? 'nfl',
          playerName: cleanPlayerNameCandidate(inlineOu[1]!),
          matchupTeams,
          statType: statMatch.statType,
          target: Number(inlineOu[3]),
          direction: dir,
          rawText: line,
          sportHint: statMatch.sportHint,
        });
        continue;
      }
    }

    // Single-line TD scorer ("Matthew Golden Anytime TD Scorer")
    const inlineStat = matchStatInText(line);
    if (inlineStat && inlineStat.statType === 'anytime_td' && inlineStat.playerName.length >= 2) {
      sportVotes.nfl += 2;
      const tdTargetMatch = /(\d+)\+/.exec(line);
      legs.push({
        sport: 'nfl',
        playerName: cleanPlayerNameCandidate(inlineStat.playerName),
        matchupTeams,
        statType: 'anytime_td',
        target: tdTargetMatch ? Number(tdTargetMatch[1]) : 1,
        direction: 'over',
        rawText: line,
        sportHint: 'nfl',
      });
      continue;
    }

    // Pattern 3: Two-line TD Scorer format (Line 1 = "Matthew Golden", Line 2 = "Anytime TD Scorer")
    if (next && /^(?:anytime|first|1st|last)\s*(?:td|touchdown)\s*(?:scorer)?$/i.test(next)) {
      const candidateName = cleanPlayerNameCandidate(line);
      if (
        candidateName.length >= 3 &&
        !/\b(parlay|wager|pay|boost|sgp|pick)\b/i.test(candidateName) &&
        !/\d{3,}/.test(candidateName)
      ) {
        sportVotes.nfl += 2;
        legs.push({
          sport: 'nfl',
          playerName: candidateName,
          matchupTeams,
          statType: 'anytime_td',
          target: 1,
          direction: 'over',
          rawText: `${candidateName} Anytime TD Scorer`,
          sportHint: 'nfl',
        });
        i++; // consumed next
        continue;
      }
    }

    // Pattern 3b: Standalone stat line whose threshold line above was garbled by OCR (recover target from DraftKings summary row)
    const orphanStat = matchStatInText(line);
    if (
      orphanStat &&
      orphanStat.statType !== 'anytime_td' &&
      orphanStat.playerName.length >= 3
    ) {
      const hintedTarget = summaryHints[legs.length];
      if (hintedTarget !== undefined && hintedTarget !== null && hintedTarget > 0) {
        if (orphanStat.sportHint) sportVotes[orphanStat.sportHint] += 2;
        legs.push({
          sport: orphanStat.sportHint ?? 'nfl',
          playerName: cleanPlayerNameCandidate(orphanStat.playerName),
          matchupTeams,
          statType: orphanStat.statType,
          target: hintedTarget,
          direction: 'over',
          rawText: `${hintedTarget}+ ${line}`,
          sportHint: orphanStat.sportHint,
        });
        continue;
      }
    }

    // Pattern 4: Game line (Moneyline, Spread, Game Total)
    const gameLeg = parseTeamOrGameLine(line, 'nfl');
    if (gameLeg) {
      legs.push({ ...gameLeg, matchupTeams });
    }
  }

  // Pick inferred sport
  let inferredSport: ParlaySport = 'nfl';
  let bestVotes = 0;
  for (const [sport, votes] of Object.entries(sportVotes) as Array<[ParlaySport, number]>) {
    if (votes > bestVotes) {
      bestVotes = votes;
      inferredSport = sport;
    }
  }
  if (bestVotes === 0 && matchupTeams) {
    const [a, b] = matchupTeams;
    if (NBA_TEAMS.has(a) && NBA_TEAMS.has(b) && !(NFL_TEAMS.has(a) && NFL_TEAMS.has(b))) {
      inferredSport = 'nba';
    } else if (NHL_TEAMS.has(a) && NHL_TEAMS.has(b) && !(NFL_TEAMS.has(a) && NFL_TEAMS.has(b))) {
      inferredSport = 'nhl';
    }
  }

  const finalLegs: ParlayLeg[] = legs.map((leg, idx) => ({
    id: `leg-${idx + 1}`,
    sport: leg.sportHint ?? inferredSport,
    playerName: leg.playerName,
    teamAbbr: leg.teamAbbr,
    matchupTeams: leg.matchupTeams,
    statType: leg.statType,
    target: leg.target,
    direction: leg.direction,
    rawText: leg.rawText,
  }));

  if (finalLegs.length === 0) {
    warnings.push('No parlay legs detected cleanly — edit or add legs manually before saving.');
  }

  return {
    title: title || `${finalLegs.length > 0 ? `${finalLegs.length} Pick ` : ''}Parlay`,
    sport: inferredSport,
    isSgp,
    oddsText,
    boostLabel,
    wagerUsd,
    toPayUsd,
    matchupTeams,
    legs: finalLegs,
    warnings,
  };
}
