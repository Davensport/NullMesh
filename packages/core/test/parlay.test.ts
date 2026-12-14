import { describe, expect, it } from 'vitest';
import {
  evaluateParlay,
  filterLiveGamesForParlays,
  parseDraftKingsSlipText,
  type LiveGameSnapshot,
  type TrackedParlay,
} from '../src/index.js';

describe('DraftKings Parlay Slip Parser & Live Evaluator', () => {
  it('parses the full 10-leg DraftKings SGP slip layout accurately', () => {
    const sampleOcrText = `
SGP 10 Pick Parlay | +3400 +4420 Open
Matthew Golden, 50+, 22+, 40+, 100+, 60+, 60+, 2+, 260+, James Cook
Wager: $10.00 | To Pay: $452.00
+30% Parlay Boost
If the bet is cashed out the boost will be canceled
Matthew Golden
Anytime TD Scorer
50+
Josh Jacobs Rushing + Receiving Yards
22+
Savion Williams Rushing + Receiving Yards
40+
D.J. Moore Receiving Yards
100+
James Cook Rushing + Receiving Yards
60+
Matthew Golden Receiving Yards
60+
Christian Watson Receiving Yards
2+
Jordan Love Passing Touchdowns
260+
Jordan Love Passing Yards
James Cook
Anytime TD Scorer
BUF Today 7:20 PM Watch GB
`;

    const parsed = parseDraftKingsSlipText(sampleOcrText);
    expect(parsed.isSgp).toBe(true);
    expect(parsed.sport).toBe('nfl');
    expect(parsed.oddsText).toBe('+4420');
    expect(parsed.wagerUsd).toBe(10);
    expect(parsed.toPayUsd).toBe(452);
    expect(parsed.boostLabel).toBe('+30% Parlay Boost');
    expect(parsed.matchupTeams).toEqual(['BUF', 'GB']);
    expect(parsed.legs).toHaveLength(10);

    expect(parsed.legs[0]).toMatchObject({
      playerName: 'Matthew Golden',
      statType: 'anytime_td',
      target: 1,
    });
    expect(parsed.legs[1]).toMatchObject({
      playerName: 'Josh Jacobs',
      statType: 'rush_rec_yards',
      target: 50,
    });
    expect(parsed.legs[2]).toMatchObject({
      playerName: 'Savion Williams',
      statType: 'rush_rec_yards',
      target: 22,
    });
    expect(parsed.legs[3]).toMatchObject({
      playerName: 'D.J. Moore',
      statType: 'receiving_yards',
      target: 40,
    });
    expect(parsed.legs[4]).toMatchObject({
      playerName: 'James Cook',
      statType: 'rush_rec_yards',
      target: 100,
    });
    expect(parsed.legs[5]).toMatchObject({
      playerName: 'Matthew Golden',
      statType: 'receiving_yards',
      target: 60,
    });
    expect(parsed.legs[6]).toMatchObject({
      playerName: 'Christian Watson',
      statType: 'receiving_yards',
      target: 60,
    });
    expect(parsed.legs[7]).toMatchObject({
      playerName: 'Jordan Love',
      statType: 'passing_tds',
      target: 2,
    });
    expect(parsed.legs[8]).toMatchObject({
      playerName: 'Jordan Love',
      statType: 'passing_yards',
      target: 260,
    });
    expect(parsed.legs[9]).toMatchObject({
      playerName: 'James Cook',
      statType: 'anytime_td',
      target: 1,
    });
  });

  it('parses NBA single-line props and game lines (ML, Spread, O/U)', () => {
    const nbaText = `
4 Pick Parlay | +685
Wager: $25.00 To Pay: $196.25
LeBron James 25+ Points
Nikola Jokic Over 11.5 Rebounds
Lakers -4.5
Over 224.5
LAL @ DEN
`;
    const parsed = parseDraftKingsSlipText(nbaText);
    expect(parsed.sport).toBe('nba');
    expect(parsed.oddsText).toBe('+685');
    expect(parsed.wagerUsd).toBe(25);
    expect(parsed.toPayUsd).toBe(196.25);
    expect(parsed.matchupTeams).toEqual(['LAL', 'DEN']);
    expect(parsed.legs).toHaveLength(4);
    expect(parsed.legs[0]).toMatchObject({ playerName: 'LeBron James', statType: 'points', target: 25 });
    expect(parsed.legs[1]).toMatchObject({ playerName: 'Nikola Jokic', statType: 'rebounds', target: 11.5, direction: 'over' });
    expect(parsed.legs[2]).toMatchObject({ teamAbbr: 'LAL', statType: 'spread', target: -4.5 });
    expect(parsed.legs[3]).toMatchObject({ statType: 'total_over', target: 224.5 });
  });

  it('evaluates live progress, instant monotonic cash, combo stats, fuzzy D.J. matching, and post-game busts', () => {
    const parlay: TrackedParlay = {
      id: 'p1',
      ownerPeerId: 'peer-1',
      ownerName: 'Davensport',
      title: 'SGP · Sunday Night',
      sport: 'nfl',
      oddsText: '+4420',
      wagerUsd: 10,
      toPayUsd: 452,
      matchupTeams: ['BUF', 'GB'],
      createdAtMs: 1000,
      legs: [
        { id: 'l1', sport: 'nfl', playerName: 'Matthew Golden', statType: 'anytime_td', target: 1, direction: 'over' },
        { id: 'l2', sport: 'nfl', playerName: 'Josh Jacobs', statType: 'rush_rec_yards', target: 50, direction: 'over' },
        { id: 'l3', sport: 'nfl', playerName: 'D.J. Moore', statType: 'receiving_yards', target: 40, direction: 'over' },
        { id: 'l4', sport: 'nfl', playerName: 'Jordan Love', statType: 'passing_tds', target: 2, direction: 'over' },
      ],
    };

    const liveGame: LiveGameSnapshot = {
      eventId: 'evt-1',
      sport: 'nfl',
      state: 'in',
      statusDetail: '4:12 - 3rd',
      shortName: 'BUF @ GB',
      awayAbbr: 'BUF',
      awayScore: 21,
      homeAbbr: 'GB',
      homeScore: 24,
      players: [
        {
          playerId: '1',
          name: 'Matthew Golden',
          normalizedName: 'matthew golden',
          teamAbbr: 'GB',
          receivingYards: 48,
          receivingTds: 1,
        },
        {
          playerId: '2',
          name: 'Josh Jacobs',
          normalizedName: 'josh jacobs',
          teamAbbr: 'GB',
          rushingYards: 39,
          receivingYards: 18,
        },
        {
          playerId: '3',
          name: 'DJ Moore',
          normalizedName: 'dj moore',
          teamAbbr: 'BUF',
          receivingYards: 28,
        },
        {
          playerId: '4',
          name: 'Jordan Love',
          normalizedName: 'jordan love',
          teamAbbr: 'GB',
          passingYards: 210,
          passingTds: 1,
        },
      ],
    };

    const liveEval = evaluateParlay(parlay, [liveGame]);
    expect(liveEval.legs[0]!.status).toBe('cashed'); // Monotonic TD already hit while game is 'in'
    expect(liveEval.legs[1]!.status).toBe('live_hitting'); // 39 + 18 = 57 >= 50
    expect(liveEval.legs[1]!.currentValue).toBe(57);
    expect(liveEval.legs[2]!.status).toBe('live_sweating'); // Fuzzy matched DJ Moore = 28 < 40
    expect(liveEval.legs[3]!.status).toBe('live_sweating'); // 1 < 2
    expect(liveEval.overallStatus).toBe('live_sweating');

    const finalEval = evaluateParlay(parlay, [{ ...liveGame, state: 'post', statusDetail: 'Final' }]);
    expect(finalEval.legs[0]!.status).toBe('cashed');
    expect(finalEval.legs[1]!.status).toBe('cashed');
    expect(finalEval.legs[2]!.status).toBe('busted');
    expect(finalEval.legs[3]!.status).toBe('busted');
    expect(finalEval.overallStatus).toBe('busted');
  });

  it('recovers all 10 legs cleanly from real Tesseract OCR noise on DraftKings dark-mode slips', () => {
    const noisyOcr = `
  10 Pick Parlay | +3400 +4420                an
Matthew Golden, 50+, 22+, 40+, 100+, 60+, 60+, 2+, 260+, James Cook
Wager: $10.00 | To Pay: $452.00
+30% Parlay Boost
If the bet is cashed out the boost will be canceled
o    <p -   Matthew Golden
. Anytime TD Scorer
oO ge   50+
Josh Jacobs Rushing + Receiving Yards
0    Sp. 22+
. Savion Williams Rushing + Receiving Yards
O    U3. 40+
D.J. Moore Receiving Yards
o    C%. 100+
. James Cook Rushing + Receiving Yards
“<7
Oo Cs eo
. Matthew Golden Receiving Yards
O    “9   60+
Christian Watson Receiving Yards
“<n
O    - 10+   2+
Jordan Love Passing Touchdowns
2s
oO “w-   260+
. Jordan Love Passing Yards
0    47   James Cook
. Anytime TD Scorer
#~ BUF           Today 7:20PM             GB G
`;
    const parsed = parseDraftKingsSlipText(noisyOcr);
    expect(parsed.oddsText).toBe('+4420');
    expect(parsed.boostLabel).toBe('+30% Parlay Boost');
    expect(parsed.matchupTeams).toEqual(['BUF', 'GB']);
    expect(parsed.legs).toHaveLength(10);
    expect(parsed.legs.map((l) => [l.playerName, l.statType, l.target])).toEqual([
      ['Matthew Golden', 'anytime_td', 1],
      ['Josh Jacobs', 'rush_rec_yards', 50],
      ['Savion Williams', 'rush_rec_yards', 22],
      ['D.J. Moore', 'receiving_yards', 40],
      ['James Cook', 'rush_rec_yards', 100],
      ['Matthew Golden', 'receiving_yards', 60],
      ['Christian Watson', 'receiving_yards', 60],
      ['Jordan Love', 'passing_tds', 2],
      ['Jordan Love', 'passing_yards', 260],
      ['James Cook', 'anytime_td', 1],
    ]);
  });

  it('parses multi-game 20-pick SGPx slips with leg odds, scoreboards, li prefixes, and tile-overlap duplicates', () => {
    const twentyPickSgpx = `
SGPx 20 Pick Parlay | +2020 Lost
2 Pick SGP, 2 Pick SGP, 2 Pick SGP, 2 Pick SGP, 2 Pick SGP, 2 Pick SGP, 2 Pick SGP, 2 Pick SGP
Wager: $5.00
O 1+ -760
Caleb Williams Passing Touchdowns
Final Q1 Q2 Q3 Q4 T
CHI Bears 10 9 7 0 26
MIA Dolphins 3 10 7 3 23
l+ -584
Shedeur Sanders Passing Touchdowns
ATL Falcons 0 6 0 7 13
CLE Browns 7 10 7 3 27
1+ -500
Bryce Young Passing Touchdowns
NO Saints 7 14 7 7 35
CAR Panthers 14 14 14 10 52
1+ -780
Baker Mayfield Passing Touchdowns
2 Pick SGP | -128
1+
Sam Darnold Passing Touchdowns
1+
J.J. McCarthy Passing Touchdowns
Q4 0:42 NYG @ SEA
2 Pick SGP | -288
1+
Brock Purdy Passing Touchdowns
1+
Matthew Stafford Passing Touchdowns
2 Pick SGP | -264
C.J. Stroud Passing Touchdowns
1+
Jayden Daniels Passing Touchdowns
2 Pick SGP | -649
1+
Patrick Mahomes Passing Touchdowns
1+
Joe Burrow Passing Touchdowns
2 Pick SGP | -370
1+
Josh Allen Passing Touchdowns
1+
Jordan Love Passing Touchdowns
BUF Today 7:20 PM Watch GB
2 Pick SGP | -239
1+
li Bo Nix Passing Touchdowns
1+
Geno Smith Passing Touchdowns
1+
li Bo Nix Passing Touchdowns
1+
Geno Smith Passing Touchdowns
2 Pick SGP | -535
1+
Jared Goff Passing Touchdowns
1+
Cameron Ward Passing Touchdowns
2 Pick SGP | -244
1+
Fernando Mendoza Passing Touchdowns
1+
Justin Herbert Passing Touchdowns
`;

    const parsed = parseDraftKingsSlipText(twentyPickSgpx);
    expect(parsed.isSgp).toBe(true);
    expect(parsed.sport).toBe('nfl');
    expect(parsed.oddsText).toBe('+2020');
    expect(parsed.wagerUsd).toBe(5);
    expect(parsed.matchupTeams).toBeUndefined();
    expect(parsed.legs).toHaveLength(20);
    expect(parsed.legs.map((l) => l.playerName)).toEqual([
      'Caleb Williams',
      'Shedeur Sanders',
      'Bryce Young',
      'Baker Mayfield',
      'Sam Darnold',
      'J.J. McCarthy',
      'Brock Purdy',
      'Matthew Stafford',
      'C.J. Stroud',
      'Jayden Daniels',
      'Patrick Mahomes',
      'Joe Burrow',
      'Josh Allen',
      'Jordan Love',
      'Bo Nix',
      'Geno Smith',
      'Jared Goff',
      'Cameron Ward',
      'Fernando Mendoza',
      'Justin Herbert',
    ]);
    expect(parsed.legs.every((l) => l.statType === 'passing_tds' && l.target === 1)).toBe(true);
  });

  it('filters league boxscores to only tracked parlay players while preserving evaluation results', () => {
    const parlay: TrackedParlay = {
      id: 'p-filter',
      ownerPeerId: 'peer-1',
      ownerName: 'Davensport',
      title: '2 Pick',
      sport: 'nfl',
      matchupTeams: ['BUF', 'GB'],
      createdAtMs: 1000,
      legs: [
        { id: 'l1', sport: 'nfl', playerName: 'D.J. Moore', statType: 'receiving_yards', target: 40, direction: 'over' },
        { id: 'l2', sport: 'nfl', playerName: 'Jordan Love', statType: 'passing_tds', target: 2, direction: 'over' },
      ],
    };

    const fullGames: LiveGameSnapshot[] = [
      {
        eventId: 'evt-1',
        sport: 'nfl',
        state: 'in',
        statusDetail: '4:00 - 3rd',
        shortName: 'BUF @ GB',
        awayAbbr: 'BUF',
        awayScore: 14,
        homeAbbr: 'GB',
        homeScore: 21,
        players: [
          { playerId: '1', name: 'DJ Moore', normalizedName: 'dj moore', teamAbbr: 'BUF', receivingYards: 55 },
          { playerId: '2', name: 'Jordan Love', normalizedName: 'jordan love', teamAbbr: 'GB', passingTds: 2 },
          { playerId: '3', name: 'Random Punter', normalizedName: 'random punter', teamAbbr: 'GB', passingYards: 0 },
          { playerId: '4', name: 'Another Bench Player', normalizedName: 'another bench player', teamAbbr: 'BUF', rushingYards: 12 },
        ],
      },
    ];

    const filtered = filterLiveGamesForParlays(fullGames, [parlay]);
    expect(filtered[0]!.players.map((p) => p.normalizedName)).toEqual(['dj moore', 'jordan love']);

    const evalFiltered = evaluateParlay(parlay, filtered);
    const evalFull = evaluateParlay(parlay, fullGames);
    expect(evalFiltered.overallStatus).toBe(evalFull.overallStatus);
    expect(evalFiltered.cashedCount).toBe(evalFull.cashedCount);
    expect(evalFiltered.hittingCount).toBe(evalFull.hittingCount);
    expect(evalFiltered.bustedCount).toBe(evalFull.bustedCount);
    expect(
      evalFiltered.legs.map(({ game, ...rest }) => ({ ...rest, eventId: game?.eventId }))
    ).toEqual(
      evalFull.legs.map(({ game, ...rest }) => ({ ...rest, eventId: game?.eventId }))
    );
  });
});
