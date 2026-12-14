import {
  PARLAY_STAT_LABELS,
  type LegLiveEvaluation,
  type LegLiveStatus,
  type LiveGameSnapshot,
  type LivePlayerStats,
  type ParlayLeg,
  type ParlayLiveEvaluation,
  type ParlayStatType,
  type TrackedParlay,
} from './parlayTypes.js';

export function normalizePlayerName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/gi, '')
    .replace(/[^a-z\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const MONOTONIC_OVER_STATS = new Set<ParlayStatType>([
  'anytime_td',
  'passing_tds',
  'receptions',
  'interceptions',
  'points',
  'rebounds',
  'assists',
  'threes',
  'pra',
  'pr',
  'pa',
  'ra',
  'steals',
  'blocks',
  'goals',
  'hockey_assists',
  'shots_on_goal',
  'saves',
  'hits',
  'strikeouts',
  'home_runs',
  'rbis',
  'total_bases',
]);

function extractPlayerStatValue(stats: LivePlayerStats, statType: ParlayStatType): number {
  switch (statType) {
    case 'passing_yards':
      return stats.passingYards ?? 0;
    case 'passing_tds':
      return stats.passingTds ?? 0;
    case 'rushing_yards':
      return stats.rushingYards ?? 0;
    case 'receiving_yards':
      return stats.receivingYards ?? 0;
    case 'receptions':
      return stats.receptions ?? 0;
    case 'rush_rec_yards':
      return (stats.rushingYards ?? 0) + (stats.receivingYards ?? 0);
    case 'pass_rush_yards':
      return (stats.passingYards ?? 0) + (stats.rushingYards ?? 0);
    case 'anytime_td':
      return (stats.rushingTds ?? 0) + (stats.receivingTds ?? 0) + (stats.returnTds ?? 0);
    case 'interceptions':
      return stats.passingInterceptions ?? 0;
    case 'points':
      return stats.points ?? 0;
    case 'rebounds':
      return stats.rebounds ?? 0;
    case 'assists':
      return stats.assists ?? 0;
    case 'threes':
      return stats.threesMade ?? 0;
    case 'pra':
      return (stats.points ?? 0) + (stats.rebounds ?? 0) + (stats.assists ?? 0);
    case 'pr':
      return (stats.points ?? 0) + (stats.rebounds ?? 0);
    case 'pa':
      return (stats.points ?? 0) + (stats.assists ?? 0);
    case 'ra':
      return (stats.rebounds ?? 0) + (stats.assists ?? 0);
    case 'steals':
      return stats.steals ?? 0;
    case 'blocks':
      return stats.blocks ?? 0;
    case 'goals':
      return stats.goals ?? 0;
    case 'hockey_assists':
      return stats.hockeyAssists ?? 0;
    case 'shots_on_goal':
      return stats.shotsOnGoal ?? 0;
    case 'saves':
      return stats.saves ?? 0;
    case 'hits':
      return stats.hits ?? 0;
    case 'strikeouts':
      return stats.strikeouts ?? 0;
    case 'home_runs':
      return stats.homeRuns ?? 0;
    case 'rbis':
      return stats.rbis ?? 0;
    case 'total_bases':
      return stats.totalBases ?? 0;
    default:
      return 0;
  }
}

function gameMatchesTeams(
  game: LiveGameSnapshot,
  teams?: [string, string],
  singleTeam?: string
): boolean {
  const away = game.awayAbbr.toUpperCase();
  const home = game.homeAbbr.toUpperCase();
  if (singleTeam) {
    const t = singleTeam.toUpperCase();
    if (away !== t && home !== t) return false;
  }
  if (teams) {
    const a = teams[0].toUpperCase();
    const b = teams[1].toUpperCase();
    return (away === a || home === a) && (away === b || home === b);
  }
  return true;
}

function findMatchingPlayer(
  targetName: string,
  games: readonly LiveGameSnapshot[],
  matchupTeams?: [string, string]
): { game: LiveGameSnapshot; player: LivePlayerStats } | null {
  const normTarget = normalizePlayerName(targetName);
  if (!normTarget) return null;
  const parts = normTarget.split(' ');
  const firstInitial = parts[0]?.[0] ?? '';
  const lastName = parts[parts.length - 1] ?? '';

  const orderedGames = [...games].sort((a, b) => {
    const aMatch = matchupTeams && gameMatchesTeams(a, matchupTeams) ? 1 : 0;
    const bMatch = matchupTeams && gameMatchesTeams(b, matchupTeams) ? 1 : 0;
    return bMatch - aMatch;
  });

  // Exact normalized match first
  for (const game of orderedGames) {
    for (const p of game.players) {
      if (p.normalizedName === normTarget) {
        return { game, player: p };
      }
    }
  }

  // Fuzzy match: same last name + matching first initial (handles D.J. vs DJ, Jr., slight OCR typos)
  for (const game of orderedGames) {
    if (matchupTeams && !gameMatchesTeams(game, matchupTeams)) continue;
    for (const p of game.players) {
      const pParts = p.normalizedName.split(' ');
      const pFirstInit = pParts[0]?.[0] ?? '';
      const pLast = pParts[pParts.length - 1] ?? '';
      if (pLast === lastName && pFirstInit === firstInitial) {
        return { game, player: p };
      }
    }
  }

  return null;
}

export function evaluateParlayLeg(
  leg: ParlayLeg,
  games: readonly LiveGameSnapshot[],
  fallbackMatchup?: [string, string]
): LegLiveEvaluation {
  const sportGames = games.filter((g) => g.sport === leg.sport);
  const effectiveMatchup = leg.matchupTeams ?? fallbackMatchup;

  if (
    leg.statType === 'moneyline' ||
    leg.statType === 'spread' ||
    leg.statType === 'total_over' ||
    leg.statType === 'total_under'
  ) {
    const game = sportGames.find((g) => gameMatchesTeams(g, effectiveMatchup, leg.teamAbbr));
    if (!game) {
      return {
        legId: leg.id,
        status: 'pending',
        currentValue: null,
        target: leg.target,
        progressRatio: 0,
        detailText: `Waiting for ${leg.teamAbbr ?? 'game'} feed`,
      };
    }

    if (leg.statType === 'total_over' || leg.statType === 'total_under') {
      const total = game.awayScore + game.homeScore;
      const isOver = leg.statType === 'total_over';
      const hitting = isOver ? total > leg.target : total < leg.target;
      let status: LegLiveStatus = 'pending';
      if (game.state === 'post') {
        status = total === leg.target ? 'push' : hitting ? 'cashed' : 'busted';
      } else if (game.state === 'in') {
        if (isOver && total > leg.target) status = 'cashed';
        else status = hitting ? 'live_hitting' : 'live_sweating';
      }
      return {
        legId: leg.id,
        status,
        currentValue: total,
        target: leg.target,
        progressRatio: Math.max(0, Math.min(1, total / Math.max(1, leg.target))),
        game,
        detailText: `${total} / ${leg.target} pts · ${game.statusDetail}`,
      };
    }

    const teamUpper = (leg.teamAbbr ?? '').toUpperCase();
    const isAway = game.awayAbbr.toUpperCase() === teamUpper;
    const teamScore = isAway ? game.awayScore : game.homeScore;
    const oppScore = isAway ? game.homeScore : game.awayScore;
    const margin = teamScore - oppScore;
    const neededMargin = leg.statType === 'moneyline' ? 0 : -leg.target;
    const adjusted = margin + (leg.statType === 'spread' ? leg.target : 0);

    let status: LegLiveStatus = 'pending';
    if (game.state === 'post') {
      status = adjusted === 0 ? 'push' : adjusted > 0 ? 'cashed' : 'busted';
    } else if (game.state === 'in') {
      status = adjusted > 0 ? 'live_hitting' : 'live_sweating';
    }
    return {
      legId: leg.id,
      status,
      currentValue: margin,
      target: leg.target,
      progressRatio: status === 'cashed' || status === 'live_hitting' ? 1 : 0.35,
      game,
      detailText: `${teamUpper} ${teamScore}-${oppScore} (${leg.statType === 'spread' ? `${leg.target >= 0 ? '+' : ''}${leg.target}` : 'ML'}${neededMargin ? '' : ''}) · ${game.statusDetail}`,
    };
  }

  // Player prop
  if (leg.playerName) {
    const matched = findMatchingPlayer(leg.playerName, sportGames, effectiveMatchup);
    if (matched) {
      const { game, player } = matched;
      const val = extractPlayerStatValue(player, leg.statType);
      const isOver = leg.direction === 'over';
      const metTarget = isOver ? val >= leg.target : val < leg.target;

      let status: LegLiveStatus = 'pending';
      if (game.state === 'post') {
        status = metTarget ? 'cashed' : 'busted';
      } else if (game.state === 'in') {
        if (isOver && MONOTONIC_OVER_STATS.has(leg.statType) && val >= leg.target) {
          status = 'cashed';
        } else {
          status = metTarget ? 'live_hitting' : 'live_sweating';
        }
      }

      const ratio =
        leg.target > 0 ? Math.max(0, Math.min(1, val / leg.target)) : metTarget ? 1 : 0;

      return {
        legId: leg.id,
        status,
        currentValue: val,
        target: leg.target,
        progressRatio: ratio,
        game,
        matchedPlayerName: player.name,
        detailText: `${val} / ${leg.target} · ${game.statusDetail}`,
      };
    }
  }

  // Fallback if game is live/pre/post even before player registers a stat row (e.g. 0 catches/pregame)
  const game = sportGames.find((g) => gameMatchesTeams(g, effectiveMatchup, leg.teamAbbr));
  if (game) {
    const isOver = leg.direction === 'over';
    const current = game.state === 'pre' ? null : 0;
    let status: LegLiveStatus = 'pending';
    if (game.state === 'post') {
      status = isOver ? 'busted' : 'cashed';
    } else if (game.state === 'in') {
      status = isOver ? 'live_sweating' : 'live_hitting';
    }
    return {
      legId: leg.id,
      status,
      currentValue: current,
      target: leg.target,
      progressRatio: 0,
      game,
      detailText:
        game.state === 'pre'
          ? game.statusDetail
          : `0 / ${leg.target} (${PARLAY_STAT_LABELS[leg.statType]}) · ${game.statusDetail}`,
    };
  }

  return {
    legId: leg.id,
    status: 'pending',
    currentValue: null,
    target: leg.target,
    progressRatio: 0,
    detailText: effectiveMatchup
      ? `${effectiveMatchup[0]} @ ${effectiveMatchup[1]} · Scheduled`
      : 'Waiting for scoreboard match',
  };
}

export function evaluateParlay(
  parlay: TrackedParlay,
  games: readonly LiveGameSnapshot[]
): ParlayLiveEvaluation {
  const legs = parlay.legs.map((leg) => evaluateParlayLeg(leg, games, parlay.matchupTeams));
  const cashedCount = legs.filter((l) => l.status === 'cashed' || l.status === 'push').length;
  const hittingCount = legs.filter(
    (l) => l.status === 'cashed' || l.status === 'live_hitting'
  ).length;
  const bustedCount = legs.filter((l) => l.status === 'busted').length;

  let overallStatus: LegLiveStatus = 'pending';
  if (bustedCount > 0) {
    overallStatus = 'busted';
  } else if (legs.length > 0 && cashedCount === legs.length) {
    overallStatus = 'cashed';
  } else if (legs.some((l) => l.status === 'live_sweating')) {
    overallStatus = 'live_sweating';
  } else if (legs.some((l) => l.status === 'live_hitting' || l.status === 'cashed')) {
    overallStatus = 'live_hitting';
  }

  return {
    parlayId: parlay.id,
    overallStatus,
    cashedCount,
    hittingCount,
    bustedCount,
    totalLegs: legs.length,
    legs,
  };
}

/**
 * Strips full league boxscores down to only the players referenced by currently
 * tracked parlays while preserving game-level scores/status. Keeps E2EE
 * DataChannel relay payloads small (~few KB instead of 200+ KB).
 */
export function filterLiveGamesForParlays(
  games: readonly LiveGameSnapshot[],
  parlays: readonly TrackedParlay[]
): LiveGameSnapshot[] {
  const exactNames = new Set<string>();
  const initialLastPairs = new Set<string>();

  for (const parlay of parlays) {
    for (const leg of parlay.legs) {
      if (!leg.playerName) continue;
      const norm = normalizePlayerName(leg.playerName);
      if (!norm) continue;
      exactNames.add(norm);
      const parts = norm.split(' ');
      const firstInit = parts[0]?.[0] ?? '';
      const last = parts[parts.length - 1] ?? '';
      if (firstInit && last) {
        initialLastPairs.add(`${firstInit}:${last}`);
      }
    }
  }

  return games.map((game) => ({
    ...game,
    players: game.players.filter((p) => {
      if (exactNames.has(p.normalizedName)) return true;
      const parts = p.normalizedName.split(' ');
      const firstInit = parts[0]?.[0] ?? '';
      const last = parts[parts.length - 1] ?? '';
      return Boolean(firstInit && last && initialLastPairs.has(`${firstInit}:${last}`));
    }),
  }));
}
