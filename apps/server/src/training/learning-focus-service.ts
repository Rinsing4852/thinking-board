import {focusTransfer,type StudyAnchor} from './focus-transfer.js';
import {linkFocusRound} from './daily-practice-link.js';
import {PersonalPlanStore} from './personal-plan-store.js';
import {learningCohort} from './learning-cohort.js';
import {Chess} from 'chess.js';
import type {LearningFocusPlan,TrainingSessionResponse} from '../../../../packages/contracts/src/api.js';
import type {SqliteDatabase} from '../db/database.js';
import {activeProfileId} from './profile.js';
import {now} from '../lib/ids.js';
import {parseGameDays} from './practice-scope.js';
import {timeControl} from '../analysis/game-quality-service.js';
import {significantMistake,worthwhileTacticalLine,tacticalPunishment,type SavedMoveAssessment} from '../analysis/tactical-punishment.js';
import {positionKey} from './practice-diversity.js';
import {mateLimit} from './mate-preference.js';
import {boundedMateVerifier,tacticalMotif} from '../games/game-tactical-evidence.js';
import {tacticalLesson} from '../../../../packages/contracts/src/tactical-lessons.js';
import type {V1TrainingService} from './v1-training-service.js';

type Game={identity_key:string|null;result:string;id:string;played_at:string;headers_json:string;white_name:string;black_name:string;player_color:'white'|'black';run_id:string;cohort:string;control:string};
type Item={id:string;game_id:string;source_move_id:string;ply:number;fenBefore:string;fenAfter:string;evidence_json:string;due_at:string;chance_loss:number|null;attempts:number;successes:number};
export class LearningFocusService {
 constructor(private readonly db:SqliteDatabase,private readonly training:V1TrainingService){}
 get(gameDays:number|null=null,requestedControl?:string,limit=3):LearningFocusPlan {
  const store=new PersonalPlanStore(this.db);let recommended:LearningFocusPlan;
  try{recommended=this.compute(gameDays,requestedControl,undefined,undefined,[],[],undefined,limit);}catch(error){
   const profile=activeProfileId(this.db);if(!profile||!store.has(profile))throw error;
   recommended={...this.compute(),focus:null};
  }
  return store.present(recommended,(days,control,focusId,cohort,anchors,recall,study)=>this.compute(days,control,focusId,cohort,anchors,recall,study,limit));
 }
 choose(profile:string,focusId:string,gameDays:number|null,control:string|undefined,expectedPlanId:string|null,expectedCohort?:string,fromGame=false):LearningFocusPlan {
  if(profile!==activeProfileId(this.db))throw new Error('Your player changed. Reload the learning focus.');
  const recommended=this.compute(gameDays,control,focusId,fromGame?expectedCohort:undefined);
  if(recommended.focus?.id!==focusId||expectedCohort&&recommended.cohort!==expectedCohort)throw new Error('The recommendation changed. Reload before saving.');
  new PersonalPlanStore(this.db).choose(profile,recommended,expectedPlanId);
  return this.get(gameDays,control);
 }
 keep(profile:string,planId:string,gameDays:number|null,control?:string):LearningFocusPlan {
  if(profile!==activeProfileId(this.db))throw new Error('Your player changed. Reload the learning focus.');
  new PersonalPlanStore(this.db).keep(profile,planId,this.compute(gameDays,control));return this.get(gameDays,control);
 }
 private compute(gameDays:number|null=null,requestedControl?:string,preferredFocus?:string,requestedCohort?:string,anchorIds:string[]=[],recallItems:string[]=[],study?:StudyAnchor|null,limit=3):LearningFocusPlan {
  gameDays=parseGameDays(gameDays);const profile=activeProfileId(this.db);
  if(!profile)return {profileId:null,gameDays,timeControl:null,timeControls:[],cohort:null,eligibleGames:0,analysedGames:0,focus:null,message:'Import and analyse some games to find a learning focus.'};
  const reviewedGames=(this.db.prepare(`SELECT g.*,ar.id AS run_id,ar.engine_name,ar.engine_version,ar.depth,ar.multipv,ar.threads,ar.hash_mb,
    (SELECT rule_version FROM game_move_quality WHERE run_id=ar.id LIMIT 1) AS rule_version
    FROM games g JOIN analysis_runs ar ON ar.game_id=g.id AND ar.status='completed'
    WHERE g.profile_id=? AND ar.id=(SELECT id FROM analysis_runs WHERE game_id=g.id AND status='completed' ORDER BY completed_at DESC,rowid DESC LIMIT 1)
    AND (g.id IN (SELECT id FROM games WHERE profile_id=? AND EXISTS(SELECT 1 FROM analysis_runs WHERE game_id=games.id AND status='completed') ORDER BY played_at DESC,id LIMIT 100)
      ${anchorIds.length?`OR g.id IN (${anchorIds.map(()=>'?').join(',')})`:''})
    ORDER BY g.played_at DESC,g.id`).all(profile,profile,...anchorIds) as Array<Game&{engine_name:string;engine_version:string;depth:number;multipv:number;threads:number;hash_mb:number;rule_version:string|null;initial_fen:string}>)
    .filter(g=>g.played_at&&Number.isFinite(Date.parse(g.played_at))&&Date.parse(g.played_at)<=Date.now()&&g.result!=='*'&&g.initial_fen===new Chess().fen())
    .map(g=>({...g,control:timeControl(g.headers_json),cohort:learningCohort(g)}));
  const games=reviewedGames.filter(g=>!gameDays||anchorIds.includes(g.id)||Date.parse(g.played_at)>=Date.now()-gameDays*86400000);
  const controls=[...new Set(games.map(g=>g.control))].sort(),control=requestedControl??(controls.includes('rapid')?'rapid':controls[0]??null);
  if(requestedControl&&!controls.includes(requestedControl))throw new Error('No analysed games for that time control.');
  const sameControl=games.filter(g=>g.control===control),cohort=requestedCohort??sameControl[0]?.cohort??null;
  const eligible=sameControl.filter(g=>g.cohort===cohort);
  const comparison=study?reviewedGames.filter(g=>g.control===control&&g.cohort===cohort&&
   (!gameDays||g.id===study.gameId||Date.parse(g.played_at)>=Date.parse(study.practisedAt)-gameDays*86400000)):eligible;
  const practiceGames=new Set(eligible.map(g=>g.id));
  const byGame=new Map([...eligible,...comparison].map(g=>[g.id,g]));
  const groups=new Map<string,Array<Item&{game:Game;pattern:string;motif:string;defending:boolean}>>();
  const maxMate=mateLimit(this.db,profile);
  // The budget applies to uncached searches only. A legal mate in one needs no tree search.
  const verifyMate=boundedMateVerifier(8);
  const unchecked=new Map<string,Set<string>>();
  const gameIds=[...byGame.keys()];
  for(const row of this.db.prepare(`SELECT ti.id,ti.game_id,ti.source_move_id,m.ply,p.fen AS fenBefore,a.fen AS fenAfter,bci.evidence_json,rs.due_at,rs.attempts,rs.successes
    FROM training_items ti JOIN blunder_check_items bci ON bci.item_id=ti.id JOIN moves m ON m.id=ti.source_move_id
    JOIN positions p ON p.id=m.from_position_id JOIN positions a ON a.id=m.to_position_id JOIN review_states rs ON rs.item_id=ti.id
    WHERE ti.profile_id=? AND ti.active=1 AND ti.mode='blunder_check'
      AND ti.game_id IN (${gameIds.map(()=>'?').join(',')||'NULL'}) ORDER BY ${anchorIds.length?`CASE WHEN ti.game_id IN (${anchorIds.map(()=>'?').join(',')}) THEN 0 ELSE 1 END,`:''}ti.created_at DESC,m.ply`).all(profile,...gameIds,...anchorIds) as Item[]){
   const game=byGame.get(row.game_id);if(!game)continue;
   let evidence:{detector?:string;exerciseKind?:string;proof?:{kind:string;mateIn?:number;pvUci?:string[]}};
   try{evidence=JSON.parse(row.evidence_json);}catch{continue;}
   if(evidence.detector!=='tactical-punishment-v4'||!Array.isArray(evidence.proof?.pvUci)||!['safety','missed_opportunity'].includes(evidence.exerciseKind??''))continue;
   const attacking=evidence.exerciseKind==='missed_opportunity',fen=attacking?row.fenBefore:row.fenAfter;
   const line=this.db.prepare(`SELECT el.move_uci AS uci,el.centipawns_white AS cp,el.mate_in_white AS mate,el.pv_uci_json AS pv FROM engine_lines el
     JOIN position_analyses pa ON pa.id=el.position_analysis_id JOIN positions p ON p.id=pa.position_id
     WHERE pa.run_id=? AND p.game_id=? AND p.fen=? AND el.move_uci=? ORDER BY el.rank LIMIT 1`)
     .get(game.run_id,game.id,fen,evidence.proof!.pvUci![0]) as {uci:string;cp:number|null;mate:number|null;pv:string}|undefined;
   if(!line)continue;
   const best=this.db.prepare(`SELECT el.centipawns_white AS cp,el.mate_in_white AS mate FROM engine_lines el
     JOIN position_analyses pa ON pa.id=el.position_analysis_id JOIN positions p ON p.id=pa.position_id
     WHERE pa.run_id=? AND p.game_id=? AND p.fen=? AND el.rank=1 LIMIT 1`).get(game.run_id,game.id,fen) as {cp:number|null;mate:number|null}|undefined;
   if(!best||!worthwhileTacticalLine({centipawnsWhite:best.cp,mateInWhite:best.mate},
     {centipawnsWhite:line.cp,mateInWhite:line.mate},fen.split(' ')[1]==='w'?'white':'black'))continue;
   let pv:string[];try{pv=JSON.parse(line.pv);}catch{continue;}
   if(JSON.stringify(pv)!==JSON.stringify(evidence.proof!.pvUci))continue;
   const proof=tacticalPunishment(row.fenBefore,fen,line.uci,line.pv,line.mate);if(!proof)continue;
   const assessment=this.db.prepare('SELECT * FROM move_assessments WHERE run_id=? AND move_id=?').get(game.run_id,row.source_move_id) as SavedMoveAssessment|undefined;
   if(!assessment||!significantMistake(assessment,game.player_color)&&!(attacking&&proof.kind==='forced_mate'))continue;
   if(proof.kind==='forced_mate'){
    if(proof.mateIn>maxMate)continue;
    const verified=verifyMate(fen,line.uci,proof.mateIn);
    if(verified===null){
     const key=(attacking?'attack':'defend')+':forced_mate';
     const excluded=unchecked.get(key)??new Set<string>();
     excluded.add(game.id);unchecked.set(key,excluded);
    }
    if(!verified)continue;
   }
   const motif=tacticalMotif(fen,{uci:line.uci,mate:line.mate,pv:line.pv},proof);
   const pattern=proof.kind==='forced_mate'?(attacking?'Finding short mates':'Preventing mating threats'):motif==='fork'?(attacking?'Spotting winning forks':'Preventing forks'):(attacking?'Taking winning opportunities':'Preventing material loss');
   const key=(attacking?'attack':'defend')+':'+(motif==='fork'?'fork':proof.kind);
   row.chance_loss=this.db.prepare('SELECT chance_loss FROM game_move_quality WHERE run_id=? AND move_id=?').pluck().get(game.run_id,row.source_move_id) as number|undefined??null;
   const list=groups.get(key)??[];list.push({...row,game,pattern,motif,defending:!attacking});groups.set(key,list);
  }
  const ranked=[...groups].flatMap(([key,allItems])=>{
   const items=allItems.filter(item=>practiceGames.has(item.game_id));
   if(!items.length)return [];
   const unique=[...new Map([...items].sort((a,b)=>(a.chance_loss??0)-(b.chance_loss??0)).map(item=>[item.game_id,item])).values()];
   // Decay by games played. Simply taking a break cannot change the recommendation.
   const recent=unique.reduce((sum,item)=>sum+Math.exp(-Math.max(0,eligible.findIndex(g=>g.id===item.game_id))/20),0);
   return [{key,items,allItems,unique,score:recent,severity:unique.reduce((sum,item)=>sum+(item.chance_loss??0),0)/unique.length}];
  }).sort((a,b)=>b.score-a.score||b.severity-a.severity||a.key.localeCompare(b.key));
  const top=preferredFocus?ranked.find(group=>group.key===preferredFocus):ranked[0];
  const unverified=new Set(top?unchecked.get(top.key):[...unchecked.values()].flatMap(ids=>[...ids]));
  // A verified occurrence already answers the game-level question.
  for(const item of top?.allItems??[])unverified.delete(item.game_id);
  const excluded=eligible.filter(game=>unverified.has(game.id)).length;
  const recall=new Set(recallItems);
  const due=top?.items.filter(item=>item.due_at<=now()).sort((a,b)=>
   Number(recall.has(b.id))-Number(recall.has(a.id))||
   Number(b.attempts>b.successes)-Number(a.attempts>a.successes)||
   b.game.played_at.localeCompare(a.game.played_at))??[];
  const selected:typeof due=[];
  const boards=new Set<string>();
  for(const item of due){
   const board=positionKey(item.defending?item.fenAfter:item.fenBefore);
   if(boards.has(board)||selected.some(chosen=>chosen.game_id===item.game_id))continue;
   boards.add(board);selected.push(item);
   if(selected.length===limit)break;
  }
  const sources=top?[...top.unique].sort((a,b)=>b.game.played_at.localeCompare(a.game.played_at)).slice(0,5):[];
  const example=sources[0];
  const focus=top&&example?{id:top.key,title:example.pattern,provisional:top.unique.length<2,games:top.unique.length,
    lesson:tacticalLesson(example.motif,example.defending),
    transfer:focusTransfer(this.db,comparison,top.allItems,profile,study,unverified),
    reason:`${top.unique.length<2?'Provisional: one supporting game.':'Recurring pattern.'} Seen in ${top.unique.length} of ${eligible.length-excluded} comparable analysed games.${excluded?` ${excluded} excluded pending mate verification.`:''}`,
    nextStep:selected.length?`Practise ${selected.length} due positions from different games, then revisit the supporting decisions.`:'No positions are due. Review a supporting game or return after the next scheduled review.',
    dueCount:selected.length,nextDueAt:top.items.map(item=>item.due_at).sort()[0]??null,
    sources:sources.map(item=>({gameId:item.game_id,ply:item.ply-1,checkpointId:`engine:${item.source_move_id}`,white:item.game.white_name,black:item.game.black_name,playedAt:item.game.played_at})),itemIds:selected.map(item=>item.id)}:null;
  return {profileId:profile,gameDays,timeControl:control,timeControls:controls,cohort,eligibleGames:eligible.length-excluded,analysedGames:games.length,focus,
    message:!focus&&excluded?`${excluded} games still need mate verification. No verified focus yet.`:focus?'Based on verified tactical exercises in up to 100 recent analysed games. Other weaknesses may be unclassified.':'No verified tactical pattern is available in this evidence window. This is not proof of mistake-free play.'};
 }
 start(profileId:string,focusId:string,gameDays:number|null=null,control?:string,limit=3):TrainingSessionResponse{
  if(profileId!==activeProfileId(this.db))throw new Error('Your player changed. Reload the learning focus.');
  const active=this.training.activeSession();if(active){linkFocusRound(this.db,profileId,active);return {...active,message:'Resume your existing practice first; the new focus can follow.'};}
  const plan=this.get(gameDays,control,limit);
  if(plan.focus?.id!==focusId||!plan.focus.itemIds.length)throw new Error('This focus changed or no positions are due. Refresh the plan.');
  const session=this.training.createSession(limit,plan.gameDays,plan.focus.itemIds);
  linkFocusRound(this.db,profileId,session);
  return session;
 }
}
