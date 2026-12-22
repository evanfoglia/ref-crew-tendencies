# Data Plan

## Context provenance
- `I like ref crew tendencies` (prior user statement; picked this from the assistant's sports list)
- `Ref Crew Tendencies — tonight's officiating crew, their foul rates, home-team whistle bias, pace impact, and how they've called these two teams before. The assignments are public; nobody packages them for fans and bettors in a readable way.` (assistant proposal explicitly accepted by the current request; defines the feature set. Per-team history per official is not available from any tested source without scraping hundreds of box scores, so v1 ships crew tendencies + home bias + pace/points context and says so plainly in the methodology note rather than inventing team splits.)
- Refresh trigger handed off: daily in the morning after the NBA publishes that day's referee assignments (around 9 AM ET).
- `Build the team-history layer.` (2026-12-22; v2. The assistant had proposed scraping box scores for current+prior season; instead each official's Basketball-Reference page turned out to carry a career per-team table, which gives 100+-game samples per official-team pair with one fetch per assigned official — better data, no box-score scrape.)

## Tested sources
### NBA Official referee assignments (official.nba.com)
**Used by**: `refreshBoard` (assignments), `getBoard` (cached read)
**Test command**: `curl -sL -A 'Mozilla/5.0' 'https://official.nba.com/referee-assignments/'` → HTTP 200
**Sample output** (2026-12-22 ~01:06 ET): header `NBA Referee Assignments / December 22, 2026 / Referee assignments are posted at approximately 9:00am ET each game day.` Table columns Game | Crew Chief | Referee | Umpire | Alternate; 10 games, e.g. `Philadelphia @ Charlotte — Scott Foster (#48), Jonathan Sterling (#17), Nate Cearley (#84)`; `Denver @ LA Clippers — JB DeRosa (#14), Jacyn Goble (#68), Rodney Mott (#71)`. A G League table follows and must be excluded.
**Processing**: Parse only the first (NBA) table before the `G League Referee Assignments` heading; extract matchup city strings and the three officials with jersey numbers and roles. Note the header date rolls at midnight ET while crews update ~9am ET (at 01:06 ET on Dec 22 the page still listed Dec 21's games under a Dec 22 header), so games are matched to ESPN by matchup across yesterday/today ET scoreboards and labeled with real tip times, never assumed to be tonight.

### Basketball-Reference season referee register (www.basketball-reference.com)
**Used by**: `refreshBoard` (per-official season tendencies + league averages + leaderboard)
**Test command**: `curl -sL -A 'Mozilla/5.0' 'https://www.basketball-reference.com/referees/2027_register.html'` → HTTP 200, title `2026-27 NBA Referees`, table id `rs_raw`
**Sample output**: 84 referees, 1–23 games each at probe time. Columns via `data-stat`: `g`, `fga_per_g`, `fta_per_g`, `pf_per_g`, `pts_per_g`, `*_per_g_rel` (vs league average), home/visitor splits (`home_win_loss_pct`, `home_fta_per_g`, `visitor_fta_per_g`, `home_pf_per_g`, …), `diff_*` (home minus visitor), `avg_*` (home-minus-visitor relative to league average, per the page footnote). E.g. Scott Foster: 20 G, 46.2 PF/g (+3.6 rel), 51.8 FTA/g (+3.8), 229.2 PTS/g, home W/L% .400. Implied league averages (median of value − relative): PF 42.6, FTA 48.0, PTS 225.4, FGA 175.0; weighted home win% .507.
**Processing**: Season end-year derived from ET date (2026-27 → 2027), with previous-season fallback if the table is empty (offseason). Officials matched to assignments by normalized name (strip punctuation/suffixes): 29 of tonight's 30 matched at probe time (`James Capers`→`James Capers Jr.`, `JB DeRosa`→`J.B. DeRosa`, `JD Ralls`→`J.D. Ralls`); unmatched officials (e.g. Chelisa Painter, no register row yet) render as 'no season sample yet' and are excluded from crew averages with the count shown. Crew tendency = games-weighted mean of the three officials' per-game environments. FGA/g is the pace proxy and is labeled as such.

### ESPN NBA scoreboard API (site.api.espn.com)
**Used by**: `refreshBoard` (tip times, team records/abbreviations, posted total & spread for context)
**Test command**: `curl -s 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261221'` → HTTP 200 JSON
**Sample output**: `dates=20261221` returned the Dec 21 ET slate (10 events, `2026-12-22T00:00Z PHI @ CHA` = 7:00pm ET, venue Spectrum Center, DraftKings odds incl. `overUnder` and `spread`); `dates=20261222` returned 3 games (TOR @ WSH, DET @ OKC, DAL @ GS). Event objects carry competitors with `homeAway`, team abbreviation/displayName, records, and `competitions[0].odds[0]`.
**Processing**: Fetch yesterday + today ET scoreboards, match assignment matchups via a 30-team city-alias map (handles `L.A. Lakers`/`LA Clippers`/`New York` etc.), attach tip time (rendered ET), abbreviations, records, total and spread when present. Odds are context beside crew points tendency only — no pick or recommendation is derived. Unmatched games still render from assignment data alone.

### Basketball-Reference official pages — career team history (www.basketball-reference.com)
**Used by**: `refreshBoard` (team-history layer on each game card)
**Test command**: `curl -sL -A 'Mozilla/5.0' 'https://www.basketball-reference.com/referees/fostesc99r.html'` → HTTP 200; official page ids come from the register's referee links (`/referees/<id>.html`)
**Sample output**: Table id `refs-summary` ("30 Teams", shipped inside an HTML comment; footnote: per 48 minutes, includes games since 1996-97). One row per team: `g`, `wins`, `losses`, `win_pct`, `pace`, `team_fta`/`team_pf`, `opp_fta`/`opp_pf`, `diff_fta`/`diff_pf` (team minus opponent). E.g. Scott Foster vs Philadelphia: 130 G, 55-75 (.423), FTA diff +0.8/48, PF diff -0.3/48; vs Charlotte: 117 G, .479, +2.9, -1.7. Young officials may lack rows for teams they haven't worked yet.
**Processing**: Only assigned officials (not alternates) are loaded, from a per-official DB cache (`ref_team_history`) with a 7-day TTL; missing/stale pages fetch in batches of 4, failures fall back to the stale cache row. Per game, each official's line vs the two teams is shown in the expansion, and a games-weighted crew pool (official-games; shared games count per official, labeled as such) shows on the card. Foul edge is displayed as opponent-minus-team so positive = friendlier on both edges. Methodology copy warns career W% mostly reflects team quality and samples span eras.

## Rejected approaches
- **Tried**: `https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json`
  **Why rejected**: HTTP 403 Access Denied from this environment; ESPN scoreboard covers the same need.
- **Tried**: Covers NBA referees betting stats page
  **Why rejected**: Table is JS-loaded; static HTML contains no referee rows. Basketball-Reference register is server-rendered and richer (home/visitor splits).
- **Tried**: Per-official history vs each team via box-score scraping (v1 assessment)
  **Why rejected**: Superseded in v2 by the official-page "30 Teams" table above — career samples, one fetch per assigned official, weekly cache. No box scores scraped.

## Long-term data behavior
- **Refresh policy**: `refreshBoard` fetches all sources server-side and saves one snapshot row via the SDK refresh helper (failed/empty fetch keeps the last good snapshot and records the error). Runs on the daily ~9:15am ET schedule (just after the NBA's ~9am posting), from a manual Refresh button, and on open when the cached snapshot is stale (>3 hours or from a previous ET date). BRef is fetched at most on those refreshes, never per page view; official team-history pages are cached per official for 7 days, so most refreshes fetch none.
- **Growth**: Snapshots pruned to the most recent few; one row per refresh, payload is the computed board JSON. Team-history cache holds one row per official ever assigned (~84 max).
- **Ordering**: Games by tip time by default; user can re-sort the slate by crew foul rate, points tendency, or home-whistle lean. Leaderboard defaults to fouls/g with a minimum-games filter.
- **Time semantics**: Assignment date and tip times in America/New_York (the NBA's posting clock); `as_of` fetch time rendered viewer-local with the ET assignment date labeled separately. Small-sample honesty: every tendency shows games behind it; early-season samples (~20 games/official) are flagged in methodology copy, and crew reads use plain thresholds vs league average, never causal claims.
