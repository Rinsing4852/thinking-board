import type { SqliteDatabase } from '../db/database.js';

export function mateLimit(db: SqliteDatabase, profile: string): number {
  const saved = Number(db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(`practice_mate:${profile}`));
  return Number.isInteger(saved) && saved >= 1 && saved <= 4 ? saved : 2;
}

export function saveMateLimit(db: SqliteDatabase, profile: string, value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 4) throw new Error('Choose a mate limit from 1 to 4 moves.');
  db.prepare('INSERT INTO app_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(`practice_mate:${profile}`, String(value));
}
