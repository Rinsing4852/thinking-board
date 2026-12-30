import {isIPv4} from 'node:net';
import {Chess,type Square} from 'chess.js';

const names={p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'};
const centre:Square[]=['d4','d5','e4','e5'];

/** Only observable changes, never a claim that a move wins or is forced. */
export function moveClues(fen:string,uci:string){
  const before=new Chess(fen),after=new Chess(fen);
  const move=after.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci.slice(4)||'q'});
  const facts:string[]=[];
  if(after.isCheckmate())return {san:move.san,facts:['Checkmate. The king has no legal escape, capture or block.']};
  if(after.isStalemate())return {san:move.san,facts:['Stalemate. The opponent has no legal move and is not in check.']};
  if(after.inCheck())facts.push('This gives check. Test the legal ways to escape it.');
  if(move.isKingsideCastle()||move.isQueensideCastle())facts.push('Castling moves the king away from the centre and brings the rook closer to it. Check the pawns around the king.');
  if(move.captured)facts.push(`This takes a ${names[move.captured]}. Check for recaptures before counting the gain.`);
  if(move.promotion)facts.push(`The pawn promotes to a ${names[move.promotion]}. Check the opponent’s forcing replies.`);
  for(const piece of after.board().flat()){
    if(!piece||piece.square===move.to||piece.type==='k')continue;
    const was=before.attackers(piece.square,move.color).length;
    const now=after.attackers(piece.square,move.color).length;
    if(piece.color!==move.color&&!was&&now)facts.push(`The ${names[piece.type]} on ${piece.square} comes under attack. How can it be defended?`);
    if(piece.color===move.color&&!was&&now)facts.push(`The ${names[piece.type]} on ${piece.square} gains protection. Check whether that defender is pinned.`);
    if(piece.color===move.color&&was&&!now&&after.isAttacked(piece.square,after.turn()))facts.push(`The ${names[piece.type]} on ${piece.square} loses its last defender and is attacked. Check the capture.`);
  }
  const extra=centre.filter(square=>after.attackers(square,move.color).length>before.attackers(square,move.color).length);
  if(extra.length)facts.push(`This adds central pressure on ${extra.join(', ')}. Which pawn breaks could change that?`);
  if(centre.includes(move.to))facts.push(`The ${names[move.promotion??move.piece]} occupies ${move.to} in the centre. How could the opponent challenge it?`);
  if(!facts.length)facts.push(`The ${names[move.piece]} leaves ${move.from} for ${move.to}. Check which lines open through ${move.from}.`);
  return {san:move.san,facts};
}

let pending=false;
export async function coach(fen:string,uci:string,ask:boolean,model=process.env.COACH_MODEL,host=process.env.COACH_HOST,send=fetch){
  const {san,facts}=moveClues(fen,uci);
  const local=host && (['localhost','ollama','127.0.0.1'].includes(host)||
    (isIPv4(host)&&/^(10|192[.]168|172[.](?:1[6-9]|2[0-9]|3[01]))[.]/.test(host)));
  const enabled=!!model&&!/cloud/i.test(model)&&!!local&&facts.length>1;
  const fallback={san,facts,enabled,selected:false};
  if(!enabled||!ask||pending)return fallback;
  pending=true;
  try{
    const result=await send('http://'+host+':11434/api/generate',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,stream:false,format:'json',options:{temperature:0,num_predict:32},
        prompt:'Choose one zero-based index for the most important blunder prevention clue. Return JSON with an integer index. '+JSON.stringify(facts)})
    });
    if(!result.ok)return fallback;
    const {index}=JSON.parse((await result.json() as {response:string}).response);
    if(!Number.isInteger(index)||index<0||index>=facts.length)return fallback;
    return {...fallback,selected:true,facts:[facts[index]!,...facts.filter((_,i)=>i!==index)]};
  }catch{return fallback;}finally{pending=false;}
}
