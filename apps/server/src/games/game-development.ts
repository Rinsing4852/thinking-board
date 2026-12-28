import {focusRecall} from '../training/focus-recall.js';
import {Chess} from 'chess.js';
import type {CoachingSkill,Color,DevelopmentPoint,GameDevelopment,WeeklyExample} from '../../../../packages/contracts/src/api.js';
import {tacticalLesson} from '../../../../packages/contracts/src/tactical-lessons.js';
import type {SqliteDatabase} from '../db/database.js';
import {mateLimit} from '../training/mate-preference.js';
import {positionKey} from '../training/practice-diversity.js';
import {boundedMateVerifier,tacticalMotif} from './game-tactical-evidence.js';
import {completedTrainingReview} from './training-review-link.js';
import {coachingAdvice,skillStage} from './skill-stage.js';

type Game={id:string;run:string;date:string;color:Color;opponent:string;headers:string;current:boolean};
type Summary=Game&{moves:number;errors:number;blunders:number;rating:number|null;rival:number|null;timed:boolean};
type Card={id:string;game:string;ply:number;fen:string;after:string;kind:string;proof:string;best:string;
  played:string;due:string;loss:number};
type Hit={card:Card;game:Summary;motif:string;defending:boolean;key:string};
type Attempt={id:string;at:string;result:NonNullable<WeeklyExample['first']>};
const rate=(n:number,d:number)=>Math.round(n*1000/d)/10;
const positive=(value:unknown)=>Number.isFinite(Number(value))&&Number(value)>0?Number(value):null;
const mean=(values:(number|null)[])=>{
  const known=values.filter((v):v is number=>v!==null);
  return known.length?Math.round(known.reduce((a,b)=>a+b,0)/known.length):null;
};

function totals(rows:Summary[]){
  return rows.reduce((a,g)=>({moves:a.moves+g.moves,errors:a.errors+g.errors,blunders:a.blunders+g.blunders}),
    {moves:0,errors:0,blunders:0});
}

// Group comparable games chronologically into at most 24 non-overlapping bars.
function history(rows:Summary[]):DevelopmentPoint[]{
  const width=Math.max(5,Math.ceil(rows.length/24)),result:DevelopmentPoint[]=[];
  for(let i=0;i<rows.length;i+=width){
    const batch=rows.slice(i,i+width),sum=totals(batch);
    result.push({games:batch.length,moves:sum.moves,from:batch[0]!.date,to:batch.at(-1)!.date,
      errors:rate(sum.errors,sum.moves),blunders:rate(sum.blunders,sum.moves),
      rating:mean(batch.map(g=>g.rating)),opponent:mean(batch.map(g=>g.rival)),rated:batch.filter(g=>g.rating).length});
  }
  return result;
}

function example(hit:Hit,attempts:Attempt[]):WeeklyExample|null{
  const {card,game,defending}=hit;
  try{
    const board=new Chess(card.fen);
    const line=(JSON.parse(card.best) as string[]).slice(0,7).map(uci=>board.move(uci).san);
    if(!line.length)return null;
    const root=new Chess(defending?card.after:card.fen).move(JSON.parse(card.proof).pvUci[0]).san;
    return {gameId:game.id,ply:card.ply,moveNumber:Math.ceil(card.ply/2),opponent:game.opponent,color:game.color,
      itemId:card.id,first:attempts[0]?.result??null,lastAt:attempts.at(-1)?.at??null,dueAt:card.due,
      comparison:{fen:card.fen,line,cue:defending?card.played+' allowed '+root+'.':'Compare '+root+' with your move '+card.played+'.'}};
  }catch{return null;}
}

