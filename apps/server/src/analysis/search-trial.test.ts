import {expect,it} from 'vitest';
import {SearchTrial} from './search-trial.js';
import Database from 'better-sqlite3';
import {AnalysisService} from './analysis-service.js';
import {loadConfig} from '../config.js';

it('prevents experimental grading on a persistent library and keeps learner decisions and mate checks',()=>{
 const trial=new SearchTrial('combined');
 expect(()=>new AnalysisService({memory:false} as Database.Database,loadConfig(),undefined,true,trial)).toThrow('disposable');
 const db=new Database(':memory:');
 db.exec("CREATE TABLE games(id TEXT,player_color TEXT);INSERT INTO games VALUES ('one','black'),('two','white')");
 for(const [id,side,opponent] of [['one','black','white'],['two','white','black']] as const){
   trial.begin(db,id);
   expect(trial.verify(side,'possible-error')).toBe(true);
   expect(trial.candidates(side,3)).toBe(3);
   expect(trial.candidates(opponent,3)).toBe(1);
   expect(trial.verify(opponent,'possible-error')).toBe(false);
   expect(trial.verify(opponent,'mate')).toBe(true);
   expect(trial.verify(opponent,'search-disagreement')).toBe(true);
 }
 db.close();
});
