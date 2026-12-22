# Ref Crew Tendencies

Tonight's NBA officiating crews, in plain English: each game's three-person
crew joined to their season tendencies — fouls, free throws, points, pace,
and home-whistle lean versus the league average — plus how that crew has
called the two teams before over their careers.

Built as a Muse web artifact (TypeScript space): a React client, typed
server actions, and a per-artifact SQLite database holding board snapshots
and a per-official career-history cache.

## What it shows

- **The slate** — every game with its crew, tip time (ET), records, venue,
  and the posted over/under next to the crew's average points. Each card
  leads with a plain-English read ("this crew calls it tight") and meters
  comparing the crew with the league-average crew.
- **How this crew has called these teams before** — each official's career
  games involving that team (Basketball-Reference, since 1996–97), pooled
  across the crew: win rate, free-throw difference, and foul difference per
  48 minutes, with an official-by-official table in the expansion.
- **Season leaderboard** — every official's per-game tendencies, searchable
  and sortable, with officials working the posted slate marked.

## Data sources

All public, no logins or paid feeds. See `DATA-PLAN.md` for the tested
details of each source.

1. **Assignments** — the NBA's official referee assignments page
   (official.nba.com), posted around 9am ET on game days.
2. **Tendencies** — Basketball-Reference's season referee register
   (per-official fouls / free throws / points / pace / home-away splits)
   and each official's career per-team table.
3. **Game context** — ESPN's scoreboard API for tip times, records,
   abbreviations, and the posted total/spread (context only; no pick is
   derived from it).

The board refreshes daily at 9:15am ET, from the manual Refresh button, and
on open when the cached snapshot is stale. Career team-history pages are
cached per official for 7 days. A failed refresh keeps the last good board.

## Layout

```
client/src/App.tsx     the whole UI (slate, game cards, leaderboard)
client/src/api.ts      typed RPC client over the server actions
client/src/theme.css   design tokens (light/dark)
server/src/actions.ts  getBoard / refreshBoard: fetch, join, compute, cache
server/src/schema.ts   snapshots + ref_team_history tables
drizzle/               SQL migrations
space.json             artifact metadata
DATA-PLAN.md           sources, processing, and refresh policy
```

## Running it

This is a Muse space, not a standalone web app: it builds and runs inside
the Muse web-artifact runtime, which provides `@hatch/space-sdk` (the
`file:` dependencies in `package.json` point at that runtime and won't
resolve from a plain `bun install` outside it). Inside Muse, the artifact
is built and published through the web-artifact tools; `app.db`, build
output, and audit captures are runtime state and are gitignored.

## Reading the numbers honestly

Crew tendencies are the environment of games those officials worked,
weighted by games — the teams on the floor drive most of it, assignments
aren't random, and early-season samples are a couple dozen games per
official. Career win rate against a team mostly reflects how good the team
was; the free-throw and foul lines are the whistle signal, and even those
are small next to game-to-game variance. Context, not a prediction.
