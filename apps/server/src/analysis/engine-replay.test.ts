import {Chess} from 'chess.js';
import {expect,it} from 'vitest';
import {EngineReplay} from './engine-replay.js';

it('extends an exact prefix, retains repetition and resets on a branch or invalid history',()=>{
 const replay=new EngineReplay(),board=new Chess(),initialFen=board.fen();
 const history={initialFen,moves:[] as string[]};
 for(const move of ['g1f3','g8f6','f3g1','f6g8','g1f3','g8f6','f3g1','f6g8']){
   board.move(move);history.moves.push(move);
   expect(replay.position(board.fen(),history).isThreefoldRepetition()).toBe(board.isThreefoldRepetition());
 }
 expect(replay.position(initialFen,{initialFen,moves:[]}).isThreefoldRepetition()).toBe(false);
 const branch=new Chess();branch.move('e4');
 expect(()=>replay.position(initialFen,{initialFen,moves:['e2e4']})).toThrow('does not match');
 expect(replay.position(branch.fen(),{initialFen,moves:['e2e4']}).fen()).toBe(branch.fen());
 const other=new Chess();other.move('d4');
 expect(replay.position(other.fen(),{initialFen,moves:['d2d4']}).fen()).toBe(other.fen());
});

it('reuses legal moves across Pirc and Modern transpositions but respects castling and en passant',()=>{
 const replay=new EngineReplay();
 function play(moves:string[]){
   const b=new Chess();
   for(const m of moves)b.move(m);
   return replay.legalMoves(b);
 }
 const pirc=play(['e4','d6','d4','Nf6','Nc3','g6','Nf3','Bg7']);
 expect(play(['e4','g6','d4','Bg7','Nc3','d6','Nf3','Nf6'])).toBe(pirc);
 const fen='r3k2r/8/8/8/8/8/8/R3K2R w ';
 expect(replay.legalMoves(new Chess(fen+'KQkq - 0 1')).has('e1g1')).toBe(true);
 expect(replay.legalMoves(new Chess(fen+'- - 0 1')).has('e1g1')).toBe(false);
 const ep='4k3/8/8/3pP3/8/8/8/4K3 w - ';
 expect(replay.legalMoves(new Chess(ep+'d6 0 3')).has('e5d6')).toBe(true);
 expect(replay.legalMoves(new Chess(ep+'- 0 3')).has('e5d6')).toBe(false);
});
