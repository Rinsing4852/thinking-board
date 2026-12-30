import {expect,it} from 'vitest';
import Database from 'better-sqlite3';
import {analysisTiming} from './analysis-timing.js';

it('estimates remaining work from this attempt, excluding old runs and other jobs',()=>{
 const db=new Database(':memory:');
 try{
   const start=Date.parse('2026-12-29T09:00:00Z');
   const at=(seconds:number)=>new Date(start+seconds*1000).toISOString();
   db.exec('CREATE TABLE analysis_runs(id TEXT,game_id TEXT,status TEXT,started_at TEXT,completed_at TEXT)');
   const add=db.prepare("INSERT INTO analysis_runs VALUES (?,?, 'completed',?,?)");
   add.run('old','a',at(-100),at(-10));
   add.run('new','b',at(0),at(60));
   add.run('next','c',at(0),at(90));
   const job={status:'running',started_at:at(0),completed_at:null,progress_current:3,progress_total:6,
     payload_json:JSON.stringify({gameIds:['a','b','c','d','e','f']})};
   const search={gameId:'d',startedAt:start+60000,stage:'verification' as const,done:17,total:20};
   const result=analysisTiming(db,job,2,[search,{...search,gameId:'unrelated'}],start+90000);
   expect(result).toMatchObject({active:[search],elapsedMs:90000,averageMs:75000,remainingMs:120000});
   expect(analysisTiming(db,{...job,progress_current:2},2,[],start+90000).remainingMs).toBeNull();
   expect(analysisTiming(db,{...job,status:'completed',completed_at:at(93)},2,[search])).toMatchObject({active:[],elapsedMs:93000,remainingMs:null});
 }finally{db.close();}
});
