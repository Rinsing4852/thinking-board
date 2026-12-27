import type {SqliteDatabase} from '../db/database.js';

// Reserve reading and feedback time. Long interruptions and instant reveals
// are poor predictors of the next session's length.
function seconds(samples:number[],fallback:number,min:number,max:number){
  const times=samples.filter(ms=>ms>=2000&&ms<=300000).sort((a,b)=>a-b);
  if(times.length<5)return fallback;
  return Math.max(min,Math.min(max,Math.ceil(times[Math.floor(times.length/2)]!/1000)+min/2));
}

export function dailyPace(db:SqliteDatabase,profile:string){
  const games=db.prepare(`SELECT a.duration_ms FROM training_attempts a JOIN training_items i ON i.id=a.item_id
    WHERE i.profile_id=? AND a.answered_at IS NOT NULL AND a.outcome!='revealed' AND a.abandoned_at IS NULL
    ORDER BY a.answered_at DESC LIMIT 25`).pluck().all(profile) as number[];
  const openings=db.prepare(`SELECT e.response_ms FROM opening_review_events e JOIN opening_review_sessions s ON s.id=e.session_id
    WHERE s.profile_id=? ORDER BY e.created_at DESC LIMIT 25`).pluck().all(profile) as number[];
  return {game:seconds(games,150,90,240),opening:seconds(openings,45,30,90)};
}

export function allocateTime(minutes:number,pace:{game:number;opening:number},games:number,openings:number,focused:boolean){
  const budget=minutes*60;
  const reserve=Math.min(openings*pace.opening,budget*(focused ? 0.25 : 0.4));
  const first=Math.min(games,Math.floor((budget-reserve)/pace.game));
  const openingCount=Math.min(openings,Math.floor((budget-first*pace.game)/pace.opening));
  const thinkingCount=Math.min(games,Math.floor((budget-openingCount*pace.opening)/pace.game));
  return {openingCount,thinkingCount,estimate:Math.ceil((thinkingCount*pace.game+openingCount*pace.opening)/60)};
}
