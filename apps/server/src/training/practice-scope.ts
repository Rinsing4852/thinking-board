import type { SqliteDatabase } from "../db/database.js";
import { mateLimit } from "./mate-preference.js";
import { activeProfileId } from "./profile.js";
import { now } from "../lib/ids.js";

/** Rolling game-play window, never the upload or analysis date. */
export function parseGameDays(value: unknown): number | null {
  if (value === undefined || value === null || value === "all") return null;
  const days = typeof value === "string" ? Number(value) : value;
  if (typeof days !== "number" || ![1, 2, 7, 30, 90].includes(days)) {
    throw new Error("Choose all games or games from the last 1, 2, 7, 30 or 90 days");
  }
  return days;
}

export function practiceScope(gameDays: number | null = null): { sql: string; params: string[] } {
  const days = parseGameDays(gameDays);
  if (days === null) return { sql: "", params: [] };
  const until = now();
  const since = new Date(Date.parse(until) - days * 86_400_000).toISOString();
  return {
    sql: `AND EXISTS (SELECT 1 FROM games practice_game WHERE practice_game.id = ti.game_id
      AND julianday(practice_game.played_at) >= julianday(?)
      AND julianday(practice_game.played_at) <= julianday(?))`,
    params: [since, until],
  };
}

/** Apply the profile limit to new tactical selections only. Saved rounds keep
 * the exact items they started with even if the default is changed later. */
export function newPracticeScope(db: SqliteDatabase, gameDays: number | null) {
  const scope = practiceScope(gameDays);
  const limit = mateLimit(db, activeProfileId(db) ?? '');
  return {
    sql: scope.sql + ` AND CASE ti.mode
      WHEN 'blunder_check' THEN NOT EXISTS (
        SELECT 1 FROM blunder_check_items b WHERE b.item_id=ti.id
        AND json_valid(b.evidence_json) AND json_extract(b.evidence_json,'$.proof.kind')='forced_mate'
        AND CAST(json_extract(b.evidence_json,'$.proof.mateIn') AS INTEGER)>?)
      WHEN 'punish_blunder' THEN NOT EXISTS (
        SELECT 1 FROM punish_blunder_items p WHERE p.item_id=ti.id
        AND json_valid(p.evidence_json) AND json_extract(p.evidence_json,'$.proof.kind')='forced_mate'
        AND CAST(json_extract(p.evidence_json,'$.proof.mateIn') AS INTEGER)>?)
      ELSE 1 END`,
    params: [...scope.params,limit,limit],
  };
}
