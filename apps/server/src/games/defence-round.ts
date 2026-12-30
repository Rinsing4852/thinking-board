import {Chess} from 'chess.js';
import type {DefenceRound,OpeningAnalysisLine} from '../../../../packages/contracts/src/api.js';
import type {SqliteDatabase} from '../db/database.js';
import type {OpeningAnalysisService} from '../openings/opening-analysis-service.js';
import type {GameReplayService} from './game-replay-service.js';
import {activeProfileId} from '../training/profile.js';
import {id} from '../lib/ids.js';

type Request={historical?:boolean;snapshotId:string;checkpointId:string;action:'open'|'move'|'restart';revision?:string;move?:string};
type Assessment={verdict:DefenceRound['verdict'];message:string};

// Both root scores use the learner's perspective. The independent search
// after the learner's move is from the opponent's perspective.
export function assessDefence(best:OpeningAnalysisLine,played:OpeningAnalysisLine,reply:OpeningAnalysisLine,threshold:number):Assessment{
  const uncertain:Assessment={verdict:'uncertain',message:'The searches do not establish a clear result.'};
  if([best,played,reply].some(line=>(line.depth??0)<10||!Number.isFinite(line.score.value)))return uncertain;
  if(best.score.kind==='mate'&&best.score.value<0)return uncertain;
  if(reply.score.kind==='mate'&&reply.score.value>0){
    if(played.score.kind!=='mate'||played.score.value>=0)return uncertain;
    return {verdict:'missed',message:`Allows forced mate. Compare ${best.moveSan}.`};
  }
  if(played.score.kind==='mate'||reply.score.kind==='mate'){
    if(played.score.kind==='mate'&&played.score.value>0&&reply.score.kind==='mate'&&reply.score.value<0)
      return {verdict:'holding',message:'You have a forced mate.'};
    return uncertain;
  }
  if(best.score.kind==='mate')return uncertain;
  const loss=best.score.value-played.score.value;
  const confirmed=best.score.value+reply.score.value;
  if(Math.abs(loss-confirmed)>100||(loss>=threshold)!==(confirmed>=threshold))return uncertain;
  if(loss>=threshold)return {verdict:'missed',message:`Gave up about ${(loss/100).toFixed(1)} pawns of evaluation. Compare ${best.moveSan}.`};
  return {verdict:'holding',message:'No major loss detected on this move.'};
}

function play(board:Chess,uci:string){
  return board.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci.slice(4)||'q'});
}

/** Match piece placement, turn, castling and en passant, ignoring the clocks.
 * Count distinct games so repetitions in one game cannot dominate. */
export function historicalReply(db:SqliteDatabase,profile:string,board:Chess){
  const prefix=board.fen().split(' ').slice(0,4).join(' ')+' *';
  const rows=db.prepare(`SELECT m.uci,COUNT(DISTINCT g.id) AS games
    FROM games g JOIN moves m ON m.game_id=g.id JOIN positions p ON p.id=m.from_position_id
    WHERE g.profile_id=? AND m.mover_color<>g.player_color AND p.fen GLOB ?
    GROUP BY m.uci ORDER BY games DESC,m.uci`).all(profile,prefix) as Array<{uci:string;games:number}>;
  const legal=new Set(board.moves({verbose:true}).map(move=>move.lan));
  return rows.find(row=>legal.has(row.uci));
}

export class DefencePractice {
  constructor(private db:SqliteDatabase,private reviews:GameReplayService,
    private engine:Pick<OpeningAnalysisService,'analyze'>,private threshold:number){}

  async act(gameId:string,input:Request):Promise<DefenceRound>{
    const profile=activeProfileId(this.db);
    const game=this.reviews.get(gameId);
    const point=game.checkpoints.find(p=>p.id===input.checkpointId);
    if(!profile||game.snapshotId!==input.snapshotId||game.activeCheckpointId!==input.checkpointId||
      point?.kind!=='engine'||!point.categories?.includes('defending')||game.practice?.status==='active')
      throw new Error('Return to the defensive decision in your saved game.');
    const source=game.moves[point.ply];
    if(!source||source.moverColor!==game.playerColor)throw new Error('Choose a decision on your turn.');
    const key=['defence',profile,gameId,game.snapshotId,point.id].join(':');
    const read=()=>this.db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(key) as string|undefined;
    const original=read();
    const round:DefenceRound=original?JSON.parse(original):{
      revision:id(),fen:source.fenBefore,moves:[],notation:[],decisions:0,finished:false,verdict:'holding',feedback:''};
    if(input.action==='open'){
      if(!original)this.db.prepare('INSERT INTO app_state(key,value) VALUES (?,?)').run(key,JSON.stringify(round));
      return round;
    }
    if(input.revision!==round.revision)throw new Error('This round changed. Return to review and reopen it.');
    if(input.action==='restart'){
      this.db.prepare('DELETE FROM app_state WHERE key=?').run(key);
      return this.act(gameId,{...input,action:'open'});
    }
    if(round.finished||!input.move)throw new Error('Start a new round.');
    const board=new Chess(game.initialFen);
    for(const m of game.moves.slice(0,point.ply))play(board,m.uci);
    for(const move of round.moves)play(board,move);
    if(board.fen()!==round.fen||board.isGameOver())throw new Error('The saved position is unavailable.');
    if(round.decisions===0)round.historical=input.historical===true;
    delete round.replySource;
    const learner=play(board,input.move);
    round.moves.push(input.move);round.notation.push(learner.san);round.decisions++;
    let result:Assessment;
    if(board.isCheckmate())result={verdict:'holding',message:'You delivered checkmate.'};
    else if(board.isDraw())result={verdict:'holding',message:'Draw reached.'};
    else{
      const root=await this.engine.analyze(round.fen,[input.move]);
      const best=root.lines[0],played=root.lines.find(line=>line.moveUci===input.move);
      const reply=(await this.engine.analyze(board.fen())).lines[0];
      if(!reply||!best||!played)throw new Error('Stockfish could not verify this turn. Please retry.');
      result=assessDefence(best,played,reply,this.threshold);
      const seen=round.historical?historicalReply(this.db,profile,board):undefined;
      const uci=seen?.uci??reply.moveUci;
      const response=play(board,uci);
      round.moves.push(uci);round.notation.push(response.san);
      if(round.historical)round.replySource=seen
        ? `${response.san} was played in ${seen.games} saved ${seen.games===1?'game':'games'}. Stockfish checked ${reply.moveSan}.`
        : 'No matching opponent reply. Stockfish played this turn.';
      if(board.isCheckmate())result={verdict:'missed',message:`Checkmate after ${response.san}.`};
      if(board.isDraw()&&uci===reply.moveUci)result={verdict:'holding',message:'Draw reached.'};
    }
    if(result.verdict==='missed'&&!round.firstMiss)round.firstMiss=`${learner.san} · ${result.message}`;
    round.verdict=round.firstMiss?'missed':round.verdict==='uncertain'?'uncertain':result.verdict;
    round.feedback=result.message;
    round.finished=board.isGameOver()||round.decisions===3;
    round.fen=board.fen();round.revision=id();
    if(activeProfileId(this.db)!==profile||read()!==original)throw new Error('Player or round changed. Reopen this position.');
    this.db.prepare('UPDATE app_state SET value=? WHERE key=?').run(JSON.stringify(round),key);
    return round;
  }
}
