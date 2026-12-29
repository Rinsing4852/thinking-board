import {Chess} from 'chess.js';
import type {EngineHistory} from './uci-engine.js';

export function parseUciMove(value: string): { from: string; to: string; promotion?: string } {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(value)) throw new Error(`Invalid UCI move: ${value}`);
  return {
    from: value.slice(0, 2),
    to: value.slice(2, 4),
    ...(value.length === 5 ? { promotion: value.slice(4, 5) } : {}),
  };
}

// Reuse only the rules board for consecutive searches, never an engine score.
// Stockfish still receives the entire history including repetitions.
export class EngineReplay {
  private readonly legal=new Map<string,ReadonlySet<string>>();
  constructor(private readonly reuse=true){}
  // Legal moves depend on the board, turn, castling and en passant. Repetition
  // and claimed draws are checked separately before this lookup.
  legalMoves(board:Chess):ReadonlySet<string>{
    const key=board.fen().split(' ',4).join(' ');
    const hit=this.legal.get(key);
    if(hit){
      this.legal.delete(key);
      this.legal.set(key,hit);
      return hit;
    }
    const moves=new Set(board.moves({verbose:true}).map(move=>move.lan));
    if(this.reuse){
      this.legal.set(key,moves);
      if(this.legal.size>2048)this.legal.delete(this.legal.keys().next().value!);
    }
    return moves;
  }
  private last:{initialFen:string;moves:string[];board:Chess}|undefined;
  position(fen:string,history:EngineHistory){
    const {initialFen,moves}=history;
    const previous=this.last;
    this.last=undefined;
    const extend=previous&&previous.initialFen===initialFen&&previous.moves.length<=moves.length
      &&previous.moves.every((m,i)=>moves[i]===m);
    const board=extend?previous.board:new Chess(initialFen);
    for(let i=extend?previous.moves.length:0;i<moves.length;i++){
      board.move(parseUciMove(moves[i]!));
    }
    if(board.fen()!==new Chess(fen).fen())throw new Error("Game history does not match the requested position");
    if(this.reuse)this.last={initialFen,moves:[...moves],board};
    return board;
  }
}
