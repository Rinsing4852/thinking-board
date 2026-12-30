import {Chess} from 'chess.js';
import type {PunishmentProof} from './tactical-punishment.js';
const play=(board:Chess,uci:string)=>board.move({from:uci.slice(0,2),to:uci.slice(2,4),...(uci.length===5?{promotion:uci[4]!}:{})});

/** Describe only motifs supported by the retained engine continuation. */
export function tacticalMotif(fen:string,line:{uci:string;mate?:number|null;pv?:string},proof:PunishmentProof):string{
 if(proof.kind==='forced_mate')return 'mating threat';
 try{const board=new Chess(fen),move=play(board,line.uci);
  // Explain an immediate winning capture directly; incidental attacks after it
  // must not relabel a missed queen capture as a missed fork.
  if(move.captured)return 'material capture';
  const targets=new Set<string>();
  for(const piece of board.board().flat())if(piece&&piece.color!==move.color&&['n','b','r','q','k'].includes(piece.type)&&board.attackers(piece.square,move.color).includes(move.to))targets.add(piece.square);
  const followup=proof.pvUci[2];
  const takesForkedTarget=followup?.slice(0,2)===move.to&&targets.has(followup.slice(2,4));
  if(!followup||!proof.pvUci[1]||proof.pvUci[0]!==line.uci||proof.gainPawns<=0)return 'material threat';
  const continuation=new Chess(board.fen());
  const reply=play(continuation,proof.pvUci[1]);
  const capture=play(continuation,followup);
  const target=board.get(capture.to);
  if(!capture.captured||!target||target.color===move.color||reply.to===capture.to)return 'material threat';
  if(targets.size>=2&&takesForkedTarget)return 'fork';
  if(!['b','r','q'].includes(capture.piece))return 'material threat';
  // Removing a blocker must actually expose the square on the same ray.
  const attacks=()=>board.attackers(capture.to,move.color).includes(capture.from);
  if(capture.from!==move.to){
    if(attacks()&&!new Chess(fen).attackers(capture.to,move.color).includes(capture.from))return 'discovered attack';
  }else if(reply.piece==='k'&&targets.has(reply.from)&&!attacks()){
    board.remove(reply.from);
    if(attacks())return 'skewer';
  }else if(targets.has(capture.to)){
    const king=board.board().flat().find(p=>p?.type==='k'&&p.color!==move.color);
    if(king&&!targets.has(king.square)){
      board.remove(capture.to);
      if(board.attackers(king.square,move.color).includes(move.to))return 'absolute pin';
    }
  }
  return 'material threat';
 }catch{return 'tactical opportunity';}
}
