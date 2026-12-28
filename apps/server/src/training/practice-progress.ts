import type {SqliteDatabase} from '../db/database.js';
import {calendarDay,OpeningActivityService} from '../openings/opening-activity-service.js';
import {REVIEWED_RESULTS} from '../games/game-review-progress.js';
import {ensureActiveProfile} from './profile.js';
import {now} from '../lib/ids.js';

// Repeated attempts count once towards coverage. The scheduler independently
// decides when to bring an exercise back, including after an assisted answer.
export function gameExercises(db:SqliteDatabase,profile:string){
  const rows=db.prepare(`WITH answered AS (
    SELECT DISTINCT a.item_id FROM training_attempts a JOIN training_items i ON i.id=a.item_id
    WHERE i.profile_id=? AND a.answered_at IS NOT NULL AND a.abandoned_at IS NULL
  )
  SELECT i.game_id,COUNT(*) AS total,COUNT(a.item_id) AS practised
  FROM training_items i LEFT JOIN answered a ON a.item_id=i.id
  WHERE i.profile_id=? AND i.active=1 AND i.mode!='diagnosis_only' GROUP BY i.game_id`)
    .all(profile,profile) as {game_id:string;total:number;practised:number}[];
  return new Map(rows.map(({game_id,...counts})=>[game_id,counts]));
}

export function practiceToday(db:SqliteDatabase){
  const activity=new OpeningActivityService(db).get();
  const profile=ensureActiveProfile(db);
  const timestamp=now();
  const since=new Date(Date.parse(timestamp)-36*3600000).toISOString();
  const today=(time:string)=>calendarDay(time,activity.timeZone)===activity.date;
  const exercises=db.prepare(`SELECT i.id,MAX(a.answered_at) AS at FROM training_attempts a
    JOIN training_items i ON i.id=a.item_id WHERE i.profile_id=? AND a.abandoned_at IS NULL
    AND a.answered_at BETWEEN ? AND ? GROUP BY i.id`).all(profile,since,timestamp) as {at:string}[];
  const lessons=db.prepare(`SELECT completed_at AS at FROM opening_lesson_attempts
    WHERE profile_id=? AND status='completed' AND completed_at BETWEEN ? AND ?`).all(profile,since,timestamp) as {at:string}[];
  const events=db.prepare(`SELECT s.game_id,a.checkpoint_id,a.created_at,a.result FROM game_review_local_attempts a
    JOIN game_review_snapshots s ON s.id=a.snapshot_id WHERE s.profile_id=? AND a.created_at BETWEEN ? AND ?
    AND a.checkpoint_id LIKE 'engine:%' ORDER BY a.rowid`).all(profile,since,timestamp) as
    {game_id:string;checkpoint_id:string;created_at:string;result:string}[];
  const decisions=new Set<string>();
  for(const event of events){
    if(today(event.created_at)&&REVIEWED_RESULTS.has(event.result))decisions.add(event.game_id+':'+event.checkpoint_id);
  }
  return {exercises:exercises.filter(row=>today(row.at)).length,decisions:decisions.size,
    openings:activity.completedToday,lessons:lessons.filter(row=>today(row.at)).length};
}
