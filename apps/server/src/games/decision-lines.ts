import {Chess} from 'chess.js';
import type {GameReplayMove,GameReviewTeachingLine} from '../../../../packages/contracts/src/api.js';
import {betterContinuationLabel,opponentContinuationLabel} from '../../../../packages/contracts/src/tactical-lessons.js';
import type {SqliteDatabase} from '../db/database.js';
import {material} from '../analysis/tactical-punishment.js';

const limit=24;
type Line=GameReviewTeachingLine;

// Describe what is visible in this particular continuation. A later swing in
// the played game cannot prove that an earlier decision forced that outcome.
export function explainLine(fen:string,line:Line,actual:GameReplayMove[]):Line{
  const board=new Chess(fen),side=board.turn(),start=material(board,side);
  const steps:Line['steps']=[],balances:number[]=[];
  const played=line.label==='Your game';
  const result:Line={label:line.label,steps};
  for(const step of line.steps.slice(0,limit)){
    if(board.isGameOver())break;
    try{
      const move=board.move(step.uci);
      if(move.lan!==step.uci||board.fen()!==step.fen)break;
      steps.push({fen:step.fen,san:move.san,uci:move.lan});
      balances.push(material(board,side)-start);
    }catch{break;}
  }
  if(played)return result;
  if(line.label===opponentContinuationLabel){
    const at=steps.findIndex((s,i)=>actual[i]&&actual[i]!.uci!==s.uci);
    if(at>0){
      const move=actual[at]!;
      const prefix=move.moveNumber+(move.moverColor==='white'?'.':'…');
      result.difference={step:at,text:'The game diverged here. '+(move.moverColor=== (side==='w'?'white':'black')?'You':'Your opponent')+
        ' played '+prefix+move.san+'. Stockfish shows '+prefix+steps[at]!.san+'.'};
    }
  }
  if(board.isCheckmate()&&steps.length){
    result.outcome={step:steps.length-1,text:board.turn()===side?'You are checkmated in this line.':'You deliver checkmate in this line.'};
  }else if(!board.isGameOver()&&steps.length>=4){
    // Ignore temporary captures and unfinished exchanges at the search horizon.
    const direction=line.label===betterContinuationLabel?1:-1;
    const gain=Math.min(...balances.slice(-4).map(n=>direction*n));
    if(gain>=1){
      let at=balances.length-1;
      while(at>0&&direction*balances[at-1]!>=gain)at--;
      result.outcome={step:at,text:'From '+steps[at]!.san+' through the end of this example, the material balance is at least '+
        gain+(gain===1?' pawn':' pawns')+(direction===1?' better':' worse')+' for you than before the decision.'};
    }
  }
  return result;
}

// Read longer variations on reveal only. Retain the snapshot's exact analysis
// run, played history and saved prefix even if the game has since been analysed.
export function decisionLines(db:SqliteDatabase,run:string|null,moveId:string,actual:GameReplayMove[],saved:Line[]):Line[]{
  const first=actual[0];
  if(!first)return saved;
  const read=db.prepare(`SELECT el.pv_uci_json FROM moves m JOIN analysis_runs ar ON ar.game_id=m.game_id
    JOIN position_analyses p ON p.run_id=ar.id AND p.position_id=CASE WHEN ? THEN m.to_position_id ELSE m.from_position_id END
    JOIN engine_lines el ON el.position_analysis_id=p.id AND el.move_uci=?
    WHERE m.id=? AND ar.id=? AND ar.status='completed' LIMIT 1`);
  const lines=saved.map(line=>{
    const reply=line.label===opponentContinuationLabel;
    const root=line.steps[reply?1:0]?.uci;
    const steps=line.steps.slice();
    if(root&&run&&steps.length>=8){
      const raw=read.pluck().get(Number(reply),root,moveId,run) as string|undefined;
      if(raw)try{
        const pv:unknown=JSON.parse(raw);
        if(Array.isArray(pv)){
          const moves=reply?[first.uci,...pv]:pv;
          if(steps.every((s,i)=>s.uci===moves[i])){
            const board=new Chess(steps.at(-1)!.fen);
            for(const uci of moves.slice(steps.length,limit)){
              if(typeof uci!=='string'||!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci))break;
              const move=board.move(uci);
              steps.push({uci,san:move.san,fen:board.fen()});
            }
          }
        }
      }catch{ /* Keep only the legal prefix. */ }
    }
    return explainLine(first.fenBefore,{label:line.label,steps},actual);
  });
  lines.push(explainLine(first.fenBefore,{label:'Your game',steps:actual.slice(0,limit).map(m=>({fen:m.fenAfter,san:m.san,uci:m.uci}))},actual));
  return lines;
}
