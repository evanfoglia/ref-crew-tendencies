import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshStatusLine, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
  ChevronDown,
  Clock3,
  Gauge,
  Home,
  RefreshCw,
  Scale,
  Search,
  TrendingUp,
} from "lucide-react";
import { api, type ApiResponse } from "./api";

type Board = NonNullable<ApiResponse<typeof api, "getBoard">["board"]>;
type Game = Board["games"][number];
type RefStat = Board["refs"][number];
type TeamHistory = NonNullable<
  NonNullable<Game["crewTeamHistory"]>["away"]
>;

type SlateSort = "tip" | "fouls" | "points" | "home";
type RefSort = "pf" | "fta" | "pts" | "fga" | "homeWinPct" | "diffFtaRel";

export function App() {
  const queryClient = useQueryClient();
  const boardQuery = useQuery({
    queryKey: ["board"],
    queryFn: () => api.getBoard({}),
  });
  const refresh = useMutation({
    mutationFn: () => api.refreshBoard({}),
    onError: () => {},
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["board"] }),
  });

  const data = boardQuery.data;
  const board = data?.board ?? null;

  return (
    <div className="min-h-screen bg-[var(--bg)] font-sans text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="zebra h-2.5" aria-hidden="true" />

      <main className="mx-auto w-full max-w-5xl px-4 pb-10">
        <header className="flex flex-wrap items-end justify-between gap-3 pt-5">
          <div>
            <p className="text-sm font-semibold tracking-wide text-[var(--accent)] uppercase">
              {board ? `${board.seasonLabel} season · crews posted ~9am ET` : "NBA officiating crews"}
            </p>
            <h1 className="font-condensed text-4xl leading-none font-bold tracking-tight uppercase sm:text-5xl">
              {board ? board.assignmentDateLabel : "Ref crews"}
            </h1>
            {board && (
              <p className="mt-1.5 text-sm text-[var(--dim)]">
                {board.games.length} game{board.games.length === 1 ? "" : "s"} · league
                average {board.league.pf.toFixed(1)} fouls, {board.league.pts.toFixed(1)}{" "}
                points per game
                {board.games.length > 0 &&
                  board.games.every((g) => g.state === "post") &&
                  " · these crews worked the last slate — the next assignments post around 9am ET"}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => refresh.mutate()}
            disabled={refresh.isPending}
            className="inline-flex items-center gap-2 rounded-full bg-[var(--ink)] px-4 py-2 text-sm font-semibold text-[var(--on-ink)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${refresh.isPending ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            {refresh.isPending ? "Refreshing…" : "Refresh"}
          </button>
        </header>

        <RefreshStatusLine
          status={data?.status}
          mutation={refresh}
          className="mt-2 text-sm text-[var(--dim)]"
        />

        {boardQuery.isPending && (
          <p className="py-16 text-center text-[var(--dim)]">
            Pulling today's crews and their season tendencies…
          </p>
        )}

        {boardQuery.isError && !board && (
          <div className="py-16 text-center">
            <p className="font-medium">Couldn't load the board.</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              The assignment and stats sources didn't answer. Try Refresh in a moment.
            </p>
          </div>
        )}

        {board && board.games.length === 0 && (
          <div className="mt-8 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center">
            <p className="font-condensed text-2xl font-semibold uppercase">
              No crews posted right now
            </p>
            <p className="mx-auto mt-2 max-w-md text-sm text-[var(--dim)]">
              The NBA posts referee assignments around 9am ET on game days. On an off day
              there's nothing to show here — the season leaderboard below still works.
            </p>
          </div>
        )}

        {board && board.games.length > 0 && <Slate board={board} />}

        {board && <Leaderboard board={board} />}

        {board && <Methodology board={board} />}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Slate
// ---------------------------------------------------------------------------

function Slate({ board }: { board: Board }) {
  const [sort, setSort] = useState<SlateSort>("tip");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const domains = useMemo(() => {
    const deltas = (pick: (g: Game) => number | null, floor: number) => {
      const values = board.games
        .map(pick)
        .filter((v): v is number => v !== null)
        .map(Math.abs);
      return Math.max(floor, ...values);
    };
    return {
      pf: deltas((g) => (g.crewStats ? g.crewStats.pf - board.league.pf : null), 1.5),
      fta: deltas((g) => (g.crewStats ? g.crewStats.fta - board.league.fta : null), 1.5),
      pts: deltas((g) => (g.crewStats ? g.crewStats.pts - board.league.pts : null), 3),
      fga: deltas((g) => (g.crewStats ? g.crewStats.fga - board.league.fga : null), 3),
      home: deltas((g) => g.crewStats?.diffFtaRel ?? null, 1),
    };
  }, [board]);

  const games = useMemo(() => {
    const sorted = [...board.games];
    switch (sort) {
      case "fouls":
        sorted.sort((a, b) => (b.crewStats?.pf ?? -1) - (a.crewStats?.pf ?? -1));
        break;
      case "points":
        sorted.sort((a, b) => (b.crewStats?.pts ?? -1) - (a.crewStats?.pts ?? -1));
        break;
      case "home":
        sorted.sort(
          (a, b) => (b.crewStats?.diffFtaRel ?? -99) - (a.crewStats?.diffFtaRel ?? -99),
        );
        break;
      default:
        break; // server already sorted by tip time
    }
    return sorted;
  }, [board, sort]);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section aria-label="Games and crews">
      <Extremes board={board} />

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-[var(--dim)]">Sort slate</span>
        {(
          [
            ["tip", "Tip time"],
            ["fouls", "Tightest whistle"],
            ["points", "Most points"],
            ["home", "Home lean"],
          ] as [SlateSort, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={sort === key}
            onClick={() => setSort(key)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-semibold ${
              sort === key
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
            }`}
          >
            {label}
          </button>
        ))}
        <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dim)] sm:ml-auto sm:w-auto">
          <span>Bars compare each crew with the league-average crew:</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-4 rounded bg-[var(--accent)]" aria-hidden="true" />
            more than average
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-4 rounded bg-[var(--teal)]" aria-hidden="true" />
            less than average
          </span>
        </span>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {games.map((game) => (
          <GameCard
            key={game.id}
            game={game}
            board={board}
            domains={domains}
            expanded={expanded.has(game.id)}
            onToggle={() => toggle(game.id)}
          />
        ))}
      </div>
    </section>
  );
}

function Extremes({ board }: { board: Board }) {
  const withStats = board.games.filter((g) => g.crewStats !== null);
  if (withStats.length < 2) return null;
  const pick = (
    label: string,
    icon: React.ReactNode,
    score: (g: Game) => number,
    detail: (g: Game) => string,
  ) => {
    const game = [...withStats].sort((a, b) => score(b) - score(a))[0];
    if (!game) return null;
    return { label, icon, game, detail: detail(game) };
  };
  const items = [
    pick(
      "Tightest crew",
      <Scale className="h-4 w-4" aria-hidden="true" />,
      (g) => g.crewStats?.pf ?? 0,
      (g) => `${g.crewStats?.pf.toFixed(1)} fouls per game`,
    ),
    pick(
      "Loosest crew",
      <Gauge className="h-4 w-4" aria-hidden="true" />,
      (g) => -(g.crewStats?.pf ?? 0),
      (g) => `${g.crewStats?.pf.toFixed(1)} fouls per game`,
    ),
    pick(
      "Most home-friendly",
      <Home className="h-4 w-4" aria-hidden="true" />,
      (g) => g.crewStats?.diffFtaRel ?? 0,
      (g) => `${signed(g.crewStats?.diffFtaRel ?? 0)} home free-throw edge`,
    ),
    pick(
      "Highest-scoring",
      <TrendingUp className="h-4 w-4" aria-hidden="true" />,
      (g) => g.crewStats?.pts ?? 0,
      (g) => `${g.crewStats?.pts.toFixed(1)} points per game`,
    ),
  ].filter((item) => item !== null);

  return (
    <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map(({ label, icon, game, detail }) => (
        <button
          key={label}
          type="button"
          onClick={() =>
            document
              .getElementById(gameAnchor(game.id))
              ?.scrollIntoView({ behavior: "smooth", block: "center" })
          }
          className="rounded-[var(--radius)] bg-[var(--ink)] p-3.5 text-left text-[var(--on-ink)]"
        >
          <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase opacity-70">
            {icon}
            {label}
          </span>
          <span className="font-condensed mt-1 block text-2xl leading-none font-semibold uppercase">
            {game.awayAbbr ?? game.awayCity} @ {game.homeAbbr ?? game.homeCity}
          </span>
          <span className="tnum mt-1 block text-sm opacity-80">{detail}</span>
        </button>
      ))}
    </div>
  );
}

function gameAnchor(id: string): string {
  return `game-${id.replace(/[^a-z0-9]/gi, "-")}`;
}

// ---------------------------------------------------------------------------
// Game card
// ---------------------------------------------------------------------------

function GameCard({
  game,
  board,
  domains,
  expanded,
  onToggle,
}: {
  game: Game;
  board: Board;
  domains: { pf: number; fta: number; pts: number; fga: number; home: number };
  expanded: boolean;
  onToggle: () => void;
}) {
  const crew = game.crewStats;
  const league = board.league;
  return (
    <article
      id={gameAnchor(game.id)}
      className="scroll-mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="font-condensed text-3xl leading-none font-bold tracking-tight uppercase">
          {game.awayAbbr ?? game.awayCity}
          <span className="mx-1.5 text-[var(--dim)]">@</span>
          {game.homeAbbr ?? game.homeCity}
        </h2>
        <p className="tnum inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--dim)]">
          <Clock3 className="h-4 w-4" aria-hidden="true" />
          {tipLabel(game)}
        </p>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {game.awayName ?? game.awayCity}
        {game.awayRecord ? ` (${game.awayRecord})` : ""} at{" "}
        {game.homeName ?? game.homeCity}
        {game.homeRecord ? ` (${game.homeRecord})` : ""}
        {game.venue ? ` · ${game.venue}` : ""}
      </p>

      {(game.total !== null || game.spread) && (
        <p className="tnum mt-2 flex flex-wrap gap-2 text-sm">
          {game.total !== null && (
            <span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-0.5 font-semibold">
              Over/under {game.total}
              {crew
                ? ` · this crew's games average ${crew.pts.toFixed(1)} points`
                : ""}
            </span>
          )}
          {game.spread && (
            <span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-0.5 font-semibold">
              {game.spread}
            </span>
          )}
        </p>
      )}

      <p className="mt-3 leading-snug font-medium">{game.read}</p>

      {crew ? (
        <div className="mt-4 space-y-2.5">
          <Meter
            label="Fouls per game"
            value={crew.pf.toFixed(1)}
            delta={crew.pf - league.pf}
            domain={domains.pf}
          />
          <Meter
            label="Free throws per game"
            value={crew.fta.toFixed(1)}
            delta={crew.fta - league.fta}
            domain={domains.fta}
          />
          <Meter
            label="Points per game"
            value={crew.pts.toFixed(1)}
            delta={crew.pts - league.pts}
            domain={domains.pts}
          />
          <Meter
            label="Pace (shots per game)"
            value={crew.fga.toFixed(1)}
            delta={crew.fga - league.fga}
            domain={domains.fga}
          />
          <Meter
            label="Home free-throw edge"
            value={signed(crew.diffFtaRel)}
            delta={crew.diffFtaRel}
            domain={domains.home}
            deltaSuffix="beyond league norm"
          />
          <p className="tnum pt-0.5 text-xs text-[var(--dim)]">
            Home teams win {(crew.homeWinPct * 100).toFixed(0)}% of this crew's games
            (league average {(league.homeWinPct * 100).toFixed(0)}%). Crew numbers
            combine {crew.refsWithData} of the 3 officials, each with {crew.minGames}+
            games this season.
          </p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-[var(--dim)]">
          No season sample yet for these officials.
        </p>
      )}

      {game.crewTeamHistory && <CrewTeamHistory game={game} />}

      <ul className="mt-4 space-y-1 border-t border-[var(--border)] pt-3">
        {game.crew.map((member) => (
          <li key={member.name} className="flex items-baseline justify-between gap-3 text-sm">
            <span>
              <span className="font-semibold">{member.name}</span>
              {member.number !== null && (
                <span className="tnum text-[var(--dim)]"> #{member.number}</span>
              )}
              <span className="text-[var(--dim)]"> · {member.role}</span>
            </span>
            <span className="tnum shrink-0 text-[var(--dim)]">
              {member.stats
                ? `${member.stats.pf.toFixed(1)} fouls/game · ${member.stats.games} games`
                : "no sample yet"}
            </span>
          </li>
        ))}
        {game.alternate && (
          <li className="flex items-baseline justify-between gap-3 text-sm text-[var(--dim)]">
            <span>
              {game.alternate.name}
              {game.alternate.number !== null && (
                <span className="tnum"> #{game.alternate.number}</span>
              )}{" "}
              · Alternate
            </span>
          </li>
        )}
      </ul>

      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-[var(--accent)]"
      >
        {expanded ? "Hide official-by-official" : "Official-by-official"}
        <ChevronDown
          className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {expanded && <CrewTable game={game} />}
      {expanded && <TeamHistoryTable game={game} />}
    </article>
  );
}

