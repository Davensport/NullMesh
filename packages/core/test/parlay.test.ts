import { describe, expect, it } from 'vitest';
import {
  evaluateParlay,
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
});
