import fs from 'node:fs';
import path from 'node:path';
import {Chess} from 'chess.js';
import {afterEach,expect,it} from 'vitest';
import type {LearningFocusPlan,RecognitionRound} from '../../../../packages/contracts/src/api.js';
import {Database} from '../db/database.js';
import {ImportService} from '../imports/import-service.js';
import {setActiveProfile} from './profile.js';
import {FocusRecognitionService,recognitionSummary} from './focus-recognition.js';
import {learningCohort} from './learning-cohort.js';

let database:Database|undefined;
afterEach(()=>database?.close());

function fixture(){
  database=new Database(':memory:',path.resolve('migrations'));
  const db=database.connection,imports=new ImportService(db);
  const attackPgn=fs.readFileSync('scripts/fixtures/missed-queens.pgn','utf8').replace('[Date "2026.10.25"]','[Date "2026.10.25"]\n[TimeControl "600+0"]');
  const {profileId}=imports.import(attackPgn,'Opportunity learner');
  const profile=profileId!;
  setActiveProfile(db,profile);
  const attackGame=db.prepare('SELECT id FROM games WHERE profile_id=?').pluck().get(profile) as string;
  const addGame=(opponent:string,moves:string)=> {
    imports.import(`[White "Opportunity learner"]\n[Black "${opponent}"]\n[Date "2026.10.29"]\n[TimeControl "600+0"]\n[Result "0-1"]\n\n${moves}`,'Opportunity learner');
    return db.prepare('SELECT id FROM games WHERE black_name=?').pluck().get(opponent) as string;
  };
  const quietGame=addGame('Quiet opponent','1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 0-1');
  const threatGame=addGame('Threat opponent','1. Nf3 Nf6 2. Ng1 Ng8 3. f3 e5 4. g4 Qh4# 0-1');
  const cohort={engine_name:'Stockfish fixture',engine_version:'18',depth:18,multipv:3,threads:1,hash_mb:64,rule_version:'fixture'};
  db.prepare("UPDATE games SET headers_json=json_set(headers_json,'$.TimeControl','600+0') WHERE id=?").run(attackGame);
  function evidence(game:string,ply:number,loss:boolean,lines:Array<{after?:boolean;cp:number|null;mate?:number;san:string[]}>){
    const run=`run-${game}`;
    db.prepare(`
      INSERT INTO analysis_runs(id,game_id,engine_name,engine_version,depth,multipv,threads,hash_mb,analysis_version,status,started_at,completed_at)
      VALUES (?,?,?, '18',18,3,1,64,1,'completed','2026-10-30','2026-10-30')
    `).run(run,game,cohort.engine_name);
    const move=db.prepare('SELECT id,from_position_id,to_position_id FROM moves WHERE game_id=? AND ply=?').get(game,ply) as {id:string;from_position_id:string;to_position_id:string};
    db.prepare(`
      INSERT INTO move_assessments(id,run_id,move_id,eval_before_cp_white,eval_after_cp_white,comparison_loss,classification,meaningful)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(`assessment-${game}`,run,move.id,loss?(game===threatGame?30:-700):15,loss?(game===threatGame?-950:420):10,loss?1120:5,loss?'blunder':'good',Number(loss));
    db.prepare("INSERT INTO game_move_quality VALUES (?,?,?,50,30,20,75,?,'a1a2','Ra2')")
      .run(run,move.id,cohort.rule_version,loss?'blunder':'good');
    for(const [i,line] of lines.entries()){
      const position=line.after?move.to_position_id:move.from_position_id;
      const fen=db.prepare('SELECT fen FROM positions WHERE id=?').pluck().get(position) as string;
      const board=new Chess(fen),pv=line.san.map(san=>{
        const m=board.move(san);
        return m.from+m.to+(m.promotion??'');
      });
      const analysis=`position-${position}`;
      db.prepare('INSERT OR IGNORE INTO position_analyses(id,run_id,position_id,centipawns_white,mate_in_white,depth) VALUES(?,?,?,?,?,18)')
        .run(analysis,run,position,line.cp,line.mate??null);
      db.prepare('INSERT INTO engine_lines VALUES (?,?,?,?,?,?,?,?,?)').run(`line-${position}-${i}`,analysis,i+1,pv[0],line.san[0],line.cp,line.mate??null,JSON.stringify(pv),JSON.stringify(line.san));
    }
  }
  evidence(attackGame,56,true,[{cp:-700,san:['Qxh3','dxe5','Nxe5','f3','Rad8','gxh6']}]);
  evidence(quietGame,5,false,[
    {cp:30,san:['Bb5','a6','Ba4','Nf6']},{cp:20,san:['Bc4','Nf6','d3','d6']},{cp:10,san:['d4','exd4','Nxd4','Nf6']},
  ]);
  evidence(threatGame,7,true,[{after:true,cp:null,mate:-1,san:['Qh4#']}]);
  const plan:LearningFocusPlan={profileId:profile,gameDays:null,timeControl:'rapid',timeControls:['rapid'],cohort:learningCohort(cohort),
    eligibleGames:3,analysedGames:3,message:'',
    focus:{id:'attack:material',title:'Taking winning opportunities',reason:'',nextStep:'',provisional:false,games:3,dueCount:0,nextDueAt:null,sources:[],itemIds:[]},
    personalPlan:{id:'focus',evidenceStatus:'current',chosenAt:'2026-10-31',reviewedAt:'2026-10-31',studiedAt:null,reasonAtChoice:'',
      baseline:{groups:[],excludedGames:0},followUp:null,recall:{delayHours:24,studied:0,tested:0,recalled:0,revealed:0},
      recognition:recognitionSummary(db,'focus'),history:[]}};
  db.prepare(`
    INSERT INTO personal_learning_plans(id,profile_id,status,chosen_at,reviewed_at,snapshot_json,evidence_json,baseline_json)
    VALUES('focus',?,'active','2026-10-31','2026-10-31','{}','[]','{}')
  `).run(profile);
  return {service:new FocusRecognitionService(db,()=>plan),imports,db,quietGame,profile};
}

it('serves a blind mixed round, grades the first answer, and resumes without creating recall or analysis records',()=>{
  const f=fixture(),round=f.service.start('focus',null)!;
  expect(round.total).toBe(3);
  expect(round.position).toEqual({fen:expect.any(String),side:expect.stringMatching(/white|black/)});
  expect(round.feedback).toEqual([]);
  expect(f.service.start('focus',null)).toEqual(round);
  expect(()=>f.service.answer('focus',round.id,1,{kind:'quiet'})).toThrow('current position');
  expect(()=>f.service.answer('focus',round.id,0,{kind:'move',uci:'a1a1'})).toThrow();
  let state:RecognitionRound|null=round;
  while(state?.position) {
    const board=new Chess(state.position.fen);
    const move=board.get('h3')?.type==='q'?'d7h3':board.get('g4')?.type==='p'?'d8h4':'f3e5';
    const current=state.index;
    state=f.service.answer('focus',round.id,current,{kind:'move',uci:move});
    if(state?.position)expect(state.feedback).toEqual([]);
    expect(f.service.answer('focus',round.id,current,{kind:'quiet'})).toEqual(state);
  }
  expect(recognitionSummary(f.db,'focus')).toMatchObject({found:2,quiet:0,false_alarm:1,tactical:2,threats:1,quietBoards:1});
  expect(f.service.get('focus')).toEqual(state);
  expect(f.service.start('focus',round.id)).toBeNull();
  expect(f.db.prepare('SELECT COUNT(*) FROM training_attempts').pluck().get()).toBe(0);
  expect(f.db.prepare('SELECT COUNT(*) FROM jobs').pluck().get()).toBe(0);
  const other=f.imports.import('[White "Other"]\n[Black "Nobody"]\n\n1. c4 *','Other');
  setActiveProfile(f.db,other.profileId!);
  expect(()=>f.service.get('focus')).toThrow('current saved focus');
});

it('withholds a mixed check when the only quiet analysis is shallow or incomplete',()=>{
  const f=fixture();
  f.db.prepare('UPDATE position_analyses SET depth=8 WHERE position_id IN (SELECT id FROM positions WHERE game_id=?)').run(f.quietGame);
  expect(f.service.start('focus',null)).toBeNull();
  expect(f.db.prepare('SELECT COUNT(*) FROM focus_recognition_rounds').pluck().get()).toBe(0);
});

it('does not recycle a board the learner has already opened in game review',()=>{
  const f=fixture();
  f.db.prepare(`
    INSERT INTO game_review_snapshots(id,game_id,profile_id,source_revision,content_json,created_at)
    VALUES ('opened',?,?,'[]','{}','2026-10-31')
  `).run(f.quietGame,f.profile);
  expect(f.service.start('focus',null)).toBeNull();
});
