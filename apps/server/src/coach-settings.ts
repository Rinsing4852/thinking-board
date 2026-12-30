import {openAIConfig,usage,reserve} from './openai-coach.js';
import {createHash} from 'node:crypto';
import {isIPv4} from 'node:net';
import type {SqliteDatabase} from './db/database.js';
import {areas,defaults,type Area,type Revision,type Rating,type Settings} from '../../../packages/contracts/src/coach.js';

export function localHost(host:string|undefined){
  return !!host&&(['localhost','ollama','127.0.0.1'].includes(host)||
    (isIPv4(host)&&/^(10|192[.]168|172[.](?:1[6-9]|2[0-9]|3[01]))[.]/.test(host)));
}
export function models(){
  const cloud=openAIConfig();
  if(cloud)return cloud.issue?[]:[cloud.model];
  if(process.env.COACH_PROVIDER&&process.env.COACH_PROVIDER!=='ollama')return [];
  if(!localHost(process.env.COACH_HOST)||!process.env.COACH_MODEL)return [];
  return [...new Set([process.env.COACH_MODEL,...(process.env.COACH_TRIAL_MODELS??'').split(',')].map(m=>m.trim())
    .filter(m=>/^[\w][\w.:-]{0,99}$/.test(m)&&!/cloud/i.test(m)))].slice(0,6);
}
export const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function compare(ratings:Rating[],model:string){
  const count=ratings.length;
  const mean=ratings.reduce((sum,r)=>sum+r.score,0)/(count||1);
  const gain=ratings.reduce((sum,r)=>sum+r.score-r.baseline,0)/(count||1);
  return {model,count,mean,gain,critical:ratings.filter(r=>r.critical).length};
}
export function recommend(reports:ReturnType<typeof compare>[]){
  return reports.filter(r=>r.count>=50&&r.mean>=8&&r.gain>=1&&!r.critical)
    .sort((a,b)=>b.gain-a.gain||b.mean-a.mean)[0]?.model??null;
}
type Trial={index:number;group:string;rating?:Rating};
export class CoachSettings{
  constructor(private db:SqliteDatabase,private player:string){}
  private key(name:string){return 'coach:'+this.player+':'+name;}
  private read<T>(name:string):T|undefined{
    const value=this.db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(this.key(name)) as string|undefined;
    return value?JSON.parse(value):undefined;
  }
  private write(name:string,value:unknown){
    this.db.prepare('INSERT INTO app_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(this.key(name),JSON.stringify(value));
  }
  private history(area:Area){return this.read<Revision[]>(area)??[];}
  current(area:Area):Revision{
    const saved=this.history(area)[0];
    return saved??{prompt:defaults[area],model:models()[0]??'',version:0};
  }
  group(area:Area,prompt:string,model:string){return hash([1,area,prompt,model]);}
  settings():Settings{
    const available=models();
    const result={} as Settings['areas'];
    for(const area of areas){
      const current=this.current(area);
      const reports=available.map(model=>{
        const group=this.group(area,current.prompt,model);
        const rows=this.db.prepare("SELECT value FROM app_state WHERE key GLOB ?").pluck()
          .all(this.key('trial:'+group+':*')) as string[];
        return compare(rows.flatMap(row=>(JSON.parse(row) as Trial).rating??[]),model);
      });
      result[area]={...current,history:this.history(area).slice(1),reports,recommendation:recommend(reports)};
    }
    return {openai:this.usage(),profileId:this.player,models:available,areas:result};
  }
  save(area:Area,revision:Revision){
    const current=this.current(area);
    if(current.version!==revision.version)throw new Error('Prompt changed. Reload before saving.');
    if(!revision.prompt.trim()||revision.prompt.length>800)throw new Error('Enter a prompt of up to 800 characters.');
    if(revision.model&&revision.model!==current.model&&!models().includes(revision.model))throw new Error('Unknown model.');
    const updated={...revision,prompt:revision.prompt.trim(),version:current.version+1};
    this.write(area,[updated,current,...this.history(area).slice(1)].slice(0,11));
    return this.settings();
  }
  confirmation(ticket:string){return hash([this.player,ticket]);}
  usage(){return usage(this.db);}
  reserve(model:string){return reserve(this.db,model);}
  trial(ticket:string){return this.read<Trial>('trial:'+ticket);}
  cache(ticket:string,group:string,index:number){this.write('trial:'+ticket,{group,index});}
  rate(ticket:string,rating:Rating){
    const trial=this.trial(ticket);
    if(!trial)throw new Error('Unknown comparison.');
    if(trial.index===0&&rating.baseline!==rating.score)throw new Error('Identical suggestions require equal ratings.');
    this.write('trial:'+ticket,{...trial,rating});
  }
}
