import {createHash} from 'node:crypto';
import type {SqliteDatabase} from '../db/database.js';
import type {AppConfig} from '../config.js';
import type {EngineAnalysis,EngineHistory} from './uci-engine.js';
import {QUALITY_VERSION} from './move-quality.js';

// Only initial unrestricted searches. Never substitute opening explorer,
// verification or restricted played-move scores for a whole-game search.
export class GameOpeningCache {
  hits=0;
  misses=0;
  constructor(private db:SqliteDatabase,private capacity=2048) {
    if(!Number.isInteger(capacity)||capacity<1)throw new Error('Invalid cache size');
    db.exec(`CREATE TABLE IF NOT EXISTS game_opening_searches (
      access INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE,
      result TEXT NOT NULL, checksum TEXT NOT NULL
    ) STRICT`);
  }

  async lookup(config:AppConfig,engine:string,fen:string,history:EngineHistory,search:()=>Promise<EngineAnalysis>){
    if(history.moves.length>24||history.drawClaimed)return search();
    const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
    const key=digest(JSON.stringify(['baseline-v1',QUALITY_VERSION,engine,config.stockfishBinary,
      config.stockfishDepth,config.stockfishMultiPv,config.stockfishThreads,config.stockfishHashMb,
      history.initialFen,history.moves,fen]));
    const row=this.db.prepare('SELECT result,checksum FROM game_opening_searches WHERE key=?').get(key) as
      {result:string;checksum:string}|undefined;
    if(row&&digest(key+row.result)===row.checksum){
      this.db.prepare('INSERT OR REPLACE INTO game_opening_searches(key,result,checksum) VALUES(?,?,?)')
        .run(key,row.result,row.checksum);
      this.hits++;
      return JSON.parse(row.result) as EngineAnalysis;
    }
    this.misses++;
    const analysis=await search();
    if(analysis.depth===config.stockfishDepth&&analysis.lines.length===config.stockfishMultiPv&&
      analysis.lines.every((l,i)=>l.depth===analysis.depth&&l.rank===i+1&&l.moveUci&&l.pvUci[0]===l.moveUci)){
      const result=JSON.stringify(analysis);
      this.db.transaction(()=>{
        this.db.prepare('INSERT OR REPLACE INTO game_opening_searches(key,result,checksum) VALUES(?,?,?)')
          .run(key,result,digest(key+result));
        this.db.prepare(`DELETE FROM game_opening_searches WHERE access IN
          (SELECT access FROM game_opening_searches ORDER BY access DESC LIMIT -1 OFFSET ?)`).run(this.capacity);
      })();
    }
    return analysis;
  }
}
