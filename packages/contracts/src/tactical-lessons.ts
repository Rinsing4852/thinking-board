import {Chess,type Square} from 'chess.js';
import type {GameReviewTeachingLine} from './api.js';

export const betterContinuationLabel = 'A better continuation';
export const opponentContinuationLabel = 'What the opponent could do after your game move';

/** Checking habits explain verified position evidence; they do not diagnose the player's thinking. */
export function tacticalLesson(pattern: string, defending: boolean): { warning: string; habit: string } | null {
 const side=defending?'the opponent':'you';
 if(pattern==='skewer')return {
  warning:`Skewer. Check whether ${side} can force the king off a line and take the piece behind it.`,
  habit:'Trace the check past the king. After the king moves, check what can be captured and whether it can be recaptured.'
 };
 if(pattern==='absolute pin')return {
  warning:'Absolute pin. A piece between a sliding attacker and its king cannot move off that line.',
  habit:'Trace the line to the king. Test whether the pinned piece can be defended or the pin broken before the capture.'
 };
 if(pattern==='discovered attack')return {
  warning:'Discovered attack. One piece moves and opens an attack by a different piece.',
  habit:'Look back at the square just vacated. Follow the newly opened line and check the capture after the reply.'
 };
 if(pattern==='fork')return {
  warning:`Check whether ${side} can attack two valuable targets with one move.`,
  habit:defending
   ? 'Before committing, look for checks and double attacks your opponent could play after your move. Check whether both targets can be saved.'
   : 'Look for checks and moves that attack two targets. Calculate the opponent’s reply and what you can still capture.',
 };
 if(pattern==='mating threat'||pattern==='missed mate')return {warning:defending?'Your king has a concrete mating threat in the saved analysis.':'The saved analysis contains a mating opportunity.',habit:defending?'Check the opponent’s forcing checks and your king’s escape squares before carrying out your own plan.':'Start with checks, then test every legal defence. Finding the first move is only the start; play through the full mate.'};
 if(pattern==='material capture'||pattern==='material threat')return {
  warning:defending
   ? 'Look for pieces your move leaves exposed or defenders it removes.'
   : pattern==='material capture'?'Look for an enemy piece you could win with a capture.':'Look for a forcing move that could win material after the reply.',
  habit:defending
   ? 'After imagining your move, check your opponent’s forcing replies. Count attackers and defenders before committing.'
   : 'Scan your checks, captures and threats. Calculate the opponent’s strongest reply and any recapture before deciding whether you gain material.',
 };
 return null;
}

const pieceNames = {p:'pawn', n:'knight', b:'bishop', r:'rook', q:'queen', k:'king'} as const;

function describeMove(fen:string, uci:string):string {
 const board = new Chess(fen);
 const move = board.move({from:uci.slice(0,2), to:uci.slice(2,4), ...(uci[4]?{promotion:uci[4]}:{})});
 if (move.san.endsWith('#')) return `${move.san} (checkmate)`;
 if (move.captured) {
  const square = move.isEnPassant() ? move.to.slice(0,1)+move.from.slice(1) : move.to;
  return `${move.san} (capturing the ${pieceNames[move.captured]} on ${square})`;
 }
 return move.san.endsWith('+') ? `${move.san} (check)` : move.san;
}

/** Add a board cue from the saved line available after answering or revealing. */
export function tacticalExample(fen:string, defending:boolean, lines:GameReviewTeachingLine[]):string|null {
 const better = lines.find(line=>line.label===betterContinuationLabel)?.steps;
 const punishment = lines.find(line=>line.label===opponentContinuationLabel)?.steps;
 try {
  if (defending) {
   const [played,reply] = punishment ?? [];
   if (!played || !reply) return null;
   const alternative = better?.[0] ? ` Compare ${better[0].san} from the original position.` : '';
   const warning=openedCheck(fen,played.fen,reply.uci);
   return `After ${played.san}, your opponent had ${describeMove(played.fen,reply.uci)}.${warning?' '+warning:''}${alternative}`;
  }
  const [first,reply,followUp] = better ?? [];
  if (!first) return null;
  const opportunity = `Before you moved, you had ${describeMove(fen,first.uci)}.`;
  if (!reply) return opportunity;
  const continuation = followUp ? `, followed by ${describeMove(reply.fen,followUp.uci)}` : '';
  return `${opportunity} Stockfish’s saved reply is ${reply.san}${continuation}.`;
 } catch {
  return null;
 }
}

/** Only credit the played move with opening the checking line if it vacated a square on it. */
export function openedCheck(before:string,after:string,reply:string):string|null {
 try {
  const old=new Chess(before), board=new Chess(after);
  const move=board.move({from:reply.slice(0,2),to:reply.slice(2,4),...(reply[4]?{promotion:reply[4]}:{})});
  if(!board.inCheck()||!['b','r','q'].includes(move.piece))return null;
  const king=board.board().flat().find(piece=>piece?.type==='k'&&piece.color===board.turn());
  if(!king||!board.attackers(king.square,move.color).includes(move.to))return null;
  const dx=Math.sign(king.square.charCodeAt(0)-move.to.charCodeAt(0));
  const dy=Math.sign(Number(king.square[1])-Number(move.to[1]));
  const ray:Square[]=[];
  for(let step=1;step<8;step++){
   const square=(String.fromCharCode(move.to.charCodeAt(0)+dx*step)+(Number(move.to[1])+dy*step)) as Square;
   if(square===king.square)break;
   ray.push(square);
   const piece=old.get(square);
   if(piece?.color===king.color&&!board.get(square))
    return `Moving the ${pieceNames[piece.type]} from ${square} opened the ${dx&&dy?'diagonal':'line'} from ${move.to} to your king on ${king.square}.`;
  }
  const line=`${move.san} checks along the ${dx&&dy?'diagonal':'line'} from ${move.to} to your king on ${king.square}.`;
  // A two-square pawn push can pass a blocking square without opening the ray itself.
  const startRank=king.color==='w'?'2':'7';
  const skippedRank=king.color==='w'?'3':'6';
  const stopRank=king.color==='w'?'4':'5';
  const skipped=ray.find(square=>square[1]===skippedRank);
  if(skipped){
   const from=(skipped[0]+startRank) as Square,to=(skipped[0]+stopRank) as Square;
   const pawn=old.get(from),advanced=board.get(to);
   if(pawn?.type==='p'&&pawn.color===king.color&&!old.get(to)&&!board.get(from)
     &&advanced?.type==='p'&&advanced.color===king.color){
    return `${line} Your pawn moved from ${from} to ${to}, past ${skipped} on that line.`;
   }
  }
  return line;
 }catch{ /* Missing or invalid saved position. */ }
 return null;
}

export function conciseExplanation(text:string) {
 return text.replace(' Check every piece left available to capture, including pieces that were already attacked.', '');
}