/**
 * Career history of tonight's crew against tonight's two teams, pooled
 * across the officials. ftaDiff is team minus opponent free throws per 48
 * minutes; pfDiff is team minus opponent fouls per 48, so a negative
 * pfDiff (displayed flipped, as the "foul edge") is the friendlier whistle.
 * Copy stays in plain sentences: no FTA, no "/48", no "official-games".
 */
function CrewTeamHistory({ game }: { game: Game }) {
  const history = game.crewTeamHistory;
  if (!history) return null;
  const rows: [string, TeamHistory | null][] = [
    [game.awayAbbr ?? game.awayCity, history.away],
    [game.homeAbbr ?? game.homeCity, history.home],
  ];
  return (
    <div className="mt-4 rounded-lg bg-[var(--surface-alt)] p-3">
      <p className="text-xs font-semibold tracking-wide uppercase">
        How this crew has called these teams before
      </p>
      <p className="mt-1 text-xs text-[var(--dim)]">
        Each official's career games against that team since 1996–97, combined.
        Free-throw and foul differences are per 48 minutes — one full game.
      </p>
      <div className="mt-3 space-y-3">
        {rows.map(([abbr, line]) => (
          <div key={abbr}>
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-condensed text-xl leading-none font-bold uppercase">
                {abbr}
              </span>
              {line ? (
                <span className="text-sm font-semibold">
                  {whistleVerdict(abbr, line)}
                </span>
              ) : (
                <span className="text-sm text-[var(--dim)]">
                  no career sample yet
                </span>
              )}
            </p>
            {line && (
              <ul className="tnum mt-1 space-y-0.5 text-sm">
                <li>
                  Won {(line.winPct * 100).toFixed(0)}% across {line.games}{" "}
                  career games worked by these officials.
                </li>
                <li>{freeThrowSentence(abbr, line.ftaDiff)}</li>
                <li>{foulSentence(abbr, -line.pfDiff)}</li>
              </ul>
            )}
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-[var(--dim)]">
        Game counts add up all three officials, so a game two of them worked
        together counts for both. Win % mostly reflects how good the team was
        over those years — the free-throw and foul lines are the whistle
        signal.
      </p>
    </div>
  );
}

function whistleVerdict(abbr: string, line: TeamHistory): string {
  const foulEdge = -line.pfDiff;
  const score = (line.ftaDiff + foulEdge) / 2;
  if (Math.abs(score) < 0.35) return "Whistle has been roughly even";
  if (line.ftaDiff > 0.2 && foulEdge > 0.2)
    return `Whistle has leaned toward ${abbr}`;
  if (line.ftaDiff < -0.2 && foulEdge < -0.2)
    return `Whistle has leaned against ${abbr}`;
  return score > 0
    ? `Slight whistle lean toward ${abbr}`
    : `Slight whistle lean against ${abbr}`;
}

function freeThrowSentence(abbr: string, diff: number): string {
  if (Math.abs(diff) < 0.05)
    return `${abbr} shot about as many free throws as its opponents.`;
  const n = Math.abs(diff).toFixed(1);
  return diff > 0
    ? `${abbr} shot ${n} more free throws per game than its opponents.`
    : `${abbr} shot ${n} fewer free throws per game than its opponents.`;
}

function foulSentence(abbr: string, foulEdge: number): string {
  if (Math.abs(foulEdge) < 0.05)
    return `${abbr} was called for about as many fouls as its opponents.`;
  const n = Math.abs(foulEdge).toFixed(1);
  return foulEdge > 0
    ? `${abbr} was called for ${n} fewer fouls per game than its opponents.`
    : `${abbr} was called for ${n} more fouls per game than its opponents.`;
}

function Meter({
  label,
  value,
  delta,
  domain,
  deltaSuffix = "vs league",
}: {
  label: string;
  value: string;
  delta: number;
  domain: number;
  deltaSuffix?: string;
}) {
  const fraction = Math.min(1, Math.abs(delta) / domain);
  const width = `${(fraction * 50).toFixed(1)}%`;
  const above = delta >= 0;
  return (
    <div className="grid grid-cols-[8.75rem_1fr_5.25rem] items-center gap-2 text-sm sm:grid-cols-[11rem_1fr_5.75rem]">
      <span className="text-[var(--dim)]">{label}</span>
      <span
        className="relative h-2.5 rounded-full bg-[var(--surface-alt)]"
        role="img"
        aria-label={`${label}: ${value}, ${signed(delta)} ${deltaSuffix}`}
      >
        <span
          className="absolute top-[-3px] bottom-[-3px] left-1/2 w-px bg-[var(--dim)]"
          aria-hidden="true"
        />
        <span
          className={`absolute top-0 h-full rounded-full ${
            above ? "bg-[var(--accent)]" : "bg-[var(--teal)]"
          }`}
          style={above ? { left: "50%", width } : { right: "50%", width }}
          aria-hidden="true"
        />
      </span>
      <span className="tnum text-right font-semibold">
        {value}
        <span className="block text-xs font-medium text-[var(--dim)]">
          {deltaSuffix === "vs league"
            ? `${signed(delta)} vs league`
            : deltaSuffix}
        </span>
      </span>
    </div>
  );
}

function CrewTable({ game }: { game: Game }) {
  const members = game.crew.filter((m) => m.stats !== null);
  if (members.length === 0) {
    return (
      <p className="mt-2 text-sm text-[var(--dim)]">
        None of these officials has a season sample in the register yet.
      </p>
    );
  }
  return (
    <div className="mt-3 overflow-hidden rounded-lg ring-1 ring-[var(--border)]">
      <table className="tnum w-full text-[13px] sm:text-sm">
        <caption className="bg-[var(--surface-alt)] px-1.5 py-2 text-left text-xs font-semibold tracking-wide uppercase">
          This season, per game
        </caption>
        <thead>
          <tr className="bg-[var(--surface-alt)] text-left text-xs tracking-wide uppercase">
            <th scope="col" className="px-1.5 py-2 font-semibold">Official</th>
            <th scope="col" className="px-1.5 py-2 text-right font-semibold">Games</th>
            <th scope="col" className="px-1.5 py-2 text-right font-semibold">Fouls</th>
            <th scope="col" className="px-1.5 py-2 text-right font-semibold">Free throws</th>
            <th scope="col" className="hidden px-1.5 py-2 text-right font-semibold sm:table-cell">Points</th>
            <th scope="col" className="px-1.5 py-2 text-right font-semibold">Home wins</th>
          </tr>
        </thead>
        <tbody>
          {members.map((member) => {
            const s = member.stats;
            if (!s) return null;
            return (
              <tr key={member.name} className="border-t border-[var(--border)]">
                <th scope="row" className="px-1.5 py-2 text-left font-semibold">
                  {member.name}
                </th>
                <td className="px-1.5 py-2 text-right">{s.games}</td>
                <td className="px-1.5 py-2 text-right">{s.pf.toFixed(1)}</td>
                <td className="px-1.5 py-2 text-right">{s.fta.toFixed(1)}</td>
                <td className="hidden px-1.5 py-2 text-right sm:table-cell">{s.pts.toFixed(1)}</td>
                <td className="px-1.5 py-2 text-right">
                  {(s.homeWinPct * 100).toFixed(0)}%
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TeamHistoryTable({ game }: { game: Game }) {
  const rows = game.crew.flatMap((member) => {
    if (!member.history) return [];
    const sides: [string, TeamHistory | null][] = [
      [game.awayAbbr ?? game.awayCity, member.history.away],
      [game.homeAbbr ?? game.homeCity, member.history.home],
    ];
    return sides
      .filter(([, line]) => line !== null)
      .map(([abbr, line]) => ({ name: member.name, abbr, line: line as TeamHistory }));
  });
  if (rows.length === 0) return null;
  return (
    <div className="mt-3 overflow-hidden rounded-lg ring-1 ring-[var(--border)]">
      <table className="tnum w-full text-[13px] sm:text-sm">
        <caption className="bg-[var(--surface-alt)] px-1.5 py-2 text-left text-xs font-semibold tracking-wide uppercase">
          Career vs these teams, by official
        </caption>
        <thead>
          <tr className="bg-[var(--surface-alt)] text-left text-xs tracking-wide uppercase">
            <th scope="col" className="px-1.5 py-2 font-semibold">Official</th>
            <th scope="col" className="px-1.5 py-2 font-semibold">Team</th>
            <th scope="col" className="px-1.5 py-2 text-right font-semibold">Games</th>
            <th scope="col" className="px-1.5 py-2 text-right font-semibold">Win %</th>
            <th scope="col" className="px-1.5 py-2 text-right font-semibold">Free-throw edge</th>
            <th scope="col" className="px-1.5 py-2 text-right font-semibold">Foul edge</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={`${row.name}-${row.abbr}`}
              className="border-t border-[var(--border)]"
            >
              <th scope="row" className="px-1.5 py-2 text-left font-semibold">
                {row.name}
              </th>
              <td className="px-1.5 py-2">{row.abbr}</td>
              <td className="px-1.5 py-2 text-right">{row.line.games}</td>
              <td className="px-1.5 py-2 text-right">
                {(row.line.winPct * 100).toFixed(0)}%
              </td>
              <td className="px-1.5 py-2 text-right">{signed(row.line.ftaDiff)}</td>
              <td className="px-1.5 py-2 text-right">
                {signed(-row.line.pfDiff)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="bg-[var(--surface-alt)] px-1.5 py-2 text-xs text-[var(--dim)]">
        Edges are per 48 minutes against the opponent. Positive means a
        friendlier whistle for that team: more free throws shot, fewer fouls
        called on them.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Season leaderboard
// ---------------------------------------------------------------------------

const REF_SORTS: [RefSort, string][] = [
  ["pf", "Fouls / game"],
  ["fta", "Free throws / game"],
  ["pts", "Points / game"],
  ["fga", "Pace (shots / game)"],
  ["homeWinPct", "Home win %"],
  ["diffFtaRel", "Home free-throw edge"],
];

function Leaderboard({ board }: { board: Board }) {
  const [query, setQuery] = useState("");
  const [minGames, setMinGames] = useState(10);
  const [sort, setSort] = useState<RefSort>("pf");
  const [showAll, setShowAll] = useState(false);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return board.refs
      .filter((r) => r.games >= minGames)
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .sort((a, b) => b[sort] - a[sort]);
  }, [board, query, minGames, sort]);

  const visible = showAll ? rows : rows.slice(0, 25);
  const tonight = useMemo(
    () =>
      new Set(
        board.games.flatMap((g) => g.crew.map((c) => c.name.toLowerCase())),
      ),
    [board],
  );

  return (
    <section aria-label="Season referee leaderboard" className="mt-10">
      <h2 className="font-condensed text-3xl font-bold tracking-tight uppercase">
        Every official, {board.seasonLabel}
      </h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Each official's games this season, per game, from Basketball-Reference.
        Officials working the posted slate are marked with a dot. "Home edge"
        is the extra free throws home teams shoot vs visitors in that
        official's games, beyond the league-average home edge — positive
        means more home-friendly.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        <label className="relative min-w-44 flex-1">
          <span className="sr-only">Search officials</span>
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--dim)]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search officials"
            className="w-full rounded-full bg-[var(--surface)] py-2 pr-3 pl-9 ring-1 ring-[var(--border)] outline-none focus:ring-2 focus:ring-[var(--accent)]"
          />
        </label>
        <label className="inline-flex items-center gap-2 text-sm">
          <span className="font-semibold text-[var(--dim)]">Sort</span>
          <select
            aria-label="Sort leaderboard by"
            value={sort}
            onChange={(e) => setSort(e.target.value as RefSort)}
            className="rounded-full bg-[var(--surface)] px-2.5 py-2 font-semibold ring-1 ring-[var(--border)]"
          >
            {REF_SORTS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-flex items-center gap-2 text-sm">
          <span className="font-semibold text-[var(--dim)]">Min games</span>
          <select
            aria-label="Minimum games"
            value={minGames}
            onChange={(e) => setMinGames(Number(e.target.value))}
            className="rounded-full bg-[var(--surface)] px-2.5 py-2 font-semibold ring-1 ring-[var(--border)]"
          >
            <option value={0}>All</option>
            <option value={5}>5+</option>
            <option value={10}>10+</option>
            <option value={15}>15+</option>
            <option value={20}>20+</option>
          </select>
        </label>
      </div>

      <div className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] ring-1 ring-[var(--border)]">
        <table className="tnum w-full text-[13px] sm:text-sm">
          <thead>
            <tr className="bg-[var(--surface-alt)] text-left text-xs tracking-wide uppercase">
              <th scope="col" className="px-2.5 py-2.5 font-semibold">Official</th>
              <th scope="col" className="px-1.5 py-2.5 text-right font-semibold">Games</th>
              <th scope="col" className="px-1.5 py-2.5 text-right font-semibold">Fouls</th>
              <th scope="col" className="px-1.5 py-2.5 text-right font-semibold">Free throws</th>
              <th scope="col" className="hidden px-1.5 py-2.5 text-right font-semibold sm:table-cell">
                Points
              </th>
              <th scope="col" className="hidden px-1.5 py-2.5 text-right font-semibold md:table-cell">
                Pace
              </th>
              <th scope="col" className="px-1.5 py-2.5 text-right font-semibold">Home wins</th>
              <th scope="col" className="px-2.5 py-2.5 text-right font-semibold">Home edge</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((ref) => (
              <RefRow
                key={ref.name}
                refStat={ref}
                sort={sort}
                working={tonight.has(ref.name.toLowerCase())}
              />
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-[var(--dim)]">
                  No officials match — lower the minimum games or clear the search.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {rows.length > 25 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-3 rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
        >
          {showAll ? "Show top 25" : `Show all ${rows.length} officials`}
        </button>
      )}
    </section>
  );
}

function RefRow({
  refStat,
  sort,
  working,
}: {
  refStat: RefStat;
  sort: RefSort;
  working: boolean;
}) {
  const cell = (key: RefSort, text: string, extra = "") => (
    <td
      className={`px-1.5 py-2 text-right ${extra} ${
        sort === key ? "font-bold text-[var(--accent)]" : ""
      }`}
    >
      {text}
    </td>
  );
  return (
    <tr className="border-t border-[var(--border)]">
      <th scope="row" className="px-2.5 py-2 text-left font-semibold">
        {working && (
          <span
            className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[var(--accent)] align-middle"
            role="img"
            aria-label="Working the posted slate"
          />
        )}
        {refStat.name}
      </th>
      <td className="px-1.5 py-2 text-right text-[var(--dim)]">{refStat.games}</td>
      {cell("pf", refStat.pf.toFixed(1))}
      {cell("fta", refStat.fta.toFixed(1))}
      {cell("pts", refStat.pts.toFixed(1), "hidden sm:table-cell")}
      {cell("fga", refStat.fga.toFixed(1), "hidden md:table-cell")}
      {cell("homeWinPct", `${(refStat.homeWinPct * 100).toFixed(0)}%`)}
      <td
        className={`px-2.5 py-2 text-right ${
          sort === "diffFtaRel" ? "font-bold text-[var(--accent)]" : ""
        }`}
      >
        {signed(refStat.diffFtaRel)}
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// Methodology
// ---------------------------------------------------------------------------

function Methodology({ board }: { board: Board }) {
  const fetched = new Date(board.fetchedAt);
  return (
    <footer className="mt-10 border-t border-[var(--border)] pt-5 text-sm leading-relaxed text-[var(--dim)]">
      <h2 className="font-condensed text-xl font-semibold tracking-tight text-[var(--text)] uppercase">
        How to read this
      </h2>
      <p className="mt-2">
        Crews come from the NBA's official assignments page; tendencies are each
        official's season game environment from Basketball-Reference — the fouls,
        free throws, points, and pace in games they worked, averaged across the
        three-person crew and weighted by games. The home free-throw edge is
        how many more free throws home teams shoot than visitors in their
        games, beyond the league-average home edge — positive means the
        whistle has favored the home team more than usual. Tip times, records,
        and the posted over/under are from ESPN.
      </p>
      <p className="mt-2">
        The "how this crew has called these teams before" block combines each
        official's career games involving that team (Basketball-Reference,
        since 1996–97): how often the team won, and whether it shot more or
        fewer free throws and was called for more or fewer fouls than its
        opponents. Career samples run to a hundred-plus games for veteran
        officials, but they span eras and rosters — a team's win rate mostly
        reflects how good the team was, not the whistle. The free-throw and
        foul lines are the numbers to watch, and even those are small next to
        game-to-game variance.
      </p>
      <p className="mt-2">
        Treat it as context, not a prediction. Early in the season each official
        has only worked a couple dozen games, assignments aren't random, and the
        teams on the floor drive most of the numbers. A tight crew in a slow,
        physical matchup is a different night than the same crew in a track meet.
      </p>
      <p className="mt-3">
        Sources:{" "}
        <a
          href="https://official.nba.com/referee-assignments/"
          target="_blank"
          rel="noreferrer"
          className="font-semibold text-[var(--accent)] underline"
        >
          NBA referee assignments
        </a>{" "}
        ·{" "}
        <a
          href={board.registerUrl}
          target="_blank"
          rel="noreferrer"
          className="font-semibold text-[var(--accent)] underline"
        >
          Basketball-Reference {board.seasonLabel} referees
        </a>{" "}
        · ESPN scoreboard. Board updated{" "}
        {fetched.toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })}
        ; it refreshes every morning after assignments post.
      </p>
    </footer>
  );
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function signed(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}`;
}

function tipLabel(game: Game): string {
  if (game.state === "post" && game.awayScore && game.homeScore) {
    return `Final · ${game.awayScore}–${game.homeScore}`;
  }
  if (game.state === "in" && game.awayScore && game.homeScore) {
    return `Live · ${game.awayScore}–${game.homeScore}`;
  }
  if (!game.tipAt) return "Tip TBA";
  const tip = new Date(game.tipAt);
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
  }).format(tip);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
  }).format(tip);
  return `${day} ${time} ET`;
}
