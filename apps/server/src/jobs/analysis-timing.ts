import type {ActiveSearch,AnalysisTiming} from '../../../../packages/contracts/src/api.js';
import type {SqliteDatabase} from '../db/database.js';

type TimedJob={
  status:string; started_at:string|null;completed_at:string|null;
  payload_json:string;progress_current:number;progress_total:number;
};

// A retry resets the job clock. Only count games finished during this attempt.
// Per-game time includes verification and training generation, excluding queue time.
export function analysisTiming(db:SqliteDatabase,job:TimedJob,workers:number,searches:ActiveSearch[],now=Date.now()):AnalysisTiming {
  const ids=JSON.parse(job.payload_json).gameIds as string[];
  const running=job.status==='running';
  const active=running?searches.filter(s=>ids.includes(s.gameId)):[];
  const end=running?now:Date.parse(job.completed_at??'');
  const start=Date.parse(job.started_at??'');
  const elapsedMs=end>=start?end-start:null;
  const completed=ids.slice(0,job.progress_current);
  const durations=completed.length&&elapsedMs!==null?db.prepare(`
    SELECT ar.started_at,ar.completed_at FROM json_each(?) selected
    JOIN analysis_runs ar ON ar.id=(SELECT id FROM analysis_runs
      WHERE game_id=selected.value AND status='completed' AND started_at>=? AND completed_at<=?
      ORDER BY completed_at DESC,rowid DESC LIMIT 1)
  `).all(JSON.stringify(completed),job.started_at,new Date(end).toISOString()) as {started_at:string;completed_at:string}[]:[];
  const times=durations.map(r=>Date.parse(r.completed_at)-Date.parse(r.started_at)).filter(n=>n>0);
  const averageMs=times.length?Math.round(times.reduce((a,b)=>a+b,0)/times.length):null;
  // Estimate outstanding work per lane only after a full wave has finished.
  let remainingMs=null;
  if(running&&averageMs&&times.length>=workers&&!JSON.parse(job.payload_json).stopRequested){
    const lanes=Array.from({length:workers},(_,i)=>active[i]?Math.max(0,averageMs-(now-active[i]!.startedAt)):0);
    for(let i=job.progress_current+active.length;i<job.progress_total;i++){
      const index=lanes.indexOf(Math.min(...lanes));
      lanes[index]=lanes[index]!+averageMs;
    }
    remainingMs=Math.max(...lanes)||null;
  }
  return {active,workers,elapsedMs,averageMs,remainingMs,finishedAt:job.completed_at};
}
