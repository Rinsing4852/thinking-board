import {randomInt} from 'node:crypto';
import {Chess} from 'chess.js';
import type {LearningFocusPlan,RecognitionAnswer,RecognitionFeedback,RecognitionRound,RecognitionSummary} from '../../../../packages/contracts/src/api.js';
import type {SqliteDatabase} from '../db/database.js';
import {id,now} from '../lib/ids.js';
import {activeProfileId} from './profile.js';
import {recognitionMove,recognitionPositions,type RecognitionPosition} from './recognition-positions.js';

type Round = {id:string;status:'active'|'completed'|'stale';questions_json:string;answers_json:string};
const outcomes = ['found','detected','missed','quiet','false_alarm','unsure'] as const;

export function recognitionSummary(db:SqliteDatabase,planId:string):RecognitionSummary {
  const counts=db.prepare(`
    SELECT json_extract(entry.value,'$.result') AS result, json_extract(entry.value,'$.kind') AS kind, COUNT(*) AS count
    FROM focus_recognition_rounds round, json_each(round.answers_json) entry
    WHERE round.plan_id=? AND round.status='completed' GROUP BY result,kind
  `).all(planId) as Array<{result:RecognitionFeedback['result'];kind:RecognitionFeedback['kind'];count:number}>;
  const total={...Object.fromEntries(outcomes.map(result=>[result,0])),tactical:0,threats:0,missedThreats:0,quietBoards:0} as RecognitionSummary;
  for(const row of counts) {
    total[row.result]+=row.count;
    if(row.kind==='quiet') total.quietBoards+=row.count;
    else total.tactical+=row.count;
    if(row.kind==='threat') {
      total.threats+=row.count;
      if(row.result==='missed')total.missedThreats+=row.count;
    }
  }
  return total;
}

export class FocusRecognitionService {
  constructor(private readonly db:SqliteDatabase,private readonly loadFocus:()=>LearningFocusPlan) {}

  get(planId:string):RecognitionRound|null {
    this.activePlan(planId);
    return this.view(this.latest(planId));
  }

  start(planId:string,afterRoundId:string|null):RecognitionRound|null {
    return this.db.transaction(()=>{
      const active=this.activePlan(planId);
      const latest=this.latest(planId);
      if(latest&&(latest.status==='active'||latest.id!==afterRoundId)) return this.view(latest);
      const plan=this.loadFocus();
      if(plan.personalPlan?.id!==planId||plan.personalPlan.evidenceStatus!=='current') throw new Error('Refresh the saved focus before checking new positions.');
      const sourceGames=new Set<string>((JSON.parse(active.evidence_json) as Array<{gameId:string}>).map(row=>row.gameId));
      const seen=this.db.prepare(`
        SELECT json_extract(question.value,'$.fen') AS fen, json_extract(question.value,'$.gameId') AS game
        FROM focus_recognition_rounds round JOIN personal_learning_plans p ON p.id=round.plan_id, json_each(round.questions_json) question
        WHERE p.profile_id=?
      `).all(active.profile_id) as Array<{fen:string;game:string}>;
      for(const item of seen) sourceGames.add(item.game);
      const positions=recognitionPositions(this.db,active.profile_id,plan,sourceGames,seen.map(row=>row.fen));
      if(!positions.length) return null;
      for(let i=positions.length-1;i>0;i--) {
        const j=randomInt(i+1);
        [positions[i],positions[j]]=[positions[j]!,positions[i]!];
      }
      const round:Round={id:id(),status:'active',questions_json:JSON.stringify(positions),answers_json:'[]'};
      this.db.prepare(`
        INSERT INTO focus_recognition_rounds(id,plan_id,status,questions_json,answers_json,created_at)
        VALUES (?,?,?,?,?,?)
      `).run(round.id,planId,round.status,round.questions_json,round.answers_json,now());
      return this.view(round);
    })();
  }

  answer(planId:string,roundId:string,index:number,answer:RecognitionAnswer):RecognitionRound|null {
    return this.db.transaction(()=>{
      this.activePlan(planId);
      const round=this.latest(planId);
      if(!round||round.id!==roundId) throw new Error('This check changed. Reopen it from Today.');
      const positions=JSON.parse(round.questions_json) as RecognitionPosition[];
      const answers=JSON.parse(round.answers_json) as RecognitionFeedback[];
      if(!Number.isInteger(index)||index<0||index>=positions.length||index>answers.length) throw new Error('Choose the current position.');
      if(index<answers.length) return this.view(round);
      if(!this.view(round)?.position) return null;
      const point=positions[index]!;
      if(!answer||!['move','quiet','unsure'].includes(answer.kind)) throw new Error('Choose a move, no clear tactic or unsure.');
      let result:RecognitionFeedback['result'];
      if(answer.kind==='move') {
        recognitionMove(new Chess(point.fen),answer.uci);
        result=point.kind==='quiet'?'false_alarm':point.acceptedMoves.includes(answer.uci)?'found':'detected';
      } else if(answer.kind==='quiet') result=point.kind==='quiet'?'quiet':'missed';
      else result='unsure';
      answers.push({kind:point.kind,result,line:point.line,gameId:point.gameId,ply:point.ply});
      round.answers_json=JSON.stringify(answers);
      round.status=answers.length===positions.length?'completed':'active';
      this.db.prepare('UPDATE focus_recognition_rounds SET status=?,answers_json=? WHERE id=?')
        .run(round.status,round.answers_json,round.id);
      return this.view(round);
    })();
  }

  private activePlan(planId:string):{profile_id:string;evidence_json:string} {
    const plan=this.db.prepare("SELECT profile_id,evidence_json FROM personal_learning_plans WHERE id=? AND profile_id=? AND status='active'")
      .get(planId,activeProfileId(this.db)) as {profile_id:string;evidence_json:string}|undefined;
    if(!plan) throw new Error('Open the current saved focus.');
    return plan;
  }

  private latest(planId:string):Round|undefined {
    return this.db.prepare("SELECT * FROM focus_recognition_rounds WHERE plan_id=? AND status!='stale' ORDER BY created_at DESC,rowid DESC LIMIT 1")
      .get(planId) as Round|undefined;
  }

  private view(round:Round|undefined):RecognitionRound|null {
    if(!round||round.status==='stale') return null;
    const questions=JSON.parse(round.questions_json) as RecognitionPosition[];
    const answers=JSON.parse(round.answers_json) as RecognitionFeedback[];
    const current=questions[answers.length];
    if(current) {
      const latestRun=this.db.prepare("SELECT id FROM analysis_runs WHERE game_id=? AND status='completed' ORDER BY completed_at DESC,rowid DESC LIMIT 1")
        .pluck().get(current.gameId);
      if(latestRun!==current.runId) {
        this.db.prepare("UPDATE focus_recognition_rounds SET status='stale' WHERE id=?").run(round.id);
        return null;
      }
    }
    // A mixed round would give away the last board type if an earlier result
    // revealed its answer. Return feedback only after all first answers are fixed.
    return {id:round.id,index:answers.length,total:questions.length,
      position:current?{fen:current.fen,side:current.fen.split(' ')[1]==='w'?'white':'black'}:null,
      feedback:round.status==='completed'?answers:[]};
  }
}
