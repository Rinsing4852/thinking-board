import {Chess} from 'chess.js';
import type {GameReviewTeachingLine} from './api.js';

export const betterContinuationLabel = 'A better continuation';
export const opponentContinuationLabel = 'What the opponent could do after your game move';

/** Checking habits explain verified position evidence; they do not diagnose the player's thinking. */
export function tacticalLesson(pattern: string, defending: boolean): { warning: string; habit: string } | null {
 const side=defending?'the opponent':'you';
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
   return `After ${played.san}, your opponent had ${describeMove(played.fen,reply.uci)}.${alternative}`;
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
