import {decisionLines} from './decision-lines.js';
import {worthwhileTacticalLine} from "../analysis/tactical-punishment.js";
import {completedTrainingReview} from './training-review-link.js';
import {gameReviewProgress,type ReviewEvent} from "./game-review-progress.js";
import {gameSource} from './game-source.js';
import type {CrossGameSelection,GameErrorType,GameSource,GameLibraryAnalysis} from '../../../../packages/contracts/src/api.js';
import {forcedMate,tacticalEvidence,verifiedMatingAnswers} from "./game-tactical-evidence.js";
import { CandidateGenerator } from "../analysis/candidate-generator.js";
import { Chess } from "chess.js";
import type { GameOpeningConnection,GameReplayAction,GameReplayCheckpoint,GameReplayMove,GameReplayResponse,GameReviewTeachingLine,Color,GamePracticeRound } from "../../../../packages/contracts/src/api.js";
import {betterContinuationLabel,opponentContinuationLabel} from "../../../../packages/contracts/src/tactical-lessons.js";
import { GAME_PRACTICE_FILTERS, selectGamePractice } from "../../../../packages/contracts/src/game-practice.js";
import type { SqliteDatabase } from "../db/database.js";
import { conciseExplanation } from '../../../../packages/contracts/src/tactical-lessons.js';
import { mateLimit } from '../training/mate-preference.js';
import { activeProfileId } from "../training/profile.js";
import { id,now } from "../lib/ids.js";
import { openingPositionKey } from "../openings/opening-content.js";
import type { OpeningGameService } from "../openings/opening-game-service.js";
import type { OpeningReviewService } from "../openings/opening-review-service.js";

type Answer={uci:string;san:string};
type Point=Omit<GameReplayCheckpoint,"attempts"|"recalled"|"canRecall">&{
  matingAnswers?:Record<string,number>; answers:Answer[]; teachingLines?:GameReviewTeachingLine[]; priorityLoss?:number; prioritySeverity?:number; answerNotes?:Record<string,string>; explanation:string; sourceMoveId:string; repertoireId?:string; positionId?:string|undefined;
};
type Snapshot={playerColor:Color;initialFen:string;moves:GameReplayMove[];points:Point[];analysisPending:boolean;evidenceVersion?:number};
type State={ply:number;point:string|null;phase:GameReplayResponse["phase"];outcome:string;message:string;answerMove:string|null;tries:number;keyStudyComplete?:boolean;keyStudySeen?:string[];practice?:GamePracticeRound};
type Saved={snapshot_id:string;version:number;state_json:string;content_json:string;source_revision:string;created_at:string};
const initial=(ply=0,point:Point|undefined=undefined):State=>({ply,point:point?.id??null,phase:point?.answers.length?"question":"replay",outcome:"",message:"",answerMove:null,tries:0});
const apply=(fen:string,uci:string)=>{const chess=new Chess(fen);const move=chess.move({from:uci.slice(0,2),to:uci.slice(2,4),...(uci.length===5?{promotion:uci.slice(4)}:{})});if(!move)throw new Error("Choose a legal move.");return {fen:chess.fen(),san:move.san};};

export class GameReplayService {
  constructor(private readonly db:SqliteDatabase,private readonly openings:OpeningGameService,
    private readonly openingReviews:OpeningReviewService,private readonly tolerance=40) {}

