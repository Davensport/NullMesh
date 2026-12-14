import { createRequire } from 'node:module';
import path from 'node:path';
import type { Worker as TesseractWorker } from 'tesseract.js';
import type {
  LiveGameSnapshot,
  LivePlayerStats,
  ParlaySport,
} from '@nullmesh/core';

const requireBase =
  typeof __filename === 'string'
    ? __filename
    : typeof import.meta?.url === 'string'
      ? import.meta.url
      : path.join(process.cwd(), 'package.json');
const nodeRequire = createRequire(requireBase);

const SPORT_ENDPOINTS: Record<ParlaySport, string> = {
  nfl: 'football/nfl',
  ncaaf: 'football/college-football',
  nba: 'basketball/nba',
  ncaab: 'basketball/mens-college-basketball',
  mlb: 'baseball/mlb',
  nhl: 'hockey/nhl',
};

let ocrWorkerPromise: Promise<TesseractWorker> | null = null;
const postGameBoxscoreCache = new Map<string, { fetchedAtMs: number; players: LivePlayerStats[] }>();

function resolveEngLangPath(): string {
  try {
    const pkg = nodeRequire('@tesseract.js-data/eng') as { langPath?: string };
    if (pkg?.langPath) return pkg.langPath;
  } catch {
    // Fallback below
  }
  const entry = nodeRequire.resolve('@tesseract.js-data/eng/package.json');
  return path.join(path.dirname(entry), '4.0.0');
}

async function getOcrWorker(): Promise<TesseractWorker> {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = (async () => {
      const tesseract = await import('tesseract.js');
      const langPath = resolveEngLangPath();
      const worker = await tesseract.createWorker('eng', 1, {
        langPath,
        cacheMethod: 'none',
        gzip: true,
      });
      await worker.setParameters({
        preserve_interword_spaces: '1',
      });
      return worker;
    })().catch((err) => {
      ocrWorkerPromise = null;
      throw err;
    });
  }
  return ocrWorkerPromise;
}

export async function shutdownParlayOcrWorker(): Promise<void> {
  postGameBoxscoreCache.clear();
  const pending = ocrWorkerPromise;
  ocrWorkerPromise = null;
  if (!pending) return;
  try {
    const worker = await pending;
    await worker.terminate();
  } catch {
    // Ignore shutdown errors
  }
}

