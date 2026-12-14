export type ParlaySport = 'nfl' | 'nba' | 'mlb' | 'nhl' | 'ncaaf' | 'ncaab';

export type ParlayStatType =
  | 'moneyline'
  | 'spread'
  | 'total_over'
  | 'total_under'
  | 'passing_yards'
  | 'passing_tds'
  | 'rushing_yards'
  | 'receiving_yards'
  | 'receptions'
  | 'rush_rec_yards'
  | 'pass_rush_yards'
  | 'anytime_td'
  | 'interceptions'
  | 'points'
  | 'rebounds'
  | 'assists'
  | 'threes'
  | 'pra'
  | 'pr'
  | 'pa'
  | 'ra'
  | 'steals'
  | 'blocks'
  | 'goals'
  | 'hockey_assists'
  | 'shots_on_goal'
  | 'saves'
  | 'hits'
  | 'strikeouts'
  | 'home_runs'
  | 'rbis'
  | 'total_bases';

export type ParlayDirection = 'over' | 'under';

export interface ParlayLeg {
  id: string;
  sport: ParlaySport;
  playerName?: string;
  teamAbbr?: string;
  matchupTeams?: [string, string];
  statType: ParlayStatType;
  target: number;
  direction: ParlayDirection;
  rawText?: string;
}

export interface TrackedParlay {
  id: string;
  ownerPeerId: string;
  ownerName: string;
  title: string;
  sport: ParlaySport;
  isSgp?: boolean;
  boostLabel?: string;
  oddsText?: string;
  wagerUsd?: number;
  toPayUsd?: number;
  matchupTeams?: [string, string];
  legs: ParlayLeg[];
  createdAtMs: number;
}

export interface LivePlayerStats {
  playerId: string;
  name: string;
  normalizedName: string;
  teamAbbr: string;
  passingYards?: number;
  passingTds?: number;
  passingInterceptions?: number;
  rushingYards?: number;
  rushingTds?: number;
  receivingYards?: number;
  receivingTds?: number;
  receptions?: number;
  returnTds?: number;
  points?: number;
  rebounds?: number;
  assists?: number;
  threesMade?: number;
  steals?: number;
  blocks?: number;
  goals?: number;
  hockeyAssists?: number;
  shotsOnGoal?: number;
  saves?: number;
  hits?: number;
  strikeouts?: number;
  homeRuns?: number;
  rbis?: number;
  totalBases?: number;
}

export interface LiveGameSnapshot {
  eventId: string;
  sport: ParlaySport;
  state: 'pre' | 'in' | 'post';
  statusDetail: string;
  shortName: string;
  awayAbbr: string;
  awayScore: number;
  homeAbbr: string;
  homeScore: number;
  players: LivePlayerStats[];
}

export interface ParlayFeedState {
  active: boolean;
  hostPeerId: string | null;
  hostDisplayName: string | null;
  games: LiveGameSnapshot[];
  fetchedAtMs: number | null;
  refreshing: boolean;
  error: string | null;
}

export type LegLiveStatus =
  | 'pending'
  | 'live_hitting'
  | 'live_sweating'
  | 'cashed'
  | 'busted'
  | 'push';

export interface LegLiveEvaluation {
  legId: string;
  status: LegLiveStatus;
  currentValue: number | null;
  target: number;
  progressRatio: number;
  game?: LiveGameSnapshot;
  matchedPlayerName?: string;
  detailText: string;
}

export interface ParlayLiveEvaluation {
  parlayId: string;
  overallStatus: LegLiveStatus;
  cashedCount: number;
  hittingCount: number;
  bustedCount: number;
  totalLegs: number;
  legs: LegLiveEvaluation[];
}

export interface ParsedDraftKingsSlip {
  title: string;
  sport: ParlaySport;
  isSgp: boolean;
  oddsText?: string;
  boostLabel?: string;
  wagerUsd?: number;
  toPayUsd?: number;
  matchupTeams?: [string, string];
  legs: ParlayLeg[];
  warnings: string[];
}

export const PARLAY_STAT_LABELS: Record<ParlayStatType, string> = {
  moneyline: 'Moneyline',
  spread: 'Spread',
  total_over: 'Total Over',
  total_under: 'Total Under',
  passing_yards: 'Passing Yards',
  passing_tds: 'Passing TDs',
  rushing_yards: 'Rushing Yards',
  receiving_yards: 'Receiving Yards',
  receptions: 'Receptions',
  rush_rec_yards: 'Rush + Rec Yards',
  pass_rush_yards: 'Pass + Rush Yards',
  anytime_td: 'Anytime TD',
  interceptions: 'Interceptions',
  points: 'Points',
  rebounds: 'Rebounds',
  assists: 'Assists',
  threes: '3-Pointers Made',
  pra: 'Pts + Reb + Ast',
  pr: 'Pts + Reb',
  pa: 'Pts + Ast',
  ra: 'Reb + Ast',
  steals: 'Steals',
  blocks: 'Blocks',
  goals: 'Goals',
  hockey_assists: 'Assists',
  shots_on_goal: 'Shots on Goal',
  saves: 'Goalie Saves',
  hits: 'Hits',
  strikeouts: 'Strikeouts',
  home_runs: 'Home Runs',
  rbis: 'RBIs',
  total_bases: 'Total Bases',
};