  private game(gameId:string) {
    const profile=activeProfileId(this.db);
    const game=this.db.prepare("SELECT profile_id,player_color,initial_fen FROM games WHERE id=? AND profile_id=?").get(gameId,profile) as {profile_id:string;player_color:Color;initial_fen:string}|undefined;
    if(!game)throw new Error("Game not found.");return game;
  }
  private revision(gameId:string) {
    const run=this.db.prepare("SELECT id FROM analysis_runs WHERE game_id=? AND status='completed' ORDER BY completed_at DESC,rowid DESC LIMIT 1").pluck().get(gameId) as string|undefined;
    const opening=this.db.prepare("SELECT revision FROM opening_match_revision WHERE id=1").pluck().get();
    return {run,revision:JSON.stringify([run??null,opening,this.tolerance,"review-v5-tactical-value"])};
  }
  private saved(gameId:string):Saved|undefined {
    const game=this.game(gameId);
    return this.db.prepare(`SELECT replay.snapshot_id,replay.version,replay.state_json,snapshot.content_json,snapshot.source_revision,snapshot.created_at
      FROM game_review_replays replay JOIN game_review_snapshots snapshot ON snapshot.id=replay.snapshot_id
      WHERE replay.game_id=? AND replay.profile_id=?`).get(gameId,game.profile_id) as Saved|undefined;
  }
  // The library needs only the checklist. Avoid constructing teaching lines,
  // tactical explanations and alternative answers just to count decisions.
  private buildSnapshot(gameId:string,checklist?:string[]) {
    const game=this.game(gameId),source=this.revision(gameId);
    const rows=this.db.prepare(`SELECT m.id,m.ply,m.move_number AS moveNumber,m.mover_color AS moverColor,m.uci,m.san,
      before.fen AS fenBefore,after.fen AS fenAfter,m.from_position_id AS positionId
      FROM moves m JOIN positions before ON before.id=m.from_position_id JOIN positions after ON after.id=m.to_position_id
      WHERE m.game_id=? ORDER BY m.ply`).all(gameId) as Array<GameReplayMove&{id:string;positionId:string}>;
    const points:Point[]=[];
    const opening=this.openings.matchGame(gameId,game.profile_id),departure=opening?.departure;
    if(opening&&departure&&["player_deviation","opponent_deviation","repertoire_ended"].includes(opening.status)) {
      const move=rows.find(move=>move.ply===departure.ply);
      if(move) {
        const answers=opening.status==="player_deviation"?this.openingAnswers(opening.repertoire.id,departure.fenBefore,game.profile_id):[];
        const kind=opening.status==="player_deviation"?"opening":opening.status==="opponent_deviation"?"opponent":"gap";
        points.push({id:`opening:${move.id}`,ply:move.ply-1,kind,label:kind==="opening"?"Repertoire difference":kind==="opponent"?"Opponent left your line":"Preparation ended",
          question:kind==="opening"?"Recall one of your saved repertoire responses.":kind==="opponent"?"Your opponent left the prepared line. There is no taught move to recall here.":"Your saved preparation ends here. This is a content gap, not a chess mistake.",
          answers,...(kind==="opening"?{answerNotes:this.openingNotes(opening.repertoire.id,departure.fenBefore,answers,game.profile_id)}:{}),explanation:kind==="opening"?this.openingExplanation(opening):"Use the position and opening principles. No answer has been invented for this gap.",
          sourceMoveId:move.id,repertoireId:opening.repertoire.id,
          positionId:this.db.prepare("SELECT id FROM opening_positions WHERE position_key=?").pluck().get(openingPositionKey(departure.fenBefore)) as string|undefined,
          canSchedule:answers.length>0});
      }
    }
    // A game may transpose back into preparation after its first departure.
    // Keep later learner departures at known positions as separate decisions.
    if(opening)for(const move of rows) {
      if(move.moverColor!==game.player_color||points.some(point=>point.id===`opening:${move.id}`))continue;
      const answers=this.openingAnswers(opening.repertoire.id,move.fenBefore,game.profile_id);
      if(!answers.length||answers.some(answer=>answer.uci===move.uci))continue;
      const positionId=this.db.prepare("SELECT id FROM opening_positions WHERE position_key=?").pluck().get(openingPositionKey(move.fenBefore)) as string;
      const annotation=this.db.prepare(`SELECT a.summary FROM opening_moves m JOIN opening_move_annotations a ON a.move_id=m.id
        WHERE m.repertoire_id=? AND m.from_position_id=? AND m.move_uci=?`).pluck().get(opening.repertoire.id,positionId,answers[0]!.uci) as string|undefined;
      points.push({id:`opening:${move.id}`,ply:move.ply-1,kind:"opening",label:"Repertoire difference",
        question:"Recall one of your saved repertoire responses.",answers,answerNotes:this.openingNotes(opening.repertoire.id,move.fenBefore,answers,game.profile_id),
        explanation:`A repertoire difference is not automatically a chess mistake. ${annotation??"These are your saved responses at this position."}`,
        sourceMoveId:move.id,repertoireId:opening.repertoire.id,positionId,canSchedule:true});
    }
    if(checklist)for(const point of points)checklist.push(point.id);
    if(source.run) {
      const mistakes=this.db.prepare(`SELECT m.id,ma.classification,ma.comparison_loss,ma.meaningful FROM moves m JOIN move_assessments ma ON ma.move_id=m.id
        WHERE m.game_id=? AND ma.run_id=? AND (ma.meaningful=1 OR ma.classification='inaccuracy' OR ma.eval_before_mate_white * CASE WHEN m.mover_color='white' THEN 1 ELSE -1 END>0) AND m.mover_color=? ORDER BY m.ply`).all(gameId,source.run,game.player_color) as Array<{id:string;classification:string;comparison_loss:number;meaningful:number}>;
      for(const mistake of mistakes) {
        const move=rows.find(move=>move.id===mistake.id);if(!move)continue;
        const definite=mistake.meaningful||mistake.classification==='inaccuracy';
        if(checklist&&definite){
          checklist.push('engine:'+move.id);
          continue;
        }
        const lines=this.db.prepare(`SELECT el.move_uci AS uci,el.move_san AS san,el.centipawns_white AS cp,el.mate_in_white AS mate,el.pv_uci_json AS pv
          FROM position_analyses pa JOIN engine_lines el ON el.position_analysis_id=pa.id
          WHERE pa.run_id=? AND pa.position_id=? ORDER BY el.rank`).all(source.run,move.positionId) as Array<Answer&{cp:number|null;mate:number|null;pv:string}>;
        const legal=lines.filter(line=>{try {apply(move.fenBefore,line.uci);return line.cp!==null||line.mate!==null;}catch{return false;}});
        const utility=(line:typeof lines[number])=>(line.cp??((line.mate??0)>0?100_000-Math.min(100,line.mate!)*100:-100_000+Math.min(100,Math.abs(line.mate!))*100))*(game.player_color==="white"?1:-1);
        const best=Math.max(...legal.map(utility));
        const leading=legal.find(line=>utility(line)===best);
        if(checklist){
          // A mate-only checkpoint is excluded when the played move also solves it.
          if(leading?.mate && leading.mate*(game.player_color==='white'?1:-1)>0 &&
             leading.uci!==move.uci && !new Chess(move.fenAfter).isCheckmate() &&
             verifiedMatingAnswers(move.fenBefore,legal.filter(line=>line.uci===move.uci),game.player_color)[move.uci]===undefined){
            checklist.push('engine:'+move.id);
          }
          continue;
        }
        let answers=legal.filter(line=>leading&&best-utility(line)<=this.tolerance&&worthwhileTacticalLine(
          {centipawnsWhite:leading.cp,mateInWhite:leading.mate},{centipawnsWhite:line.cp,mateInWhite:line.mate},game.player_color,
        )).map(({uci,san})=>({uci,san}));
        const teachingLines:GameReviewTeachingLine[]=[];
        if(leading)teachingLines.push(this.teachingLine(move.fenBefore,leading.pv,leading.uci,betterContinuationLabel));
        const reply=this.db.prepare(`SELECT el.move_uci AS uci,el.pv_uci_json AS pv,el.mate_in_white AS mate FROM position_analyses pa
          JOIN engine_lines el ON el.position_analysis_id=pa.id JOIN moves m ON m.to_position_id=pa.position_id
          WHERE m.id=? AND pa.run_id=? AND el.rank=1`).get(move.id,source.run) as {uci:string;pv:string;mate:number|null}|undefined;
        if(reply){let pv:string[]=[];try{pv=JSON.parse(reply.pv);}catch{};
          teachingLines.push(this.teachingLine(move.fenBefore,JSON.stringify([move.uci,...(Array.isArray(pv)&&pv[0]===reply.uci?pv:[reply.uci])]),move.uci,opponentContinuationLabel));}
        const evidence=tacticalEvidence(move.fenBefore,move.fenAfter,move.uci,game.player_color,leading,reply,Boolean(mistake.meaningful));
        const matingAnswers=evidence.mateIn!==undefined?verifiedMatingAnswers(move.fenBefore,legal,game.player_color):undefined;
        // An alternative winning mate is not a missed opportunity when the game
        // move also delivers (or proves) the same short mating task.
        if(!mistake.meaningful&&mistake.classification!=='inaccuracy'&&(matingAnswers?.[move.uci]!==undefined||new Chess(move.fenAfter).isCheckmate()))continue;
        if(matingAnswers&&Object.keys(matingAnswers).length){
          evidence.mateIn=Math.min(...Object.values(matingAnswers));evidence.practiceEligible=true;evidence.categories.push('mates');evidence.pattern='missed mate';
          answers=legal.filter(line=>matingAnswers[line.uci]!==undefined).map(({uci,san})=>({uci,san}));
        }
        if(!mistake.meaningful&&mistake.classification!=='inaccuracy'&&evidence.mateIn===undefined)continue;
        const tactical=this.db.prepare(`SELECT bci.explanation FROM training_items ti JOIN blunder_check_items bci ON bci.item_id=ti.id
          WHERE ti.source_move_id=? AND ti.active=1`).pluck().get(move.id) as string|undefined;
        points.push({id:`engine:${move.id}`,ply:move.ply-1,kind:"engine",label:!mistake.meaningful&&evidence.mateIn!==undefined?"Missed mating opportunity":`Analysed ${mistake.classification}`,
          ...evidence,...(matingAnswers?{matingAnswers}:{}),
          question:evidence.categories.includes("mates")?"Find the first move of a forced mate. You can study the continuation after answering.":answers.length?"Find an improvement for your side before seeing the stored analysis.":"This move was flagged by analysis, but a legal answer is not available yet.",
          answers,teachingLines,prioritySeverity:mistake.meaningful?(mistake.classification==='blunder'?3:2):evidence.mateIn!==undefined?2:1,priorityLoss:mistake.comparison_loss,explanation:(tactical?`${conciseExplanation(tactical)} `:"")+`The stored engine analysis flagged ${move.san} as ${mistake.classification}. Answers shown are legal stored candidates within ${(this.tolerance/100).toFixed(2)} pawns of the best stored evaluation for your side when measured in pawns. Mate outcomes are compared separately. Unlisted moves have not been graded.`,
          sourceMoveId:move.id,canSchedule:(Boolean(mistake.meaningful)||evidence.mateIn!==undefined)&&answers.length>0});
      }
    }
    points.sort((a,b)=>a.ply-b.ply||(a.kind==="opening"?-1:b.kind==="opening"?1:a.id.localeCompare(b.id)));
    const enginePoints=points.filter(point=>point.kind==='engine'&&point.answers.length&&point.practiceEligible!==false);
    const recent=new Map<string,{ply:number;group:string}>(),groups=new Map<string,string>();
    for(const point of enginePoints){
      const root=point.teachingLines?.[0]?.steps[0]?.uci??point.id,previous=recent.get(root);
      const group=previous&&point.ply-previous.ply<=2?previous.group:point.id;
      groups.set(point.id,group);recent.set(root,{ply:point.ply,group});
    }
    const picked=new Set<string>();let keyCount=0;
    for(const point of [...enginePoints].sort((a,b)=>(b.prioritySeverity??0)-(a.prioritySeverity??0)||(b.priorityLoss??0)-(a.priorityLoss??0)||a.ply-b.ply)){
      const group=groups.get(point.id)!;if(picked.has(group)||keyCount>=3)continue;
      picked.add(group);point.keyDecision=true;keyCount++;
    }
    for(const point of points.filter(point=>point.kind==='opening'&&point.answers.length)){
      if(keyCount>=3)break;point.keyDecision=true;keyCount++;
    }
    const content:Snapshot={playerColor:game.player_color,initialFen:game.initial_fen,moves:rows.map(({id:_,positionId:__,...move})=>move),points,analysisPending:!source.run,evidenceVersion:1};
    return {game,source,content};
  }
  private makeSnapshot(gameId:string) {
    const {game,source,content}=this.buildSnapshot(gameId);
    const snapshot=id(),created=now(),state=initial(0,content.points.find(point=>point.ply===0));
    this.db.prepare("INSERT INTO game_review_snapshots(id,game_id,profile_id,source_revision,content_json,created_at) VALUES(?,?,?,?,?,?)").run(snapshot,gameId,game.profile_id,source.revision,JSON.stringify(content),created);
    this.db.prepare(`INSERT INTO game_review_replays(game_id,profile_id,snapshot_id,state_json,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(game_id) DO UPDATE SET snapshot_id=excluded.snapshot_id,state_json=excluded.state_json,version=game_review_replays.version+1,updated_at=excluded.updated_at`).run(gameId,game.profile_id,snapshot,JSON.stringify(state),created);
    if(source.run){
      const pending=this.db.prepare(`SELECT c.attempt_id FROM training_game_review_context c
        JOIN training_attempts ta ON ta.id=c.attempt_id JOIN training_items ti ON ti.id=ta.item_id
        WHERE c.snapshot_id IS NULL AND c.analysis_run_id=? AND ti.game_id=? AND ti.profile_id=? AND ta.answered_at IS NOT NULL`)
        .all(source.run,gameId,game.profile_id) as Array<{attempt_id:string}>;
      for(const attempt of pending)this.recordTrainingReview(attempt.attempt_id);
    }
  }
  /** Today feedback reviews the source decision; it never earns local recall credit. */
  recordTrainingReview(attemptId:string):void {
    const attempt=completedTrainingReview(this.db,attemptId);
    if(!attempt||attempt.profile_id!==activeProfileId(this.db))return;
    let snapshotId=attempt.snapshot_id;
    if(!snapshotId){
      const saved=this.saved(attempt.game_id);
      if(!saved){this.get(attempt.game_id);return;}
      if(JSON.parse(saved.source_revision)[0]!==attempt.analysis_run_id)return;
      snapshotId=saved.snapshot_id;
    }
    const snapshot=this.db.prepare('SELECT content_json,source_revision FROM game_review_snapshots WHERE id=? AND game_id=? AND profile_id=?')
      .get(snapshotId,attempt.game_id,attempt.profile_id) as {content_json:string;source_revision:string}|undefined;
    if(!snapshot||JSON.parse(snapshot.source_revision)[0]!==attempt.analysis_run_id)return;
    const pointId=`engine:${attempt.source_move_id}`;
    if(!(JSON.parse(snapshot.content_json) as Snapshot).points.some(point=>point.id===pointId))return;
    const inserted=this.db.prepare(`INSERT OR IGNORE INTO game_review_local_attempts(id,snapshot_id,checkpoint_id,move_uci,result,created_at)
      VALUES(?,?,?,NULL,'trained_reviewed',?)`).run(`training:${attempt.id}`,snapshotId,pointId,attempt.answered_at);
    this.db.prepare('UPDATE training_game_review_context SET snapshot_id=? WHERE attempt_id=?').run(snapshotId,attempt.id);
    if(inserted.changes)this.db.prepare('UPDATE game_review_replays SET version=version+1,updated_at=? WHERE snapshot_id=?').run(now(),snapshotId);
  }
  private teachingLine(fen:string,pvJson:string,root:string,label:string):GameReviewTeachingLine {
    let pv:unknown;try{pv=JSON.parse(pvJson);}catch{pv=[];}
    const moves=Array.isArray(pv)&&pv[0]===root?pv:[root],steps:GameReviewTeachingLine['steps']=[];
    for(const uci of moves.slice(0,8)){
      if(typeof uci!=='string'||!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci))break;
      try{const result=apply(fen,uci);fen=result.fen;steps.push({fen,uci,san:result.san});}catch{break;}
    }
    return {label,steps};
  }
  private practicePoint(point:Point|undefined,state:State):Point|undefined {
    if(!point?.matingAnswers||!state.practice)return point;
    return {...point,answers:point.answers.filter(answer=>point.matingAnswers![answer.uci]!<=(state.practice?.maxMateIn??2))};
  }
  private openingAnswers(repertoireId:string,fen:string,profile:string):Answer[] {
    return this.db.prepare(`SELECT DISTINCT m.move_uci AS uci,m.move_san AS san FROM opening_moves m
      JOIN opening_positions p ON p.id=m.from_position_id
      LEFT JOIN opening_repertoire_preferences rp ON rp.repertoire_id=m.repertoire_id AND rp.profile_id=?
      WHERE m.repertoire_id=? AND p.position_key=? AND m.role='learner' AND m.active=1 AND rp.archived_at IS NULL
        AND EXISTS(SELECT 1 FROM opening_line_moves lm JOIN opening_lines l ON l.id=lm.line_id AND l.active=1
          JOIN opening_chapters c ON c.id=l.chapter_id AND c.active=1
          LEFT JOIN opening_line_preferences lp ON lp.line_id=l.id AND lp.profile_id=?
          WHERE lm.move_id=m.id AND lp.archived_at IS NULL) ORDER BY m.sort_order,m.move_san`)
      .all(profile,repertoireId,openingPositionKey(fen),profile) as Answer[];
  }
  private openingNotes(repertoireId:string,fen:string,answers:Answer[],profile:string):Record<string,string> {
    return Object.fromEntries(answers.map(answer=>{
      const note=this.db.prepare(`SELECT a.summary,a.changes_json,a.resulting_plan,a.tactical_warning,lc.comment
        FROM opening_moves m JOIN opening_positions p ON p.id=m.from_position_id
        JOIN opening_move_annotations a ON a.move_id=m.id
        LEFT JOIN opening_learning_comments lc ON lc.move_id=m.id AND lc.profile_id=?
        WHERE m.repertoire_id=? AND p.position_key=? AND m.move_uci=?`).get(profile,repertoireId,openingPositionKey(fen),answer.uci) as
        {summary:string;changes_json:string;resulting_plan:string|null;tactical_warning:string|null;comment:string|null}|undefined;
      return [answer.uci,["A repertoire difference is not automatically a chess mistake.",`Saved notes for ${answer.san}:`,
        note?.summary,...(note?JSON.parse(note.changes_json) as string[]:[]),note?.resulting_plan,note?.tactical_warning,note?.comment].filter(Boolean).join(" ")];
    }));
  }
  private openingExplanation(opening:GameOpeningConnection) {
    const note=opening.expectedMove?.explanation;
    return ["A repertoire difference is not automatically a chess mistake.",note?.summary,...(note?.changes??[]),note?.resultingPlan,note?.tacticalWarning,note?.personalComment].filter(Boolean).join(" ");
  }
  get(gameId:string):GameReplayResponse {
    const saved=this.saved(gameId);
    const unusedBeforeAnalysis=saved&&saved.version===0&&(JSON.parse(saved.content_json) as Snapshot).analysisPending
      &&Boolean(this.revision(gameId).run)&&!(this.db.prepare("SELECT 1 FROM game_review_local_attempts WHERE snapshot_id=? LIMIT 1").get(saved.snapshot_id));
    if(!saved||unusedBeforeAnalysis)this.db.transaction(()=>this.makeSnapshot(gameId))();
    return this.response(gameId,this.saved(gameId)!);
  }
  summaries() {
    const profile=activeProfileId(this.db);
    const events=this.db.prepare(`SELECT a.snapshot_id,a.checkpoint_id,a.result FROM game_review_local_attempts a
      JOIN game_review_replays r ON r.snapshot_id=a.snapshot_id WHERE r.profile_id=? ORDER BY a.rowid`).all(profile) as Array<ReviewEvent&{snapshot_id:string}>;
    const grouped=new Map<string,ReviewEvent[]>();
    for(const event of events){const list=grouped.get(event.snapshot_id)??[];list.push(event);grouped.set(event.snapshot_id,list);}
    const rows=this.db.prepare(`SELECT r.game_id,r.snapshot_id,
      (SELECT json_group_array(json_extract(value,'$.id')) FROM json_each(s.content_json,'$.points')) AS points
      FROM game_review_replays r JOIN game_review_snapshots s ON s.id=r.snapshot_id WHERE r.profile_id=?`).all(profile) as Array<{game_id:string;snapshot_id:string;points:string}>;
    return new Map(rows.map(row=>{const {reviewedIds:_,...progress}=gameReviewProgress(JSON.parse(row.points),grouped.get(row.snapshot_id)??[]);return [row.game_id,progress];}));
  }
  // An older saved replay may deliberately remain open. Preview only verified
  // attempts for the newest run without replacing the learner's saved board.
  private readonly checklists=new Map<string,string[]>();
  pendingReviews(){
    const profile=activeProfileId(this.db);
    const rows=this.db.prepare(`SELECT ti.game_id,c.attempt_id FROM training_game_review_context c
      JOIN training_attempts a ON a.id=c.attempt_id JOIN training_items ti ON ti.id=a.item_id
      JOIN game_review_replays r ON r.game_id=ti.game_id AND r.profile_id=ti.profile_id
      JOIN game_review_snapshots s ON s.id=r.snapshot_id
      WHERE ti.profile_id=? AND c.snapshot_id IS NULL AND a.answered_at IS NOT NULL
      AND json_extract(s.source_revision,'$[0]') IS NOT c.analysis_run_id
      AND c.analysis_run_id=(SELECT id FROM analysis_runs WHERE game_id=ti.game_id AND status='completed'
        ORDER BY completed_at DESC,rowid DESC LIMIT 1)`).all(profile) as {game_id:string;attempt_id:string}[];
    const grouped=new Map<string,ReviewEvent[]>();
    for(const row of rows){
      const attempt=completedTrainingReview(this.db,row.attempt_id);
      if(!attempt)continue;
      const events=grouped.get(row.game_id)??[];
      events.push({checkpoint_id:'engine:'+attempt.source_move_id,result:'trained_reviewed'});
      grouped.set(row.game_id,events);
    }
    const pending=new Map<string,NonNullable<GameReplayResponse['reviewProgress']>>();
    for(const [gameId,events] of grouped){
      const key=JSON.stringify([profile,gameId,this.revision(gameId).revision]);
      let ids=this.checklists.get(key);
      if(!ids){
        ids=[];
        this.buildSnapshot(gameId,ids);
        if(this.checklists.size>=512)this.checklists.delete(this.checklists.keys().next().value!);
        this.checklists.set(key,ids);
      }
      const {reviewedIds:_,...summary}=gameReviewProgress(ids,events);
      if(summary.reviewedCount)pending.set(gameId,summary);
    }
    return pending;
  }
  /** Read current analysis without creating or replacing the learner's saved feedback. */
  libraryAnalysis():Map<string,GameLibraryAnalysis> {
    const rows=this.db.prepare(`SELECT ar.game_id,ar.started_at,ar.completed_at,COUNT(m.id) AS total,COUNT(ma.move_id) AS assessed,
      SUM(CASE WHEN ma.classification='inaccuracy' THEN 1 ELSE 0 END) AS inaccuracies,
      SUM(CASE WHEN ma.classification='mistake' THEN 1 ELSE 0 END) AS mistakes,
      SUM(CASE WHEN ma.classification='blunder' THEN 1 ELSE 0 END) AS blunders,
      CASE WHEN s.id IS NOT NULL AND json_extract(s.source_revision,'$[0]') IS NOT ar.id THEN 1 ELSE 0 END AS pending
      FROM games g JOIN analysis_runs ar ON ar.game_id=g.id
      LEFT JOIN moves m ON m.game_id=g.id AND m.mover_color=g.player_color
      LEFT JOIN move_assessments ma ON ma.move_id=m.id AND ma.run_id=ar.id
      LEFT JOIN game_review_replays r ON r.game_id=g.id AND r.profile_id=g.profile_id
      LEFT JOIN game_review_snapshots s ON s.id=r.snapshot_id
      WHERE g.profile_id=? AND ar.id=(SELECT latest.id FROM analysis_runs latest WHERE latest.game_id=g.id AND latest.status='completed'
        ORDER BY latest.completed_at DESC,latest.rowid DESC LIMIT 1)
      GROUP BY ar.id`).all(activeProfileId(this.db)) as Array<{game_id:string;started_at:string;completed_at:string;total:number;assessed:number;inaccuracies:number;mistakes:number;blunders:number;pending:number}>;
    return new Map(rows.map(row=>[row.game_id,{completedAt:row.completed_at,
      durationMs:Math.max(0,Date.parse(row.completed_at)-Date.parse(row.started_at))||null,complete:row.total>0&&row.assessed===row.total,
      assessedMoves:row.assessed,totalMoves:row.total,counts:{inaccuracy:row.inaccuracies,mistake:row.mistakes,blunder:row.blunders},reviewUpdatesAvailable:Boolean(row.pending)}]));
  }
  private markMateDefences(content:Snapshot,revision:string):Snapshot {
    // Derive from the saved run without replacing the learner's replay.
    const run=JSON.parse(revision)[0];
    if(!run||content.evidenceVersion!==1)return content;
    for(const point of content.points){
      if(!point.categories?.includes('defending')||point.mateIn!==undefined||!point.answers.length)continue;
      const move=content.moves[point.ply];
      if(!move||point.answers.some(answer=>answer.uci===move.uci))continue;
      const line=this.db.prepare(`SELECT reply.move_uci AS uci,reply.mate_in_white AS mate
        FROM moves m JOIN position_analyses a ON a.position_id=m.to_position_id AND a.run_id=?
        JOIN engine_lines reply ON reply.position_analysis_id=a.id AND reply.rank=1
        JOIN position_analyses b ON b.position_id=m.from_position_id AND b.run_id=a.run_id
        JOIN engine_lines best ON best.position_analysis_id=b.id AND best.rank=1
        WHERE m.id=? AND reply.mate_in_white IS NOT NULL AND best.mate_in_white IS NULL
        AND best.centipawns_white IS NOT NULL`).get(run,point.sourceMoveId) as {uci:string;mate:number}|undefined;
      if(!line)continue;
      const distance=line.mate*(content.playerColor==='white'?-1:1);
      if(distance<1||distance>4)continue;
      for(let n=1;n<=distance;n++){
        const proven=forcedMate(move.fenAfter,line.uci,n,1500);
        if(proven===null)break;
        if(proven){point.preventMateIn=n;break;}
      }
    }
    return content;
  }
  // A preview contains only selection metadata. Never cache an answer or review state.
  private readonly previews=new Map<string,Array<Pick<Point,"id"|"kind"|"ply"|"label"|"mateIn"|"preventMateIn"|"categories"|"pattern">>>();
  private preview(gameId:string,profile:string,checkDefences:boolean) {
    const source=this.revision(gameId);
    const key=JSON.stringify([profile,gameId,source.revision,checkDefences]);
    const saved=this.saved(gameId);
    const current=saved?.source_revision===source.revision?saved:null;
    let points=this.previews.get(key);
    if(!points){
      const content:Snapshot=current?JSON.parse(current.content_json):this.buildSnapshot(gameId).content;
      if(checkDefences)this.markMateDefences(content,source.revision);
      points=content.points.filter(point=>point.answers.length&&point.practiceEligible!==false).map(point=>({
        id:point.id,kind:point.kind,ply:point.ply,label:point.label,
        ...(point.preventMateIn?{preventMateIn:point.preventMateIn}:{}),
        ...(point.mateIn!==undefined?{mateIn:point.mateIn}:{}),
        ...(point.categories?{categories:point.categories}:{}),
        ...(point.pattern?{pattern:point.pattern}:{})
      }));
      if(this.previews.size>=2048)this.previews.delete(this.previews.keys().next().value!);
      this.previews.set(key,points);
    }
    const reviewed=new Set<string>();
    if(current){
      const attempts=this.db.prepare("SELECT checkpoint_id,result FROM game_review_local_attempts WHERE snapshot_id=? ORDER BY rowid")
        .all(current.snapshot_id) as Array<{checkpoint_id:string;result:string}>;
      for(const id of gameReviewProgress(points.map(point=>point.id),attempts).reviewedIds)reviewed.add(id);
    }else if(source.run){
      // A Today attempt can await attachment while an older replay is still open.
      const pending=this.db.prepare(`SELECT c.attempt_id FROM training_game_review_context c
        JOIN training_attempts ta ON ta.id=c.attempt_id JOIN training_items ti ON ti.id=ta.item_id
        WHERE c.snapshot_id IS NULL AND c.analysis_run_id=? AND ti.game_id=? AND ti.profile_id=? AND ta.answered_at IS NOT NULL`)
        .all(source.run,gameId,profile) as Array<{attempt_id:string}>;
      for(const row of pending){
        const attempt=completedTrainingReview(this.db,row.attempt_id);
        if(attempt)reviewed.add(`engine:${attempt.source_move_id}`);
      }
    }
    return {points,reviewed,snapshotId:current?.snapshot_id??null};
  }
  /** Only opening a decision commits new replay feedback. */
  selectAcrossGames(type:GameErrorType,source:GameSource|'all'='all',includeReviewed=false,maxMateIn=mateLimit(this.db,activeProfileId(this.db)??''),exclude:string[]=[]):CrossGameSelection {
    const seen=new Set(exclude);
    if(!['all','blunder','mistake','inaccuracy','attacking','defending','fork','capture','mates','prevent_mate','opening'].includes(type))throw new Error('Choose a practice type.');
    if(!['all','lichess','chesscom','pgn'].includes(source))throw new Error('Choose a game source.');
    if(!Number.isInteger(maxMateIn)||maxMateIn<1||maxMateIn>4)throw new Error('Choose a mate limit from 1 to 4 moves.');
    const profileId=activeProfileId(this.db);if(!profileId)throw new Error('Choose a player first.');
    return this.db.transaction(()=>{
      const games=this.db.prepare(`SELECT id,white_name,black_name,player_color,played_at,identity_key,headers_json,
        EXISTS(SELECT 1 FROM analysis_runs ar WHERE ar.game_id=games.id AND ar.status='completed') AS analysed
        FROM games WHERE profile_id=? ORDER BY played_at DESC,created_at DESC,id`).all(profileId) as Array<{
        id:string;white_name:string;black_name:string;player_color:Color;played_at:string|null;identity_key:string|null;headers_json:string;analysed:number}>;
      const positions:CrossGameSelection['positions']=[];let unanalysedGames=0,totalMatches=0;
      for(const game of games){
        const origin=gameSource(game.identity_key,game.headers_json);if(source!=='all'&&origin!==source)continue;
        if(!game.analysed){unanalysedGames++;if(type!=='opening')continue;}
        const preview=this.preview(game.id,profileId,type==='prevent_mate');
        for(const point of preview.points){
          if(point.mateIn!==undefined&&point.mateIn>maxMateIn||!includeReviewed&&preview.reviewed.has(point.id))continue;
          const matches=type==='all'?point.kind==='engine':type==='opening'?point.kind==='opening':
            ['blunder','mistake','inaccuracy'].includes(type)?point.label===`Analysed ${type}`:
            type==='prevent_mate'?!!point.preventMateIn&&point.preventMateIn<=maxMateIn:
            type==='fork'?point.pattern==='fork'&&point.categories?.includes('attacking'):type==='capture'?point.pattern==='material capture'&&point.categories?.includes('attacking'):point.categories?.includes(type as 'attacking'|'defending'|'mates');
          if(!matches||seen.has(game.id+"/"+point.id))continue;totalMatches++;
          if(positions.length<10)positions.push({gameId:game.id,snapshotId:preview.snapshotId,checkpointId:point.id,ply:point.ply,
            opponent:game.player_color==='white'?game.black_name:game.white_name,playerColor:game.player_color,source:origin,playedAt:game.played_at,label:point.label});
        }
      }
      return {profileId,positions,totalMatches,unanalysedGames};
    })();
  }
  private analysisSummary(gameId:string) {
    const run=this.revision(gameId).run;if(!run)return null;
    const color=this.game(gameId).player_color;
    const totalMoves=Number(this.db.prepare('SELECT COUNT(*) FROM moves WHERE game_id=? AND mover_color=?').pluck().get(gameId,color));
    const rows=this.db.prepare(`SELECT m.ply,ma.classification FROM moves m JOIN move_assessments ma ON ma.move_id=m.id
      WHERE m.game_id=? AND m.mover_color=? AND ma.run_id=? ORDER BY m.ply`).all(gameId,color,run) as Array<{ply:number;classification:string}>;
    const counts={inaccuracy:0,mistake:0,blunder:0};
    for(const row of rows)if(row.classification in counts)counts[row.classification as keyof typeof counts]++;
    const first=rows.find(row=>row.classification==='blunder')??rows.find(row=>row.classification==='mistake')??rows.find(row=>row.classification==='inaccuracy');
    return {analysedMoves:rows.length,totalMoves,complete:rows.length===totalMoves&&totalMoves>0,counts,firstReviewPly:first?first.ply-1:null};
  }
  // A PGN annotation is display-only. Never add it to answers or to a saved grade.
  private annotations:{gameId:string;scores:Map<string,string>}|undefined;
  private annotation(gameId:string,fen:string){
    if(this.annotations?.gameId!==gameId){
      const scores=new Map<string,string>();
      const pgn=this.db.prepare("SELECT original_pgn FROM games WHERE id=?").pluck().get(gameId) as string;
      if(pgn?.includes('[%eval'))try{
        const board=new Chess();
        board.loadPgn(pgn);
        for(const entry of board.getComments()){
          const value=entry.comment.match(/\[%eval\s+(#[-+]?\d{1,3}|[-+]?\d{1,3}(?:\.\d{1,3})?)(?:,\d+)?\]/)?.[1];
          if(value)scores.set(entry.fen,value.startsWith('#')?value:(Number(value)>0?'+':'')+Number(value).toFixed(2));
        }
      }catch{scores.clear();}
      this.annotations={gameId,scores};
    }
    return this.annotations.scores.get(fen);
  }

  private response(gameId:string,saved:Saved):GameReplayResponse {
    const content=this.markMateDefences(JSON.parse(saved.content_json),saved.source_revision),state=JSON.parse(saved.state_json) as State;
    const point=this.practicePoint(content.points.find(point=>point.id===state.point),state);
    const fen=state.ply===0?content.initialFen:content.moves[state.ply-1]!.fenAfter;
    const onBoard=state.phase==="feedback"&&state.answerMove?apply(fen,state.answerMove):null;
    const attempts=this.db.prepare("SELECT checkpoint_id,result FROM game_review_local_attempts WHERE snapshot_id=? ORDER BY rowid").all(saved.snapshot_id) as Array<{checkpoint_id:string;result:string}>;
    const {reviewedIds,...reviewProgress}=gameReviewProgress(content.points.map(point=>point.id),attempts);
    const summary=this.analysisSummary(gameId);
    const imported=content.analysisPending&&!summary&&state.phase==='replay'&&!state.practice?this.annotation(gameId,fen):undefined;
    return {...(imported?{importedEvaluation:imported}:{}),analysisSummary:summary,reviewProgress,gameId,snapshotId:saved.snapshot_id,savedAt:saved.created_at,version:saved.version,playerColor:content.playerColor,initialFen:content.initialFen,moves:content.moves,
      checkpoints:content.points.map(({matingAnswers:________,answers,answerNotes:_____,teachingLines:______,priorityLoss:_______,prioritySeverity:_________,explanation:_,sourceMoveId:__,repertoireId:___,positionId:____,...point})=>({...point,canRecall:answers.length>0,reviewed:reviewedIds.includes(point.id),
        reviewedInTraining:reviewedIds.includes(point.id)&&attempts.some(event=>event.checkpoint_id===point.id&&event.result==="trained_reviewed"),
        attempts:attempts.filter(attempt=>attempt.checkpoint_id===point.id&&["recalled","after_retry","unverified"].includes(attempt.result)).length,
        recalled:attempts.some(attempt=>attempt.checkpoint_id===point.id&&attempt.result==="recalled")})),
      keyStudyComplete:state.keyStudyComplete??false,...(state.practice?{practice:state.practice}:{}),currentPly:state.ply,activeCheckpointId:state.point,phase:state.phase,displayFen:onBoard?.fen??fen,
      displayMove:onBoard?state.answerMove:state.ply?content.moves[state.ply-1]!.uci:null,
      tacticalEvidenceAvailable:content.evidenceVersion===1,maxMateIn:mateLimit(this.db,this.game(gameId).profile_id),
      analysisPending:content.analysisPending,updatesAvailable:this.revision(gameId).revision!==saved.source_revision,
      feedback:state.message||state.phase==="feedback"?{message:state.message,outcome:state.outcome,answers:state.phase==="feedback"?point?.answers??[]:[],explanation:state.phase==="feedback"?(point?.answerNotes?.[state.answerMove??""]??point?.explanation??""):"",...(state.phase==="feedback"&&point?.teachingLines?{teachingLines:decisionLines(this.db,JSON.parse(saved.source_revision)[0],point.sourceMoveId,content.moves.slice(point.ply,point.ply+24),point.teachingLines)}:{})}:null};
  }
  act(gameId:string,input:GameReplayAction):GameReplayResponse {
    return this.db.transaction(()=>{
      const saved=this.saved(gameId);if(!saved||saved.snapshot_id!==input.snapshotId||saved.version!==input.version)throw new Error("This game review changed in another tab. Reload the saved review before continuing.");
      const content=JSON.parse(saved.content_json) as Snapshot;let state=JSON.parse(saved.state_json) as State;
      const point=this.practicePoint(content.points.find(point=>point.id===state.point),state);
      const at=(ply:number,pointId?:string,preferEngine=false)=>{
        if(!Number.isSafeInteger(ply)||ply<0||ply>content.moves.length)throw new Error("Choose a position inside this game.");
        const selected=pointId?content.points.find(point=>point.id===pointId&&point.ply===ply):content.points.find(point=>point.ply===ply&&(!preferEngine||point.kind==='engine'));
        if(pointId&&!selected)throw new Error("This decision is not in the saved game review.");return {...initial(ply,selected),keyStudyComplete:state.keyStudyComplete??false,...(state.keyStudySeen?{keyStudySeen:state.keyStudySeen}:{})};
      };
      if(state.practice?.status==='active'&&['next','previous','jump','skip','key_study','next_key'].includes(input.action))
        throw new Error('Finish or exit focused practice before navigating the full game.');
      if(input.action==='review_point'||input.action==='review_status') {
        let result:string,checkpointId:string;
        if(input.action==='review_point'){
          const target=content.points.find(candidate=>candidate.id===input.checkpointId);
          if(!target||typeof input.reviewed!=='boolean')throw new Error('Choose a marked decision and its review status.');
          result=input.reviewed?'marked_reviewed':'marked_unreviewed';checkpointId=target.id;
        }else{
          if(!['not_started','in_progress','complete'].includes(input.reviewStatus??''))throw new Error('Choose a valid review status.');
          result=input.reviewStatus==='complete'?'game_complete':input.reviewStatus==='in_progress'?'game_partial':'game_not_started';checkpointId='review:game';
        }
        this.db.prepare('INSERT INTO game_review_local_attempts(id,snapshot_id,checkpoint_id,move_uci,result,created_at) VALUES(?,?,?,NULL,?,?)')
          .run(id(),saved.snapshot_id,checkpointId,result,now());
      } else if(input.action==='practice_start') {
        const filters=input.filters;
        if(!filters?.length||filters.some(filter=>!GAME_PRACTICE_FILTERS.includes(filter))||new Set(filters).size!==filters.length
          ||(filters.includes('recommended')&&filters.length>1))throw new Error('Choose Recommended or one or more practice categories.');
        const maxMateIn=input.maxMateIn??mateLimit(this.db,this.game(gameId).profile_id);
        if(!Number.isInteger(maxMateIn)||maxMateIn<1||maxMateIn>4)throw new Error('Choose a mate limit from 1 to 4 moves.');
        if(filters.includes('prevent_mate'))this.markMateDefences(content,saved.source_revision);
        if(filters.some(filter=>['attacking','defending','mates','prevent_mate'].includes(filter))&&content.evidenceVersion!==1)throw new Error('Refresh saved feedback to enable verified tactical filters.');
        const selected=selectGamePractice(content.points.map(candidate=>({...candidate,canRecall:candidate.answers.length>0})),filters,maxMateIn)
          .filter(candidate=>!input.checkpointId||candidate.id===input.checkpointId);
        if(!selected.length)throw new Error(content.analysisPending?'No saved answers match. Engine analysis has not been included in this review.':'No saved answers match these practice categories.');
        state={...at(selected[0]!.ply,selected[0]!.id),practice:{filters,maxMateIn,checkpointIds:selected.map(candidate=>candidate.id),reviewedIds:[],skippedIds:[],status:'active'}};
      } else if(input.action==='practice_next'||input.action==='practice_skip') {
        const round=state.practice;
        if(round?.status!=='active'||!point||!round.checkpointIds.includes(point.id))throw new Error('Start focused practice first.');
        if(input.action==='practice_next'&&state.phase!=='feedback')throw new Error('Try the position, show the answer or skip it before continuing.');
        if(input.action==='practice_skip'&&state.phase!=='question')throw new Error('This position already has feedback. Continue to the next position.');
        const reviewedIds=input.action==='practice_next'?[...new Set([...round.reviewedIds,point.id])]:round.reviewedIds;
        const skippedIds=input.action==='practice_skip'?[...new Set([...round.skippedIds,point.id])]:round.skippedIds;
        const nextId=round.checkpointIds.find(checkpoint=>!reviewedIds.includes(checkpoint)&&!skippedIds.includes(checkpoint));
        const next=content.points.find(candidate=>candidate.id===nextId);
        const practice:GamePracticeRound={...round,reviewedIds,skippedIds,status:next?'active':'completed'};
        state=next?{...at(next.ply,next.id),practice}:{...state,practice};
        if(!next&&input.action==='practice_skip')state={...initial(state.ply),practice};
      } else if(input.action==='practice_exit') {
        const {practice:_,...replay}=state;state=replay;
      } else if(input.action==='key_study'){
        const first=content.points.find(point=>point.keyDecision&&point.answers.length);
        if(!first)throw new Error('No key decisions have saved answers in this review. Refresh after analysis.');
        state={...at(first.ply,first.id),keyStudySeen:[],keyStudyComplete:false};
      } else if(input.action==='next_key'){
        if(state.phase!=='feedback')throw new Error('Try the decision or show the answer before moving on.');
        const keys=content.points.filter(point=>point.keyDecision&&point.answers.length);
        const index=keys.findIndex(candidate=>candidate.id===point?.id);
        if(index<0)throw new Error('Choose a recommended key decision first.');
        const seen=[...new Set([...(state.keyStudySeen??[]),point!.id])];
        const next=keys.slice(index+1).find(candidate=>!seen.includes(candidate.id))??keys.find(candidate=>!seen.includes(candidate.id));
        state=next?{...at(next.ply,next.id),keyStudySeen:seen}:{...state,keyStudySeen:seen,keyStudyComplete:true};
      } else if(input.action==="latest") {
        if(this.revision(gameId).revision!==saved.source_revision)this.makeSnapshot(gameId);
        const latest=this.saved(gameId)!;
        return this.act(gameId,{snapshotId:latest.snapshot_id,version:latest.version,action:"jump",ply:input.ply??0,preferEngine:input.preferEngine??false,...(input.checkpointId?{checkpointId:input.checkpointId}:{})});
      }
      else if(input.action==="refresh") {this.makeSnapshot(gameId);return this.get(gameId);}
      else if(input.action==="skip")state=at(Math.min(content.moves.length,state.ply+1));
      else if(input.action==="next") {
        if(state.phase==="question")throw new Error("Try a move or show the answer before continuing.");
        state=at(Math.min(content.moves.length,state.ply+1));
      } else if(input.action==="previous")state=at(Math.max(0,state.ply-1));
      else if(input.action==="jump")state=at(input.ply??-1,input.checkpointId,input.preferEngine);
      else if(input.action==="retry") {if(!point?.answers.length)throw new Error("There is no saved answer at this decision.");state={...initial(point.ply,point),...(state.practice?.status==='active'?{practice:state.practice}:{})};}
      else if(input.action==="answer"||input.action==="reveal") {
        if(!point?.answers.length||state.phase!=="question")throw new Error("Open a recall decision first.");
        const fen=state.ply===0?content.initialFen:content.moves[state.ply-1]!.fenAfter;
        let result="shown",uci:string|null=null;
        if(input.action==="answer") {
          uci=input.moveUci??"";if(!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci))throw new Error("Choose a legal move on the board.");
          const played=apply(fen,uci);state.tries++;
          if(point.answers.some(answer=>answer.uci===uci)) {
            const earlierPractice=state.practice?.status==='active'&&Boolean(this.db.prepare(`SELECT 1 FROM game_review_local_attempts
              WHERE snapshot_id=? AND checkpoint_id=? AND result IN ('shown','recalled','after_retry','unverified','trained_reviewed') AND created_at>=? LIMIT 1`).get(saved.snapshot_id,point.id,now().slice(0,10)));
            result=state.tries===1&&!earlierPractice?"recalled":"after_retry";state.phase="feedback";state.answerMove=uci;
            state.message=`${played.san} is an accepted ${point.kind==="opening"?"repertoire response":"stored engine improvement"}${state.tries>1?" after another try":earlierPractice?" after earlier practice today":""}.`;
          } else {result="unverified";state.message=point.kind==="opening"?`${played.san} is not a saved response in this review. It may still be a good chess move. Try again or show the answer.`:`${played.san} is not among the accepted stored candidates. Other moves have not been graded here. Try again or show the answer.`;}
        } else {state.phase="feedback";state.answerMove=point.answers[0]!.uci;state.message="Answer shown. This was helped practice, not an unassisted recall.";}
        state.outcome=result;
        this.db.prepare("INSERT INTO game_review_local_attempts(id,snapshot_id,checkpoint_id,move_uci,result,created_at) VALUES(?,?,?,?,?,?)").run(id(),saved.snapshot_id,point.id,uci,result,now());
      } else if(input.action==="schedule") {
        if(!point?.canSchedule||state.phase!=="feedback")throw new Error("Reveal or recall this decision before choosing later practice.");
        if(this.revision(gameId).revision!==saved.source_revision)throw new Error("Your analysis or repertoire changed. Refresh saved feedback before scheduling this decision.");
        if(point.kind==="opening"&&point.repertoireId&&point.positionId) {
          this.openingReviews.schedulePosition(point.repertoireId,point.positionId);state.message="Your existing repertoire position is ready for later opening practice. No recall result was recorded.";
        } else {
          const profile=this.game(gameId).profile_id,run=this.revision(gameId).run;
          if(!run)throw new Error('Saved engine analysis is no longer available.');
          const item=new CandidateGenerator(this.db).ensureForMove(gameId,run,point.sourceMoveId);
          const existing=this.db.prepare('SELECT due_at FROM game_review_practice_followups WHERE profile_id=? AND source_move_id=?')
            .get(profile,point.sourceMoveId) as {due_at:string}|undefined;
          const due=existing?String(this.db.prepare('SELECT due_at FROM review_states WHERE item_id=?').pluck().get(item)):new Date(Date.now()+86_400_000).toISOString();
          if(!existing){
            this.db.prepare('INSERT INTO game_review_practice_followups(profile_id,source_move_id,item_id,scheduled_at,due_at) VALUES (?,?,?,?,?)')
              .run(profile,point.sourceMoveId,item,now(),due);
            this.db.prepare('UPDATE review_states SET due_at=? WHERE item_id=?').run(due,item);
          }
          state.message=existing?`This decision is already in Candidates practice. Next review: ${due}. No recall result was added.`:`Saved for Candidates practice from ${due} (24 hours later). No recall result was added.`;
        }
      }
      this.db.prepare("UPDATE game_review_replays SET state_json=?,version=version+1,updated_at=? WHERE game_id=?").run(JSON.stringify(state),now(),gameId);
      return this.response(gameId,this.saved(gameId)!);
    })();
  }
}
