import {VerificationDepthError} from '../analysis/verify-move.js';
import {isolatedBatch,longestFirst} from './isolated-batch.js';
import {loadConfig} from '../config.js';
import path from "node:path";
import { describe,expect,it,vi } from "vitest";
import { Database } from "../db/database.js";
import { JobWorker } from "./job-worker.js";
import type { AnalysisService } from "../analysis/analysis-service.js";

describe("requested analysis batches",()=>{
 it("resumes unfinished games and preserves completed progress when stopped",async()=>{
   const database=new Database(":memory:",path.resolve("migrations")),db=database.connection;
   db.prepare(`INSERT INTO jobs(id,kind,status,progress_current,progress_total,payload_json,created_at) VALUES ('batch','analyze_games','running',1,3,?,'2026-01-01')`).run(JSON.stringify({gameIds:["done","second","third"],profileId:"local",requestedByUser:true}));
   let seen:string[]=[];
   const fake={close:async()=>{},analyzeGames:async(ids:string[],progress:(n:number)=>void,shouldContinue:()=>boolean)=>{
     seen=ids;expect(shouldContinue()).toBe(true);progress(1);
     db.prepare("UPDATE jobs SET payload_json=json_set(payload_json,'$.stopRequested',json('true')) WHERE id='batch'").run();
     expect(shouldContinue()).toBe(false);return {analyzed:1,items:0};
   }} as unknown as AnalysisService;
   const worker=new JobWorker(db,fake);worker.start();await worker.close();
   expect(seen).toEqual(["second","third"]);
   const result=db.prepare("SELECT status,progress_current,result_json FROM jobs WHERE id='batch'").get() as {status:string;progress_current:number;result_json:string};
   expect(result).toMatchObject({status:"completed",progress_current:2});expect(JSON.parse(result.result_json)).toMatchObject({stopped:true});database.close();
 });
});

it('persists out-of-order completions and retries only the shallow game',async()=>{
 const database=new Database(':memory:',path.resolve('migrations')), db=database.connection;
 const games=['saved','shallow','fast','last'];
 db.prepare(`INSERT INTO jobs(id,kind,status,progress_current,progress_total,payload_json,created_at)
   VALUES ('batch','analyze_games','running',1,4,?,'2026-01-01')`).run(JSON.stringify({gameIds:games,requestedByUser:true}));
 const seen:string[]=[];
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const fake={close:async()=>{},analyzeIsolated:async(id:string)=>{
   seen.push(id);
   if(id==='shallow'&&seen.length===1){
     await gate;
     throw new VerificationDepthError({ply:1,minimum:14,target:18,reached:13,nodes:1,search:'test'});
   }
   if(id==='last')release();
   return 1;
 }} as unknown as AnalysisService;
 const run=async()=>{
   const worker=new JobWorker(db,fake,2);
   worker.start();
   await worker.close();
   return db.prepare("SELECT status,progress_current,json_extract(payload_json,'$.gameIds') ids FROM jobs").get();
 };
 try{
   expect(await run()).toEqual({status:'failed',progress_current:3,ids:JSON.stringify(['saved','fast','last','shallow'])});
   db.prepare("UPDATE jobs SET status='queued'").run();
   expect(await run()).toMatchObject({status:'completed',progress_current:4});
   expect(seen).toEqual(['shallow','fast','last','shallow']);
 }finally{database.close();}
});

it('stops dispatching and drains active games before reporting a worker failure',async()=>{
 let release!:()=>void; const done:string[]=[]; const gate=new Promise<void>(resolve=>{release=resolve;});
 const batch=isolatedBatch(['bad','active','waiting'],2,async id=>{
   if(id==='bad')throw new Error('engine failed');
   await gate;return 1;
 },id=>done.push(id),()=>true,()=>{});
 release();
 await expect(batch).rejects.toThrow('engine failed');
 expect(done).toEqual(['active']);
});

it('respects stop requests without discarding active games or dispatching duplicates',async()=>{
 let stop=false;
 const done:string[]=[];
 const analyze=async()=>{await Promise.resolve();stop=true;return 2;};
 const batch=(ids:string[])=>isolatedBatch(ids,2,analyze,id=>done.push(id),()=>!stop,()=>{});
 expect(await batch(['first','second','third'])).toEqual({analyzed:2,items:4});
 expect(done).toEqual(['first','second']);
 await expect(batch(['first','first'])).rejects.toThrow('Duplicate');
});

it('limits opt-in concurrency and prevents multiplying per-game threads',()=>{
 try{
   vi.stubEnv('STOCKFISH_GAME_WORKERS',undefined);
   expect(loadConfig().stockfishGameWorkers).toBe(1);
   for(const v of ['0','2.5','5','two']){
     vi.stubEnv('STOCKFISH_GAME_WORKERS',v);
     expect(()=>loadConfig()).toThrow('STOCKFISH_GAME_WORKERS');
   }
   vi.stubEnv('STOCKFISH_GAME_WORKERS','3');
   vi.stubEnv('STOCKFISH_THREADS','2');
   expect(()=>loadConfig()).toThrow('STOCKFISH_THREADS');
   vi.stubEnv('STOCKFISH_THREADS','1');
   expect(loadConfig().stockfishGameWorkers).toBe(3);
 }finally{vi.unstubAllEnvs();}
});

it('starts long games first and leaves ties and the original selection intact',()=>{
 const database=new Database(':memory:',path.resolve('migrations'));
 try{
   const db=database.connection;
   db.exec(`CREATE TEMP TABLE moves(game_id TEXT);
     INSERT INTO moves VALUES ('short'),('tie'),('long'),('long'),('long')`);
   const ids=['short','long','tie'];
   expect(longestFirst(db,ids)).toEqual(['long','short','tie']);
   expect(ids).toEqual(['short','long','tie']);
 }finally{database.close();}
});