export function gameDevelopment(db:SqliteDatabase,profile:string,games:Game[],size:number,color:Color|null,missing:number):GameDevelopment{
  const counts=db.prepare(`SELECT COUNT(*) moves,SUM(q.grade IN ('mistake','blunder')) errors,SUM(q.grade='blunder') blunders
    FROM game_move_quality q JOIN moves m ON m.id=q.move_id WHERE q.run_id=? AND m.mover_color=?`);
  const rows:Summary[]=games.map(g=>{
    const h=JSON.parse(g.headers),white=g.color==='white';
    return {...g,...counts.get(g.run,g.color) as {moves:number;errors:number;blunders:number},
      rating:positive(white?h.WhiteElo:h.BlackElo),rival:positive(white?h.BlackElo:h.WhiteElo),
      timed:/^\d\d:\d\d:\d\d$/.test(h.UTCTime??'')};
  }).reverse();
  const byId=new Map(rows.filter(g=>g.current).map(g=>[g.id,g]));
  const groups=new Map<string,Hit[]>(),maxMate=mateLimit(db,profile),verify=boundedMateVerifier(8,1000);
  const stale=byId.size!==rows.length;
  let limited=stale;
  // Only active, versioned tactical exercises backed by the very same saved engine line.
  const cards=db.prepare(`SELECT i.id,i.game_id game,m.ply,p.fen,a.fen AS after,m.san played,
      json_extract(b.evidence_json,'$.exerciseKind') kind,json_extract(b.evidence_json,'$.proof') proof,
      best.pv_uci_json best,rs.due_at due,q.chance_loss loss
    FROM training_items i JOIN moves m ON m.id=i.source_move_id AND m.game_id=i.game_id
    JOIN blunder_check_items b ON b.item_id=i.id JOIN review_states rs ON rs.item_id=i.id
    JOIN positions p ON p.id=m.from_position_id JOIN positions a ON a.id=m.to_position_id
    JOIN game_move_quality q ON q.move_id=m.id AND q.run_id=?
    JOIN position_analyses pa ON pa.position_id=p.id AND pa.run_id=q.run_id
    JOIN engine_lines best ON best.position_analysis_id=pa.id AND best.rank=1 AND best.move_uci=q.best_uci
    JOIN position_analyses ea ON ea.run_id=q.run_id AND ea.position_id=b.after_candidate_position_id
    JOIN engine_lines el ON el.position_analysis_id=ea.id
    WHERE i.profile_id=? AND i.game_id=? AND i.active=1 AND i.mode='blunder_check' AND m.mover_color=?
      AND json_valid(b.evidence_json) AND json_extract(b.evidence_json,'$.detector')='tactical-punishment-v4'
      AND el.pv_uci_json=json_extract(b.evidence_json,'$.proof.pvUci')
      AND EXISTS(SELECT 1 FROM acceptable_responses WHERE item_id=i.id AND move_uci=el.move_uci)
    ORDER BY q.chance_loss DESC,m.ply`);
  for(const game of byId.values()){
    for(const card of cards.all(game.run,profile,game.id,game.color) as Card[]){
      const defending=card.kind==='safety',proof=JSON.parse(card.proof);
      if(!defending&&card.kind!=='missed_opportunity'||!proof?.pvUci?.length)continue;
      const fen=defending?card.after:card.fen,uci=proof.pvUci[0];
      if(proof.kind==='forced_mate'){
        if(proof.mateIn>maxMate)continue;
        const valid=verify(fen,uci,proof.mateIn);
        if(!valid)limited=true;
        if(!valid)continue;
      }else if(proof.kind!=='material'||!(proof.gainPawns>=1))continue;
      const motif=tacticalMotif(fen,{uci},proof);
      const key=(defending?'defend:':'attack:')+(motif==='fork'?'fork':proof.kind);
      const id=key+':'+game.color;
      const hits=groups.get(id)??[];
      hits.push({card,game,defending,motif,key});groups.set(id,hits);
    }
  }
  const answers=db.prepare(`SELECT id,answered_at AS at,outcome AS result FROM training_attempts
    WHERE item_id=? AND abandoned_at IS NULL AND answered_at IS NOT NULL ORDER BY answered_at,rowid`);
  const skills:CoachingSkill[]=[];
  const recent=rows.slice(-size),previous=rows.slice(-size*2,-size);
  for(const [id,hits] of groups){
    const lead=hits.at(-1)!;
    const matched=new Set(hits.map(h=>h.game.id));
    const same=(game:Summary)=>game.color===lead.game.color&&game.current;
    const support=(game:Summary)=>matched.has(game.id);
    const studied=new Map<string,Attempt[]>();
    const evidence:{itemId:string;runId:string;hash:string}[]=[];
    let studiedAt:string|null=null,solved=0,attempted=0,shown=0;
    for(const {card,game} of hits){
      const attempts=(answers.all(card.id) as Attempt[]).filter(a=>{
        const review=completedTrainingReview(db,a.id);
        if(review?.analysis_run_id!==game.run)return false;
        if(evidence.at(-1)?.itemId!==card.id)evidence.push({itemId:card.id,runId:game.run,hash:review.exercise_fingerprint});
        return true;
      });
      studied.set(card.id,attempts);
      const first=attempts[0];if(!first)continue;
      if(!studiedAt||first.at<studiedAt)studiedAt=first.at;
      attempted++;if(first.result==='excellent')solved++;if(first.result==='revealed')shown++;
    }
    const {result:{tested:delayed,recalled}}=focusRecall(db,profile,'1970-01-01T00:00:00Z',evidence,Date.now());
    const eligible=rows.filter(same);
    const timed=eligible.filter(g=>studiedAt&&(g.timed||g.date.slice(0,10)!==studiedAt.slice(0,10)));
    const before=timed.filter(g=>Date.parse(g.date)<=Date.parse(studiedAt!)).slice(-20);
    const after=timed.filter(g=>Date.parse(g.date)>Date.parse(studiedAt!));
    const tail=after.slice(-20),base=totals(before),follow=totals(tail);
    const stage=skillStage(!!studiedAt,before.map(support),after.map(support),stale||limited&&lead.key.endsWith('forced_mate'));
    // Keep the most recent example visible, then favour new or due positions.
    const examples:WeeklyExample[]=[],boards=new Set<string>(),used=new Set<string>();
    const ordered=[...hits].sort((a,b)=>Date.parse(b.game.date)-Date.parse(a.game.date)||b.card.loss-a.card.loss);
    const now=Date.now();
    const rank=(hit:Hit)=>!studied.get(hit.card.id)?.length?0:Date.parse(hit.card.due)<=now?1:2;
    for(const hit of [ordered[0]!,...ordered.slice(1).sort((a,b)=>rank(a)-rank(b))]){
      const board=positionKey(hit.defending?hit.card.after:hit.card.fen);
      if(boards.has(board)||used.has(hit.game.id))continue;
      const item=example(hit,studied.get(hit.card.id)!);if(!item)continue;
      boards.add(board);used.add(hit.game.id);examples.push(item);
      if(examples.length===3)break;
    }
    const title=lead.key.endsWith('forced_mate')?lead.defending?'Spot mating threats':'Find missed mates':
      lead.motif==='fork'?lead.defending?'Prevent winning forks':'Find winning forks':lead.defending?'Protect exposed material':'Find material gains';
    skills.push({stage,advice:coachingAdvice[stage],studiedAt,attempted,solved,shown,delayed,recalled,
      color:lead.game.color,games:recent.filter(same).length,previous:previous.filter(same).length,
      lifetime:matched.size,since:eligible.length-eligible.findIndex(support),beforeGames:before.length,beforeMatches:before.filter(support).length,
      lesson:{id,title,habit:tacticalLesson(lead.motif,lead.defending)?.habit??'Check both sides’ forcing moves.',
        games:recent.filter(support).length,previousGames:previous.filter(support).length,examples,
        later:studiedAt?{games:tail.length,matches:tail.filter(support).length,color:lead.game.color,
          moves:follow.moves,beforeMoves:base.moves,errors:follow.moves?rate(follow.errors,follow.moves):null,
          before:base.moves?rate(base.errors,base.moves):null}:null}});
  }
  const priority=(s:CoachingSkill)=>s.stage==='Recurring'?10000:s.stage==='Maintenance'?-100:s.stage==='Under control'?-50:
    10*s.lesson.games+Math.min(5,s.lifetime)+(s.lesson.examples.some(e=>!e.lastAt)?1:0);
  skills.sort((a,b)=>priority(b)-priority(a)||a.lesson.id.localeCompare(b.lesson.id));
  return {skills,history:history(rows),total:rows.length,missing,size,color,limited};
}