export async function recognizeParlayImage(
  pngBytes: Uint8Array
): Promise<{ ok: boolean; text: string; error?: string }> {
  try {
    if (!pngBytes || pngBytes.byteLength === 0) {
      return { ok: false, text: '', error: 'Empty image buffer' };
    }
    if (pngBytes.byteLength > 20 * 1024 * 1024) {
      return { ok: false, text: '', error: 'Image too large (max 20 MB)' };
    }
    const worker = await getOcrWorker();
    const res = await worker.recognize(Buffer.from(pngBytes));
    return { ok: true, text: res?.data?.text ?? '' };
  } catch (err) {
    return {
      ok: false,
      text: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/gi, '')
    .replace(/[^a-z\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseIntStat(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(String(raw).trim());
  return Number.isFinite(n) ? n : 0;
}

function parseMadeAttemptLeft(raw: string | undefined): number {
  if (!raw) return 0;
  const part = String(raw).split(/[-/]/)[0];
  return parseIntStat(part);
}

function parseEspnBoxscorePlayers(summaryData: unknown): LivePlayerStats[] {
  const summary = summaryData as {
    boxscore?: {
      players?: Array<{
        team?: { abbreviation?: string };
        statistics?: Array<{
          name?: string;
          labels?: string[];
          keys?: string[];
          athletes?: Array<{
            athlete?: { id?: string; displayName?: string; shortName?: string };
            stats?: string[];
          }>;
        }>;
      }>;
    };
  };

  const teams = summary?.boxscore?.players;
  if (!Array.isArray(teams)) return [];

  const byId = new Map<string, LivePlayerStats>();

  for (const teamBlock of teams) {
    const teamAbbr = (teamBlock.team?.abbreviation ?? '').toUpperCase();
    const categories = teamBlock.statistics;
    if (!Array.isArray(categories)) continue;

    for (const cat of categories) {
      const catName = (cat.name ?? '').toLowerCase();
      const labels = (cat.labels ?? []).map((l) => l.toUpperCase());
      const keys = (cat.keys ?? []).map((k) => k.toLowerCase());
      const athletes = cat.athletes;
      if (!Array.isArray(athletes)) continue;

      for (const row of athletes) {
        const displayName = row.athlete?.displayName?.trim();
        if (!displayName) continue;
        const playerId = row.athlete?.id ? String(row.athlete.id) : `${teamAbbr}:${displayName}`;
        const rawStats = row.stats ?? [];

        let entry = byId.get(playerId);
        if (!entry) {
          entry = {
            playerId,
            name: displayName,
            normalizedName: normalizeName(displayName),
            teamAbbr,
          };
          byId.set(playerId, entry);
        }

        const getByLabelOrKey = (labelCandidates: string[], keyCandidates: string[] = []): string | undefined => {
          for (const lc of labelCandidates) {
            const idx = labels.indexOf(lc.toUpperCase());
            if (idx !== -1 && idx < rawStats.length) return rawStats[idx];
          }
          for (const kc of keyCandidates) {
            const idx = keys.indexOf(kc.toLowerCase());
            if (idx !== -1 && idx < rawStats.length) return rawStats[idx];
          }
          return undefined;
        };

        if (catName === 'passing') {
          entry.passingYards = parseIntStat(getByLabelOrKey(['YDS'], ['passingyards']));
          entry.passingTds = parseIntStat(getByLabelOrKey(['TD'], ['passingtouchdowns']));
          entry.passingInterceptions = parseIntStat(getByLabelOrKey(['INT'], ['interceptions']));
        } else if (catName === 'rushing') {
          entry.rushingYards = parseIntStat(getByLabelOrKey(['YDS'], ['rushingyards']));
          entry.rushingTds = parseIntStat(getByLabelOrKey(['TD'], ['rushingtouchdowns']));
        } else if (catName === 'receiving') {
          entry.receptions = parseIntStat(getByLabelOrKey(['REC'], ['receptions']));
          entry.receivingYards = parseIntStat(getByLabelOrKey(['YDS'], ['receivingyards']));
          entry.receivingTds = parseIntStat(getByLabelOrKey(['TD'], ['receivingtouchdowns']));
        } else if (catName === 'kickreturns' || catName === 'puntreturns') {
          entry.returnTds = (entry.returnTds ?? 0) + parseIntStat(getByLabelOrKey(['TD']));
        } else if (catName === 'skaters' || catName === 'forwards' || catName === 'defenses') {
          entry.goals = parseIntStat(getByLabelOrKey(['G'], ['goals']));
          entry.hockeyAssists = parseIntStat(getByLabelOrKey(['A'], ['assists']));
          entry.shotsOnGoal = parseIntStat(getByLabelOrKey(['S', 'SOG'], ['shotstotal']));
        } else if (catName === 'goalies') {
          entry.saves = parseIntStat(getByLabelOrKey(['SV'], ['saves']));
        } else if (catName === 'batting') {
          entry.hits = parseIntStat(getByLabelOrKey(['H'], ['hits']));
          entry.homeRuns = parseIntStat(getByLabelOrKey(['HR'], ['homeruns']));
          entry.rbis = parseIntStat(getByLabelOrKey(['RBI'], ['rbis']));
          entry.totalBases = parseIntStat(getByLabelOrKey(['TB'], ['totalbases']));
        } else if (catName === 'pitching') {
          entry.strikeouts = parseIntStat(getByLabelOrKey(['SO', 'K'], ['strikeouts']));
        } else {
          // Basketball / generic athlete stat line
          const pts = getByLabelOrKey(['PTS'], ['points']);
          const reb = getByLabelOrKey(['REB'], ['rebounds']);
          const ast = getByLabelOrKey(['AST'], ['assists']);
          const threePt = getByLabelOrKey(['3PT'], ['threepointfieldgoalsmade-threepointfieldgoalsattempted']);
          const stl = getByLabelOrKey(['STL'], ['steals']);
          const blk = getByLabelOrKey(['BLK'], ['blocks']);
          if (pts !== undefined) entry.points = parseIntStat(pts);
          if (reb !== undefined) entry.rebounds = parseIntStat(reb);
          if (ast !== undefined) entry.assists = parseIntStat(ast);
          if (threePt !== undefined) entry.threesMade = parseMadeAttemptLeft(threePt);
          if (stl !== undefined) entry.steals = parseIntStat(stl);
          if (blk !== undefined) entry.blocks = parseIntStat(blk);
        }
      }
    }
  }

  return Array.from(byId.values());
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 10_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'NullMesh/1.0',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLiveSportsSnapshot(
  sports: ParlaySport[]
): Promise<{ games: LiveGameSnapshot[]; fetchedAtMs: number; errors: string[] }> {
  const uniqueSports = Array.from(new Set(sports.length > 0 ? sports : (['nfl'] as ParlaySport[])));
  const games: LiveGameSnapshot[] = [];
  const errors: string[] = [];
  const now = Date.now();

  await Promise.all(
    uniqueSports.map(async (sport) => {
      const pathPart = SPORT_ENDPOINTS[sport];
      if (!pathPart) return;
      try {
        const scoreboardUrl = `https://site.api.espn.com/apis/site/v2/sports/${pathPart}/scoreboard`;
        const data = (await fetchJsonWithTimeout(scoreboardUrl)) as {
          events?: Array<{
            id?: string;
            shortName?: string;
            status?: {
              type?: {
                state?: 'pre' | 'in' | 'post';
                shortDetail?: string;
              };
            };
            competitions?: Array<{
              competitors?: Array<{
                homeAway?: 'home' | 'away';
                score?: string;
                team?: { abbreviation?: string };
              }>;
            }>;
          }>;
        };

        const events = data?.events ?? [];
        const parsedEvents = await Promise.all(
          events.map(async (ev): Promise<LiveGameSnapshot | null> => {
            const eventId = ev.id ? String(ev.id) : '';
            if (!eventId) return null;
            const state = ev.status?.type?.state ?? 'pre';
            const statusDetail = ev.status?.type?.shortDetail ?? (state === 'pre' ? 'Scheduled' : state);
            const comp = ev.competitions?.[0];
            const competitors = comp?.competitors ?? [];
            const away = competitors.find((c) => c.homeAway === 'away') ?? competitors[1];
            const home = competitors.find((c) => c.homeAway === 'home') ?? competitors[0];
            const awayAbbr = (away?.team?.abbreviation ?? 'AWAY').toUpperCase();
            const homeAbbr = (home?.team?.abbreviation ?? 'HOME').toUpperCase();
            const awayScore = Number(away?.score ?? 0) || 0;
            const homeScore = Number(home?.score ?? 0) || 0;

            let players: LivePlayerStats[] = [];
            if (state === 'in' || state === 'post') {
              const cacheKey = `${sport}:${eventId}`;
              const cached = postGameBoxscoreCache.get(cacheKey);
              if (state === 'post' && cached && now - cached.fetchedAtMs < 5 * 60_000) {
                players = cached.players;
              } else {
                try {
                  const summaryUrl = `https://site.api.espn.com/apis/site/v2/sports/${pathPart}/summary?event=${encodeURIComponent(eventId)}`;
                  const summary = await fetchJsonWithTimeout(summaryUrl);
                  players = parseEspnBoxscorePlayers(summary);
                  if (state === 'post') {
                    postGameBoxscoreCache.set(cacheKey, { fetchedAtMs: now, players });
                  }
                } catch {
                  // Leave players empty if individual summary transiently fails
                }
              }
            }

            return {
              eventId,
              sport,
              state,
              statusDetail,
              shortName: ev.shortName ?? `${awayAbbr} @ ${homeAbbr}`,
              awayAbbr,
              awayScore,
              homeAbbr,
              homeScore,
              players,
            };
          })
        );

        for (const g of parsedEvents) {
          if (g) games.push(g);
        }
      } catch (err) {
        errors.push(`${sport.toUpperCase()}: ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );

  return { games, fetchedAtMs: Date.now(), errors };
}
