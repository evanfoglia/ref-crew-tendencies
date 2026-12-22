// Ref Crew Tendencies actions.
//
// Data comes from three public sources, fetched server-side on refresh and
// cached as one computed snapshot:
//   1. official.nba.com/referee-assignments — today's crews (posted ~9am ET)
//   2. basketball-reference.com referee register — each official's season
//      game environment (fouls, free throws, points, pace proxy, home splits)
//   3. ESPN scoreboard API — tip times, records, posted total/spread context
//   4. Basketball-Reference official pages — career history vs each team
//      (the "30 Teams" table, since 1996-97), cached per official for a week
//
// A failed refresh keeps the last good snapshot (refreshData) and records why.

import {
  defineAction,
  refreshData,
  refreshStatus,
  refreshStatusSchema,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { desc, inArray, lt } from "drizzle-orm";
import * as schema from "./schema";

const BOARD_KEY = "board";
const STALE_MS = 3 * 60 * 60 * 1000;
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

// ---------------------------------------------------------------------------
// Board shape (also the stored payload shape)
// ---------------------------------------------------------------------------

const refStatSchema = z.object({
  name: z.string(),
  /** Basketball-Reference page id (e.g. "fostesc99r"), for team history. */
  pageId: z.string().nullable(),
  games: z.number(),
  pf: z.number(),
  pfRel: z.number(),
  fta: z.number(),
  ftaRel: z.number(),
  pts: z.number(),
  ptsRel: z.number(),
  fga: z.number(),
  fgaRel: z.number(),
  homeWinPct: z.number(),
  homeFta: z.number(),
  visitorFta: z.number(),
  diffFta: z.number(),
  /** Home-minus-visitor FTA edge relative to the league-average edge. */
  diffFtaRel: z.number(),
  /** Home-minus-visitor PF edge relative to the league-average edge. */
  diffPfRel: z.number(),
});
type RefStat = z.infer<typeof refStatSchema>;

/**
 * Career line for an official (or pooled crew) in games involving one team.
 * Diffs are per 48 minutes, team minus opponent: positive ftaDiff means the
 * team shot more free throws than its opponents; positive pfDiff means the
 * team was called for more fouls than its opponents.
 */
const teamHistorySchema = z.object({
  games: z.number(),
  wins: z.number(),
  losses: z.number(),
  winPct: z.number(),
  teamFta: z.number(),
  oppFta: z.number(),
  ftaDiff: z.number(),
  teamPf: z.number(),
  oppPf: z.number(),
  pfDiff: z.number(),
});
type TeamHistory = z.infer<typeof teamHistorySchema>;

const crewMemberSchema = z.object({
  name: z.string(),
  number: z.number().nullable(),
  role: z.string(),
  stats: refStatSchema.nullable(),
  /** Career history vs tonight's two teams; null when unavailable. */
  history: z
    .object({
      away: teamHistorySchema.nullable(),
      home: teamHistorySchema.nullable(),
    })
    .nullable(),
});

const crewStatsSchema = z.object({
  pf: z.number(),
  fta: z.number(),
  pts: z.number(),
  fga: z.number(),
  homeWinPct: z.number(),
  diffFtaRel: z.number(),
  diffPfRel: z.number(),
  /** Officials with a season sample behind the averages. */
  refsWithData: z.number(),
  /** Smallest games sample among those officials. */
  minGames: z.number(),
});

const gameSchema = z.object({
  id: z.string(),
  awayCity: z.string(),
  homeCity: z.string(),
  awayAbbr: z.string().nullable(),
  homeAbbr: z.string().nullable(),
  awayName: z.string().nullable(),
  homeName: z.string().nullable(),
  awayRecord: z.string().nullable(),
  homeRecord: z.string().nullable(),
  tipAt: z.string().nullable(),
  venue: z.string().nullable(),
  state: z.string().nullable(),
  awayScore: z.string().nullable(),
  homeScore: z.string().nullable(),
  total: z.number().nullable(),
  spread: z.string().nullable(),
  crew: z.array(crewMemberSchema),
  alternate: crewMemberSchema.nullable(),
  crewStats: crewStatsSchema.nullable(),
  /**
   * Crew-pooled career history vs each team. Games are official-games: a
   * game worked by two of tonight's officials counts once per official.
   */
  crewTeamHistory: z
    .object({
      away: teamHistorySchema.nullable(),
      home: teamHistorySchema.nullable(),
    })
    .nullable(),
  read: z.string(),
});
type Game = z.infer<typeof gameSchema>;

const boardSchema = z.object({
  assignmentDateLabel: z.string(),
  seasonLabel: z.string(),
  registerUrl: z.string(),
  fetchedAt: z.string(),
  league: z.object({
    pf: z.number(),
    fta: z.number(),
    pts: z.number(),
    fga: z.number(),
    homeWinPct: z.number(),
  }),
  games: z.array(gameSchema),
  refs: z.array(refStatSchema),
});
type Board = z.infer<typeof boardSchema>;

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export const Actions = {
  getBoard: defineAction({
    description:
      "Returns the latest referee-crew board (today's assignments with season tendencies), refreshing it first when the cached copy is stale.",
    request: z.object({}),
    response: z.object({
      board: boardSchema.nullable(),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      let latest = await latestSnapshot(ctx);
      const stale =
        !latest ||
        parseBoard(latest.payload) === null ||
        Date.now() - latest.fetchedAt.getTime() > STALE_MS ||
        etDateString(latest.fetchedAt) !== etDateString(new Date());
      if (stale) {
        await refreshBoard(ctx).catch(() => undefined);
        latest = (await latestSnapshot(ctx)) ?? latest;
      }
      return {
        board: latest ? parseBoard(latest.payload) : null,
        status: await refreshStatus(ctx, BOARD_KEY),
      };
    },
  }),

  refreshBoard: defineAction({
    description:
      "Re-fetches today's NBA referee assignments, season referee tendencies, and game context, and saves the new board.",
    request: z.object({}),
    response: z.object({
      board: boardSchema.nullable(),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      const status = await refreshBoard(ctx).catch(() =>
        refreshStatus(ctx, BOARD_KEY),
      );
      ctx.invalidateQueries();
      const latest = await latestSnapshot(ctx);
      return {
        board: latest ? parseBoard(latest.payload) : null,
        status,
      };
    },
  }),
} satisfies ActionsModule;

async function latestSnapshot(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.snapshots)
    .orderBy(desc(schema.snapshots.id))
    .limit(1);
  return rows[0] ?? null;
}

function parseBoard(payload: string): Board | null {
  try {
    const parsed = boardSchema.safeParse(JSON.parse(payload));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function refreshBoard(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  return refreshData(ctx, BOARD_KEY, {
    label: "referee board",
    timeoutMs: 60_000,
    isEmpty: (board: Board) => board.games.length === 0 && board.refs.length === 0,
    fetch: (signal) => fetchBoard(ctx, signal),
    save: async (board) => {
      await db.insert(schema.snapshots).values({
        assignmentDate: board.assignmentDateLabel,
        payload: JSON.stringify(board),
        fetchedAt: new Date(board.fetchedAt),
      });
      // Keep only the newest few snapshots.
      const rows = await db
        .select({ id: schema.snapshots.id })
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(6);
      const sixth = rows[5];
      if (sixth) {
        await db
          .delete(schema.snapshots)
          .where(lt(schema.snapshots.id, sixth.id + 1));
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Fetch + join
// ---------------------------------------------------------------------------

async function fetchText(url: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
  });
  if (!res.ok) throw new Error(`${new URL(url).hostname} returned ${res.status}`);
  return res.text();
}

async function fetchBoard(ctx: Ctx, signal: AbortSignal): Promise<Board> {
  const now = new Date();
  const todayEt = etDateString(now);
  const [y = 2026, m = 1] = todayEt.split("-").map(Number);
  const seasonEndYear = m >= 8 ? y + 1 : y;

  const [assignmentsHtml, refsResult, espnEvents] = await Promise.all([
    fetchText("https://official.nba.com/referee-assignments/", signal),
    fetchRefRegister(seasonEndYear, signal),
    fetchEspnEvents(todayEt, signal).catch(() => [] as EspnEvent[]),
  ]);

  const { dateLabel, games: rawGames } = parseAssignments(assignmentsHtml);
  const refs = refsResult.refs;
  const byNormName = new Map(refs.map((r) => [normName(r.name), r]));
  // The register sometimes lists initials only ("C.P. Painter" for Chelisa
  // Painter). Fall back to a unique last-name match whose first initial agrees.
  const findRef = (name: string): RefStat | null => {
    const exact = byNormName.get(normName(name));
    if (exact) return exact;
    const parts = name.trim().split(/\s+/);
    const last = normName(parts[parts.length - 1] ?? "");
    const firstInitial = (parts[0] ?? "").charAt(0).toLowerCase();
    const candidates = refs.filter((r) => {
      const rParts = r.name.trim().split(/\s+/);
      return (
        normName(rParts[rParts.length - 1] ?? "") === last &&
        (rParts[0] ?? "").charAt(0).toLowerCase() === firstInitial &&
        /^[A-Z]\./.test(rParts[0] ?? "")
      );
    });
    return candidates.length === 1 ? (candidates[0] ?? null) : null;
  };
  const league = leagueAverages(refs);

  // Career team history for every assigned official (not alternates),
  // served from the per-official cache when fresh.
  const assignedPageIds = [
    ...new Set(
      rawGames.flatMap((raw) =>
        raw.crew
          .map((member) => findRef(member.name)?.pageId)
          .filter((id): id is string => Boolean(id)),
      ),
    ),
  ];
  const histories = await loadTeamHistories(ctx, assignedPageIds, signal).catch(
    () => new Map<string, Map<string, TeamHistory>>(),
  );

  const games: Game[] = rawGames.map((raw, i) => {
    const espn = matchEspn(raw.awayCity, raw.homeCity, espnEvents);
    const awayAbbr = espn?.awayAbbr ?? cityAbbr(raw.awayCity);
    const homeAbbr = espn?.homeAbbr ?? cityAbbr(raw.homeCity);
    const awayTeamName = awayAbbr ? TEAM_NAME_BY_ABBR[awayAbbr] : undefined;
    const homeTeamName = homeAbbr ? TEAM_NAME_BY_ABBR[homeAbbr] : undefined;
    const crew = raw.crew.map((member) => {
      const stats = findRef(member.name);
      const byTeam = stats?.pageId ? histories.get(stats.pageId) : undefined;
      return {
        ...member,
        stats,
        history: byTeam
          ? {
              away: (awayTeamName && byTeam.get(awayTeamName)) || null,
              home: (homeTeamName && byTeam.get(homeTeamName)) || null,
            }
          : null,
      };
    });
    const alternate = raw.alternate
      ? { ...raw.alternate, stats: findRef(raw.alternate.name), history: null }
      : null;
    const crewStats = computeCrewStats(crew.map((c) => c.stats));
    const pooledAway = poolTeamHistory(crew.map((c) => c.history?.away ?? null));
    const pooledHome = poolTeamHistory(crew.map((c) => c.history?.home ?? null));
    return {
      id: `${raw.awayCity}@${raw.homeCity}-${i}`,
      awayCity: raw.awayCity,
      homeCity: raw.homeCity,
      awayAbbr,
      homeAbbr,
      awayName: espn?.awayName ?? null,
      homeName: espn?.homeName ?? null,
      awayRecord: espn?.awayRecord ?? null,
      homeRecord: espn?.homeRecord ?? null,
      tipAt: espn?.tipAt ?? null,
      venue: espn?.venue ?? null,
      state: espn?.state ?? null,
      awayScore: espn?.awayScore ?? null,
      homeScore: espn?.homeScore ?? null,
      total: espn?.total ?? null,
      spread: espn?.spread ?? null,
      crew,
      alternate,
      crewStats,
      crewTeamHistory:
        pooledAway || pooledHome ? { away: pooledAway, home: pooledHome } : null,
      read: crewRead(crewStats, league, raw.homeCity),
    };
  });

  games.sort((a, b) => (a.tipAt ?? "9999").localeCompare(b.tipAt ?? "9999"));

  return {
    assignmentDateLabel: dateLabel,
    seasonLabel: refsResult.seasonLabel,
    registerUrl: refsResult.url,
    fetchedAt: now.toISOString(),
    league,
    games,
    refs: [...refs].sort((a, b) => b.pf - a.pf),
  };
}

// ---------------------------------------------------------------------------
// NBA Official assignments parsing
// ---------------------------------------------------------------------------

interface RawMember {
  name: string;
  number: number | null;
  role: string;
}
interface RawGame {
  awayCity: string;
  homeCity: string;
  crew: RawMember[];
  alternate: RawMember | null;
}

function parseAssignments(html: string): { dateLabel: string; games: RawGame[] } {
  const dateMatch = html.match(
    /NBA Referee Assignments<\/h1>\s*<div class="entry-meta">([^<]+)<\/div>/,
  );
  const dateLabel = dateMatch?.[1]?.trim() ?? "Latest posted crews";

  // Only the NBA table: from nba-refs-content to the Replay Center / G League.
  const start = html.indexOf("nba-refs-content");
  const section = start >= 0 ? html.slice(start) : html;
  const endMarkers = ["Replay Center", "G League Referee Assignments"];
  let end = section.length;
  for (const marker of endMarkers) {
    const idx = section.indexOf(marker);
    if (idx >= 0) end = Math.min(end, idx);
  }
  const tableHtml = section.slice(0, end);

  const roles = ["Crew Chief", "Referee", "Umpire"];
  const games: RawGame[] = [];
  for (const rowMatch of tableHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const row = rowMatch[1] ?? "";
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) =>
      stripTags(c[1] ?? ""),
    );
    if (cells.length < 4) continue;
    const matchup = cells[0] ?? "";
    const at = matchup.split(/\s+@\s+/);
    if (at.length !== 2) continue;
    const crew: RawMember[] = [];
    for (let i = 0; i < 3; i++) {
      const member = parseMember(cells[i + 1] ?? "", roles[i] ?? "Official");
      if (member) crew.push(member);
    }
    if (crew.length === 0) continue;
    games.push({
      awayCity: (at[0] ?? "").trim(),
      homeCity: (at[1] ?? "").trim(),
      crew,
      alternate: parseMember(cells[4] ?? "", "Alternate"),
    });
  }
  return { dateLabel, games };
}

function parseMember(cell: string, role: string): RawMember | null {
  const text = cell.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const match = text.match(/^(.+?)\s*\(#(\d+)\)\s*$/);
  if (match) {
    return { name: (match[1] ?? "").trim(), number: Number(match[2]), role };
  }
  return { name: text, number: null, role };
}

// ---------------------------------------------------------------------------
// Basketball-Reference register parsing
// ---------------------------------------------------------------------------

async function fetchRefRegister(
  seasonEndYear: number,
  signal: AbortSignal,
): Promise<{ refs: RefStat[]; seasonLabel: string; url: string }> {
  for (const year of [seasonEndYear, seasonEndYear - 1]) {
    const url = `https://www.basketball-reference.com/referees/${year}_register.html`;
    const html = await fetchText(url, signal);
    const refs = parseRefRegister(html);
    if (refs.length >= 10) {
      return {
        refs,
        seasonLabel: `${year - 1}-${String(year).slice(2)}`,
        url,
      };
    }
  }
  throw new Error("Basketball-Reference referee register came back empty");
}

function parseRefRegister(html: string): RefStat[] {
  const tableMatch = html.match(/<table[^>]*id="rs_raw"[\s\S]*?<\/table>/);
  if (!tableMatch) return [];
  const refs: RefStat[] = [];
  for (const rowMatch of tableMatch[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const row = rowMatch[1] ?? "";
    const cells = new Map<string, string>();
    for (const cell of row.matchAll(
      /<t[hd][^>]*data-stat="([^"]+)"[^>]*>([\s\S]*?)<\/t[hd]>/g,
    )) {
      cells.set(cell[1] ?? "", stripTags(cell[2] ?? ""));
    }
    const name = cells.get("referee") ?? "";
    const games = num(cells.get("g"));
    if (!name || games === null || games <= 0) continue;
    const get = (key: string) => num(cells.get(key)) ?? 0;
    const pageId =
      row.match(/href=['"]\/referees\/([a-z0-9]+)\.html['"]/)?.[1] ?? null;
    refs.push({
      name,
      pageId,
      games,
      pf: get("pf_per_g"),
      pfRel: get("pf_per_g_rel"),
      fta: get("fta_per_g"),
      ftaRel: get("fta_per_g_rel"),
      pts: get("pts_per_g"),
      ptsRel: get("pts_per_g_rel"),
      fga: get("fga_per_g"),
      fgaRel: get("fga_per_g_rel"),
      homeWinPct: get("home_win_loss_pct"),
      homeFta: get("home_fta_per_g"),
      visitorFta: get("visitor_fta_per_g"),
      diffFta: get("diff_fta_per_g"),
      diffFtaRel: get("avg_fta_per_g"),
      diffPfRel: get("avg_pf_per_g"),
    });
  }
  return refs;
}

function leagueAverages(refs: RefStat[]): Board["league"] {
  const implied = (pick: (r: RefStat) => number, rel: (r: RefStat) => number) =>
    median(refs.map((r) => pick(r) - rel(r)));
  const totalGames = refs.reduce((sum, r) => sum + r.games, 0);
  return {
    pf: round1(implied((r) => r.pf, (r) => r.pfRel)),
    fta: round1(implied((r) => r.fta, (r) => r.ftaRel)),
    pts: round1(implied((r) => r.pts, (r) => r.ptsRel)),
    fga: round1(implied((r) => r.fga, (r) => r.fgaRel)),
    homeWinPct:
      totalGames > 0
        ? refs.reduce((sum, r) => sum + r.homeWinPct * r.games, 0) / totalGames
        : 0.5,
  };
}

// ---------------------------------------------------------------------------
// Career official-vs-team history (Basketball-Reference official pages)
// ---------------------------------------------------------------------------

const TEAM_HISTORY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** ESPN/city abbreviation -> Basketball-Reference full team name. */
const TEAM_NAME_BY_ABBR: Record<string, string> = {
  ATL: "Atlanta Hawks",
  BOS: "Boston Celtics",
  BKN: "Brooklyn Nets",
  BRK: "Brooklyn Nets",
  CHA: "Charlotte Hornets",
  CHI: "Chicago Bulls",
  CLE: "Cleveland Cavaliers",
  DAL: "Dallas Mavericks",
  DEN: "Denver Nuggets",
  DET: "Detroit Pistons",
  GS: "Golden State Warriors",
  GSW: "Golden State Warriors",
  HOU: "Houston Rockets",
  IND: "Indiana Pacers",
  LAC: "Los Angeles Clippers",
  LAL: "Los Angeles Lakers",
  MEM: "Memphis Grizzlies",
  MIA: "Miami Heat",
  MIL: "Milwaukee Bucks",
  MIN: "Minnesota Timberwolves",
  NO: "New Orleans Pelicans",
  NOP: "New Orleans Pelicans",
  NY: "New York Knicks",
  NYK: "New York Knicks",
  OKC: "Oklahoma City Thunder",
  ORL: "Orlando Magic",
  PHI: "Philadelphia 76ers",
  PHX: "Phoenix Suns",
  PHO: "Phoenix Suns",
  POR: "Portland Trail Blazers",
  SAC: "Sacramento Kings",
  SA: "San Antonio Spurs",
  SAS: "San Antonio Spurs",
  TOR: "Toronto Raptors",
  UTAH: "Utah Jazz",
  UTA: "Utah Jazz",
  WSH: "Washington Wizards",
  WAS: "Washington Wizards",
};

/**
 * Team history by official page id, then by full team name. Fresh cache rows
 * are reused; missing/stale officials are fetched in small batches so a
 * full-slate first run doesn't hammer Basketball-Reference. A failed fetch
 * falls back to the stale cache row when one exists.
 */
async function loadTeamHistories(
  ctx: Ctx,
  pageIds: string[],
  signal: AbortSignal,
): Promise<Map<string, Map<string, TeamHistory>>> {
  const result = new Map<string, Map<string, TeamHistory>>();
  if (pageIds.length === 0) return result;
  const db = ctx.db<typeof schema>();
  const cached = await db
    .select()
    .from(schema.refTeamHistory)
    .where(inArray(schema.refTeamHistory.officialId, pageIds));
  const cachedById = new Map(cached.map((row) => [row.officialId, row]));
  const now = Date.now();
  const toFetch: string[] = [];
  for (const id of pageIds) {
    const row = cachedById.get(id);
    const parsed = row ? parseCachedHistory(row.payload) : null;
    if (row && parsed && now - row.fetchedAt.getTime() < TEAM_HISTORY_TTL_MS) {
      result.set(id, parsed);
    } else {
      toFetch.push(id);
    }
  }

  const batchSize = 4;
  for (let i = 0; i < toFetch.length; i += batchSize) {
    const batch = toFetch.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (id) => {
        try {
          const html = await fetchText(
            `https://www.basketball-reference.com/referees/${id}.html`,
            signal,
          );
          const byTeam = parseTeamHistory(html);
          if (byTeam.size === 0) throw new Error("no team table");
          result.set(id, byTeam);
          await db
            .insert(schema.refTeamHistory)
            .values({
              officialId: id,
              payload: JSON.stringify(Object.fromEntries(byTeam)),
              fetchedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: schema.refTeamHistory.officialId,
              set: {
                payload: JSON.stringify(Object.fromEntries(byTeam)),
                fetchedAt: new Date(),
              },
            });
        } catch {
          const row = cachedById.get(id);
          const parsed = row ? parseCachedHistory(row.payload) : null;
          if (parsed) result.set(id, parsed);
        }
      }),
    );
  }
  return result;
}

function parseCachedHistory(
  payload: string,
): Map<string, TeamHistory> | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!isRecord(parsed)) return null;
    const byTeam = new Map<string, TeamHistory>();
    for (const [team, value] of Object.entries(parsed)) {
      const checked = teamHistorySchema.safeParse(value);
      if (checked.success) byTeam.set(team, checked.data);
    }
    return byTeam.size > 0 ? byTeam : null;
  } catch {
    return null;
  }
}

/**
 * The official page's "30 Teams" table (id refs-summary, shipped inside an
 * HTML comment): career games vs each team since 1996-97, team and opponent
 * FTA/PF per 48, and the diffs.
 */
function parseTeamHistory(html: string): Map<string, TeamHistory> {
  const byTeam = new Map<string, TeamHistory>();
  const tableMatch = html.match(
    /<table[^>]*id="refs-summary"[\s\S]*?<\/table>/,
  );
  if (!tableMatch) return byTeam;
  for (const rowMatch of tableMatch[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const row = rowMatch[1] ?? "";
    const cells = new Map<string, string>();
    for (const cell of row.matchAll(
      /<t[hd][^>]*data-stat="([^"]+)"[^>]*>([\s\S]*?)<\/t[hd]>/g,
    )) {
      cells.set(cell[1] ?? "", stripTags(cell[2] ?? ""));
    }
    const team = cells.get("team") ?? "";
    const games = num(cells.get("g"));
    if (!team || team === "Team" || games === null || games <= 0) continue;
    const get = (key: string) => num(cells.get(key)) ?? 0;
    byTeam.set(team, {
      games,
      wins: get("wins"),
      losses: get("losses"),
      winPct: get("win_pct"),
      teamFta: get("team_fta"),
      oppFta: get("opp_fta"),
      ftaDiff: get("diff_fta"),
      teamPf: get("team_pf"),
      oppPf: get("opp_pf"),
      pfDiff: get("diff_pf"),
    });
  }
  return byTeam;
}

/** Games-weighted pool of officials' career lines against one team. */
function poolTeamHistory(
  lines: (TeamHistory | null)[],
): TeamHistory | null {
  const present = lines.filter((l): l is TeamHistory => l !== null);
  if (present.length === 0) return null;
  const games = present.reduce((sum, l) => sum + l.games, 0);
  const wins = present.reduce((sum, l) => sum + l.wins, 0);
  const losses = present.reduce((sum, l) => sum + l.losses, 0);
  const weighted = (pick: (l: TeamHistory) => number) =>
    round1(present.reduce((sum, l) => sum + pick(l) * l.games, 0) / games);
  return {
    games,
    wins,
    losses,
    winPct: wins + losses > 0 ? wins / (wins + losses) : 0,
    teamFta: weighted((l) => l.teamFta),
    oppFta: weighted((l) => l.oppFta),
    ftaDiff: weighted((l) => l.ftaDiff),
    teamPf: weighted((l) => l.teamPf),
    oppPf: weighted((l) => l.oppPf),
    pfDiff: weighted((l) => l.pfDiff),
  };
}

// ---------------------------------------------------------------------------
// ESPN scoreboard context
// ---------------------------------------------------------------------------

interface EspnEvent {
  tipAt: string;
  state: string | null;
  venue: string | null;
  awayAbbr: string;
  homeAbbr: string;
  awayName: string | null;
  homeName: string | null;
  awayRecord: string | null;
  homeRecord: string | null;
  awayScore: string | null;
  homeScore: string | null;
  total: number | null;
  spread: string | null;
}

async function fetchEspnEvents(
  todayEt: string,
  signal: AbortSignal,
): Promise<EspnEvent[]> {
  // The assignments header rolls at midnight ET but crews update ~9am ET, so
  // the listed games can belong to yesterday's slate. Check both days.
  const dates = [shiftDate(todayEt, -1), todayEt];
  const byKey = new Map<string, EspnEvent>();
  for (const date of dates) {
    const compact = date.replaceAll("-", "");
    const text = await fetchText(
      `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${compact}`,
      signal,
    );
    const parsed: unknown = JSON.parse(text);
    for (const event of parseEspnEvents(parsed)) {
      byKey.set(`${event.awayAbbr}@${event.homeAbbr}|${event.tipAt}`, event);
    }
  }
  return [...byKey.values()];
}

function parseEspnEvents(data: unknown): EspnEvent[] {
  if (!isRecord(data) || !Array.isArray(data.events)) return [];
  const events: EspnEvent[] = [];
  for (const raw of data.events) {
    if (!isRecord(raw)) continue;
    const competitions = Array.isArray(raw.competitions) ? raw.competitions : [];
    const comp = isRecord(competitions[0]) ? competitions[0] : null;
    if (!comp || !Array.isArray(comp.competitors)) continue;
    const sides = comp.competitors.filter(isRecord);
    const home = sides.find((c) => c.homeAway === "home");
    const away = sides.find((c) => c.homeAway === "away");
    if (!home || !away) continue;
    const teamOf = (c: Record<string, unknown>) =>
      isRecord(c.team) ? c.team : {};
    const recordOf = (c: Record<string, unknown>) => {
      const records = Array.isArray(c.records) ? c.records : [];
      const first = isRecord(records[0]) ? records[0] : null;
      return typeof first?.summary === "string" ? first.summary : null;
    };
    const oddsList = Array.isArray(comp.odds) ? comp.odds : [];
    const odds = isRecord(oddsList[0]) ? oddsList[0] : null;
    const status = isRecord(raw.status) ? raw.status : null;
    const statusType = status && isRecord(status.type) ? status.type : null;
    const venue = isRecord(comp.venue) ? comp.venue : null;
    events.push({
      tipAt: typeof raw.date === "string" ? raw.date : "",
      state: typeof statusType?.state === "string" ? statusType.state : null,
      venue: typeof venue?.fullName === "string" ? venue.fullName : null,
      awayAbbr: str(teamOf(away).abbreviation) ?? "",
      homeAbbr: str(teamOf(home).abbreviation) ?? "",
      awayName: str(teamOf(away).displayName),
      homeName: str(teamOf(home).displayName),
      awayRecord: recordOf(away),
      homeRecord: recordOf(home),
      awayScore: str(away.score),
      homeScore: str(home.score),
      total: typeof odds?.overUnder === "number" ? odds.overUnder : null,
      spread: str(odds?.details),
    });
  }
  return events;
}

function matchEspn(
  awayCity: string,
  homeCity: string,
  events: EspnEvent[],
): EspnEvent | null {
  const awayAbbr = cityAbbr(awayCity);
  const homeAbbr = cityAbbr(homeCity);
  if (!awayAbbr || !homeAbbr) return null;
  const matches = events.filter(
    (e) => e.awayAbbr === awayAbbr && e.homeAbbr === homeAbbr,
  );
  if (matches.length === 0) return null;
  // Prefer the game closest to now (yesterday's final vs tonight's repeat).
  const now = Date.now();
  matches.sort(
    (a, b) =>
      Math.abs(Date.parse(a.tipAt) - now) - Math.abs(Date.parse(b.tipAt) - now),
  );
  return matches[0] ?? null;
}

const CITY_ABBR: Record<string, string> = {
  atlanta: "ATL",
  boston: "BOS",
  brooklyn: "BKN",
  charlotte: "CHA",
  chicago: "CHI",
  cleveland: "CLE",
  dallas: "DAL",
  denver: "DEN",
  detroit: "DET",
  goldestate: "GS",
  goldenstate: "GS",
  houston: "HOU",
  indiana: "IND",
  laclippers: "LAC",
  lalakers: "LAL",
  losangelesclippers: "LAC",
  losangeleslakers: "LAL",
  memphis: "MEM",
  miami: "MIA",
  milwaukee: "MIL",
  minnesota: "MIN",
  neworleans: "NO",
  newyork: "NY",
  oklahomacity: "OKC",
  orlando: "ORL",
  philadelphia: "PHI",
  phoenix: "PHX",
  portland: "POR",
  sacramento: "SAC",
  sanantonio: "SA",
  toronto: "TOR",
  utah: "UTAH",
  washington: "WSH",
};

function cityAbbr(city: string): string | null {
  return CITY_ABBR[city.toLowerCase().replace(/[^a-z]/g, "")] ?? null;
}

// ---------------------------------------------------------------------------
// Crew math + plain-English read
// ---------------------------------------------------------------------------

function computeCrewStats(
  stats: (RefStat | null)[],
): z.infer<typeof crewStatsSchema> | null {
  const present = stats.filter((s): s is RefStat => s !== null);
  if (present.length === 0) return null;
  const totalGames = present.reduce((sum, r) => sum + r.games, 0);
  const weighted = (pick: (r: RefStat) => number) =>
    present.reduce((sum, r) => sum + pick(r) * r.games, 0) / totalGames;
  return {
    pf: round1(weighted((r) => r.pf)),
    fta: round1(weighted((r) => r.fta)),
    pts: round1(weighted((r) => r.pts)),
    fga: round1(weighted((r) => r.fga)),
    homeWinPct: weighted((r) => r.homeWinPct),
    diffFtaRel: round1(weighted((r) => r.diffFtaRel)),
    diffPfRel: round1(weighted((r) => r.diffPfRel)),
    refsWithData: present.length,
    minGames: Math.min(...present.map((r) => r.games)),
  };
}

function crewRead(
  crew: z.infer<typeof crewStatsSchema> | null,
  league: Board["league"],
  homeCity: string,
): string {
  if (!crew) {
    return "No season sample yet for this crew — tendencies will fill in as they work more games.";
  }
  const parts: string[] = [];
  const foulDelta = crew.pf - league.pf;
  if (foulDelta >= 2) parts.push("This crew calls it tight");
  else if (foulDelta >= 0.8) parts.push("This crew leans tight");
  else if (foulDelta <= -2) parts.push("This crew lets them play");
  else if (foulDelta <= -0.8) parts.push("This crew leans loose");
  else parts.push("About a league-average whistle");

  const ptsDelta = crew.pts - league.pts;
  if (ptsDelta >= 3) parts.push("their games have run high-scoring");
  else if (ptsDelta <= -3) parts.push("their games have run low-scoring");

  if (crew.diffFtaRel >= 1) {
    parts.push(`home teams have gotten a friendlier whistle in their games — good news for ${homeCity} at the line`);
  } else if (crew.diffFtaRel <= -1) {
    parts.push("visitors have gotten the friendlier whistle in their games");
  }

  const joined = parts.join(", ");
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}.`;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function normName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z]/g, "");
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function num(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number.parseFloat(value.replace("+", ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** YYYY-MM-DD in America/New_York, the NBA's posting clock. */
function etDateString(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function shiftDate(yyyyMmDd: string, days: number): string {
  const [y = 2026, m = 1, d = 1] = yyyyMmDd.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}
