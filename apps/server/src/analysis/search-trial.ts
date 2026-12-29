import type {SqliteDatabase} from '../db/database.js';
import type {EngineAnalysis} from './uci-engine.js';

export const modes=['control','backwards','learner','adjacent','single','combined'] as const;
export type TrialMode=typeof modes[number];
type Stage='position'|'played'|'verification';
type Color='white'|'black';

// Deliberately unavailable to the application job queue. Experimental grades
// have no place in a learner's saved reports, exercises or comparison cohorts.
export class SearchTrial {
  readonly timings:Record<string,{calls:number;ms:number}>={};
  private learner:Color|undefined;
  constructor(readonly mode:TrialMode){
    if(!modes.includes(mode))throw new Error('Unknown trial mode');
  }
  begin(db:SqliteDatabase,gameId:string){
    if(!db.memory)throw new Error('Analysis trials require a disposable in-memory database');
    this.learner=db.prepare('SELECT player_color FROM games WHERE id=?').pluck().get(gameId) as Color;
  }
  get backwards(){return this.mode==='backwards'||this.mode==='combined';}
  get adjacent(){return this.mode==='adjacent'||this.mode==='combined';}
  candidates(side:Color,normal:number){
    return (this.mode==='single'||this.mode==='combined')&&side!==this.learner?1:normal;
  }
  verify(side:Color,reason:string){
    // Retain mating and contradictory evidence for both sides.
    return (this.mode!=='learner'&&this.mode!=='combined')||side===this.learner||reason!=='possible-error';
  }
  async measure(stage:Stage,side:Color,work:()=>Promise<EngineAnalysis>){
    const key=stage+(side===this.learner?'Own':'Opponent');
    const entry=this.timings[key]??={calls:0,ms:0};
    const start=performance.now();
    try{return await work();}
    finally{entry.calls++;entry.ms+=performance.now()-start;}
  }
}
