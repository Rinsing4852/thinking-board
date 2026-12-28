import {Chess, SQUARES} from 'chess.js';
import type {Color, OpeningStudyReplay} from '../../../packages/contracts/src/api';

const names={p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'};

// Describe geometry only. A line of attack can be pinned or tactically unsound.
export function moveFacts(fen:string,uci:string){
  try{
    const board=new Chess(fen);
    const move=board.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4]??'q'});
    if(move.isKingsideCastle()||move.isQueensideCastle()){
      return 'Castling moves the king to '+move.to+' and brings the rook to '+(move.isKingsideCastle()?'f':'d')+move.to[1]+'.';
    }
    const facts:string[]=[];
    if(move.captured)facts.push('captures the '+names[move.captured]);
    if(move.promotion)facts.push('promotes to a '+names[move.promotion]);
    if(board.isCheckmate())facts.push('gives checkmate');
    else if(board.inCheck())facts.push('gives check');
    const targets=SQUARES.filter(square=>board.attackers(square,move.color).includes(move.to));
    const enemy=targets.find(square=>{const piece=board.get(square);return piece&&piece.color!==move.color&&piece.type!=='k';});
    if(enemy)facts.push('points at the '+names[board.get(enemy)!.type]+' on '+enemy);
    const centre=targets.filter(square=>['d4','e4','d5','e5'].includes(square));
    if(centre.length)facts.push('covers '+centre.join(' and '));
    if(!facts.length){
      const own=targets.find(square=>board.get(square)?.color===move.color&&board.get(square)?.type!=='k');
      if(own)facts.push('lines up with its own '+names[board.get(own)!.type]+' on '+own);
    }
    return facts.length?'The '+names[move.piece]+' from '+move.from+' '+facts.join(' and ')+'.':null;
  }catch{return null;}
}

export function studyPlan(replay:OpeningStudyReplay,color:Color){
  const start=replay.game.matchPly;
  // Only show a played example from the continuation after the actual match.
  for(const move of replay.moves.slice(start,start+20)){
    if(move.moverColor!==color||move.moveNumber>25)continue;
    const fen=replay.moves[move.ply-2]?.fenAfter??replay.initialFen;
    const castle=move.san.startsWith('O-O');
    const pawn=/^[a-h]/.test(move.san)&&/^[c-f][45]$/.test(move.uci.slice(2,4));
    if(!castle&&!pawn)continue;
    const facts=moveFacts(fen,move.uci);
    if(facts)return {ply:move.ply,move:move.moveNumber+(color==='white'?'.':'…')+move.san,facts,
      question:castle?'King safety · Which lines can open towards the king after castling?':'Central play · If the pawns are exchanged, which pieces get more space?'};
  }
  return null;
}
