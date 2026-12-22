import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row per successful board refresh; payload is the computed board JSON
// (assignments joined with season referee tendencies and ESPN game context).
// Only the refresh writes here; readers take the newest row.
export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  assignmentDate: text("assignment_date").notNull(),
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Career official-vs-team history cache, one row per official (keyed by their
// Basketball-Reference page id). Payload is a JSON map of team name to that
// official's career line against the team. Career numbers move slowly, so
// rows are reused for a week before re-fetching the official's page.
export const refTeamHistory = sqliteTable("ref_team_history", {
  officialId: text("official_id").primaryKey(),
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
