import type {FocusRecall} from '../../../../packages/contracts/src/api.js';
import type {SqliteDatabase} from '../db/database.js';

const delayHours = 24;
const delayMs = delayHours * 60 * 60 * 1000;
type Evidence = {itemId:string;runId:string;hash:string};
type Encounter = {
  started_at:string; answered_at:string|null; abandoned_at:string|null;
  has_feedback:number; outcome:string|null; move_correct:number|null;
  analysis_run_id:string|null; exercise_fingerprint:string|null;
};

/** One first delayed result per saved exercise, using start-time provenance. */
export function focusRecall(db:SqliteDatabase, profile:string, chosenAt:string, evidence:Evidence[], cutoff:number) {
  const result:FocusRecall = {delayHours,studied:0,tested:0,recalled:0,revealed:0};
  const ready:string[] = [];
  const encounters = db.prepare(`
    SELECT ta.started_at, ta.answered_at, ta.abandoned_at, ta.feedback_json IS NOT NULL AS has_feedback,
      ta.outcome, ta.move_correct, c.analysis_run_id, c.exercise_fingerprint
    FROM training_attempts ta JOIN training_items ti ON ti.id=ta.item_id
    LEFT JOIN training_game_review_context c ON c.attempt_id=ta.id
    WHERE ti.profile_id=? AND ti.id=? AND ta.started_at>=?
    ORDER BY ta.started_at, ta.rowid
  `);
  for (const item of evidence) {
    let studied = false;
    let tested = false;
    let lastExposure = -Infinity;
    for (const attempt of encounters.all(profile,item.itemId,chosenAt) as Encounter[]) {
      const started = Date.parse(attempt.started_at);
      if (!Number.isFinite(started) || started > cutoff) continue;
      const answered = Date.parse(attempt.answered_at ?? '');
      const completed = attempt.has_feedback && !attempt.abandoned_at && answered>=started && answered<=cutoff
        && attempt.analysis_run_id===item.runId && attempt.exercise_fingerprint===item.hash
        && ['excellent','partial','incorrect','revealed'].includes(attempt.outcome ?? '');
      if (completed && studied && started-lastExposure>=delayMs) {
        result.tested++;
        if (attempt.outcome==='revealed') result.revealed++;
        else if (attempt.move_correct===1) result.recalled++;
        tested = true;
        break;
      }
      if (completed) studied = true;
      // Opening the exercise or seeing feedback restarts the recorded wait.
      // A retry after an abandoned start cannot become that day's first check.
      lastExposure = Math.max(lastExposure,started,Number.isFinite(answered)&&answered<=cutoff?answered:started);
    }
    if (studied) {
      result.studied++;
      if (!tested && cutoff-lastExposure>=delayMs) ready.push(item.itemId);
    }
  }
  return {result,ready};
}
