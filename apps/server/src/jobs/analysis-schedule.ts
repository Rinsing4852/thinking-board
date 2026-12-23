import type { SqliteDatabase } from '../db/database.js';
import type { GameQualityService } from '../analysis/game-quality-service.js';

type Schedule = {time:string;zone:string;through:string;checkedAt?:string;queued?:number};
const key = (profile:string) => 'daily_analysis:'+profile;

function localClock(date:Date,zone:string) {
  const parts = new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
  const fields = Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return {day:[fields.year,fields.month,fields.day].join('-'),time:fields.hour+':'+fields.minute};
}

export class AnalysisSchedule {
  constructor(private db:SqliteDatabase,private quality:GameQualityService) {}

  private save(profile:string,value:Schedule) {
    this.db.prepare('INSERT INTO app_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key(profile),JSON.stringify(value));
  }

  configure(profile:string,time:string|null,zone:string,date=new Date()) {
    if(time===null){
      this.db.prepare('DELETE FROM app_state WHERE key=?').run(key(profile));
      return;
    }
    if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw new Error('Invalid time');
    const clock=localClock(date,zone);
    // Saving a time that has passed must never trigger an immediate backlog.
    this.save(profile,{time,zone,through:clock.time>time?clock.day:''});
  }

  status(profile:string) {
    const raw=this.db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(key(profile)) as string|undefined;
    const schedule:Schedule|null=raw?JSON.parse(raw):null;
    const jobs=this.db.prepare(`SELECT id,status,progress_current AS done,progress_total AS total
      FROM jobs WHERE kind='analyze_games' AND json_extract(payload_json,'$.profileId')=?
      ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, rowid DESC LIMIT 1`).get(profile);
    return {profileId:profile,schedule,job:jobs??null};
  }

  tick(date=new Date()) {
    const profiles=this.db.prepare(`SELECT p.id FROM player_profiles p JOIN app_state s ON s.key='daily_analysis:'||p.id`).all() as {id:string}[];
    for(const {id} of profiles){
      this.db.transaction(()=>{
        const raw=this.db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(key(id)) as string|undefined;
        if(!raw)return;
        const schedule:Schedule=JSON.parse(raw);
        const {day,time}=localClock(date,schedule.zone);
        if(day<=schedule.through||time<schedule.time)return;
        const queued=this.db.prepare('SELECT 1 FROM games WHERE profile_id=? LIMIT 1').get(id)
          ?this.quality.enqueue(id,{all:true},true).queued:0;
        this.save(id,{...schedule,through:day,checkedAt:date.toISOString(),queued});
      }).immediate();
    }
  }
}
