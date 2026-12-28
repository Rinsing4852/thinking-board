import type { SqliteDatabase } from '../db/database.js';
import type { GameQualityService } from '../analysis/game-quality-service.js';

type Provider = 'lichess'|'chesscom';
export type Sources = Partial<Record<Provider,string>>;
type Sync = (source:Provider,profileId:string,username:string)=>Promise<{imported:number;rejected:number}>;
type Schedule = {sources?:Sources;syncResults?:Partial<Record<Provider,number|'failed'|'partial'>>;time:string;zone:string;through:string;checkedAt?:string;queued?:number;jobId?:string|null;skipped?:number};
const key = (profile:string) => 'daily_analysis:'+profile;

function localClock(date:Date,zone:string) {
  const parts = new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
  const fields = Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return {day:[fields.year,fields.month,fields.day].join('-'),time:fields.hour+':'+fields.minute};
}

export class AnalysisSchedule {
  constructor(private db:SqliteDatabase,private quality:GameQualityService,private sync?:Sync) {}
  private running=false;

  private save(profile:string,value:Schedule) {
    this.db.prepare('INSERT INTO app_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key(profile),JSON.stringify(value));
  }

  configure(profile:string,time:string|null,zone:string,date=new Date(),sources:Sources={}) {
    if(time===null){
      this.db.prepare('DELETE FROM app_state WHERE key=?').run(key(profile));
      return;
    }
    if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw new Error('Invalid time');
    const clock=localClock(date,zone);
    // Saving a time that has passed must never trigger an immediate backlog.
    const raw=this.db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(key(profile)) as string|undefined;
    const previous:Schedule|undefined=raw?JSON.parse(raw):undefined;
    const ranToday=previous?.checkedAt&&localClock(new Date(previous.checkedAt),zone).day===clock.day;
    this.save(profile,{...previous,time,zone,sources,through:ranToday||clock.time>time?clock.day:''});
  }

  status(profile:string,date=new Date()) {
    const raw=this.db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(key(profile)) as string|undefined;
    const schedule:Schedule|null=raw?JSON.parse(raw):null;
    const jobs=this.db.prepare(`SELECT id,status,progress_current AS done,progress_total AS total
      FROM jobs WHERE kind='analyze_games' AND json_extract(payload_json,'$.profileId')=?
      ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, rowid DESC LIMIT 1`).get(profile);
    const batch=schedule?.jobId?this.db.prepare(`SELECT status, progress_current AS done, progress_total AS total,
      json_extract(result_json,'$.stopped') AS stopped FROM jobs WHERE id=? AND json_extract(payload_json,'$.profileId')=?`)
      .get(schedule.jobId,profile):null;
    let nextDay=null;
    if(schedule){
      const {day}=localClock(date,schedule.zone);
      const next=new Date(day+'T00:00:00Z');
      if(schedule.through>=day)next.setUTCDate(next.getUTCDate()+1);
      nextDay=next.toISOString().slice(0,10);
    }
    return {profileId:profile,schedule,job:jobs??null,batch,nextDay};
  }

  async tick(date=new Date()) {
    if(this.running)return;
    this.running=true;
    try{await this.run(date);}finally{this.running=false;}
  }

  private async run(date:Date) {
    const profiles=this.db.prepare(`SELECT p.id FROM player_profiles p JOIN app_state s ON s.key='daily_analysis:'||p.id`).all() as {id:string}[];
    const errors:unknown[]=[];
    for(const {id} of profiles){
      try{
        const read=()=>this.db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(key(id)) as string|undefined;
        const raw=read();
        if(!raw)continue;
        const schedule:Schedule=JSON.parse(raw);
        const {day,time}=localClock(date,schedule.zone);
        if(day<=schedule.through||time<schedule.time)continue;
        const syncResults:Schedule['syncResults']={};
        for(const source of ['lichess','chesscom'] as const){
          const username=schedule.sources?.[source];
          if(!username||read()!==raw)continue;
          try{
            if(!this.sync)throw new Error('Scheduled imports unavailable');
            const result=await this.sync(source,id,username);
            syncResults[source]=result.rejected?'partial':result.imported;
          }catch{syncResults[source]='failed';}
        }
        // No network calls inside the transaction. Honour edits made during import.
        this.db.transaction(()=>{
          if(read()!==raw)return;
          const result=this.db.prepare('SELECT 1 FROM games WHERE profile_id=? LIMIT 1').get(id)
            ?this.quality.enqueue(id,{all:true},true):{id:null,queued:0,alreadyQueued:0,alreadyAnalyzed:0};
          this.save(id,{...schedule,syncResults,through:day,checkedAt:date.toISOString(),queued:result.queued,jobId:result.id,skipped:result.alreadyAnalyzed+result.alreadyQueued});
        }).immediate();
      }catch(error){errors.push(error);}
    }
    if(errors.length)throw new AggregateError(errors,'Some player schedules could not run');
  }
}
