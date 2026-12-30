import {rankWithOpenAI} from './openai-coach.js';
import {CoachSettings,hash,localHost,models} from './coach-settings.js';
import {defaults,type Area,type Advice} from '../../../packages/contracts/src/coach.js';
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

const play=(board:Chess,uci:string)=>board.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci.slice(4)||'q'});

/** Only compare legal moves from the exact same position. A possible capture
 * is a warning to calculate, not evidence of a net material gain. */
export function reviewClues(fen:string,uci:string,played:string,previous?:{fen:string;uci:string}){
  const answer=moveClues(fen,uci);
  if(uci===played)return answer;
  const game=new Chess(fen),alternative=new Chess(fen);
  const actual=play(game,played),better=play(alternative,uci);
  const clues:string[]=[];
  if(better.captured&&better.captured!=='p'&&!better.isEnPassant()){
    if(previous){
      const before=new Chess(previous.fen);
      const attacked=before.attackers(better.to,better.color).includes(better.from);
      const last=play(before,previous.uci);
      if(before.fen()===actual.before&&!attacked&&last.to!==better.to&&
         before.attackers(better.to,better.color).includes(better.from)){
        clues.push(`After ${last.san}, your ${names[better.piece]} on ${better.from} could attack the ${names[better.captured]} on ${better.to}. Check the line through ${last.from} before continuing your plan.`);
      }
    }
    clues.push(`Compare ${actual.san} with ${better.san}, which takes the ${names[better.captured]} on ${better.to}. Check the reply before counting material.`);
  }
  const replies=game.moves({verbose:true});
  const safer=alternative.moves({verbose:true});
  const mate=replies.find(r=>r.san.endsWith('#'));
  if(mate&&!safer.some(r=>r.san.endsWith('#'))){
    clues.unshift(`After ${actual.san}, ${mate.san} is checkmate. After ${better.san}, there is no mate in one. Check the king’s escape squares before moving.`);
  }else{
    const capture=replies.find(r=>r.captured&&['q','r','b','n'].includes(r.captured)&&
      !game.isAttacked(r.to,actual.color)&&!safer.some(s=>s.to===r.to&&s.captured));
    if(capture?.captured)clues.push(`After ${actual.san}, ${capture.san} can take your undefended ${names[capture.captured]} on ${capture.to}. Check for compensation before judging the exchange.`);
  }
  return {...answer,facts:[...clues,...answer.facts]};
}

let pending=false;
export async function coach(fen:string,uci:string,ask:boolean,model=process.env.COACH_MODEL,host=process.env.COACH_HOST,send=fetch){
  const {san,facts}=moveClues(fen,uci);
  return pickClue(san,facts,ask,model,host,send,defaults.review);
}

async function pickClue(san:string,facts:string[],ask:boolean,model:string|undefined,host:string|undefined,send:typeof fetch,prompt:string):Promise<Advice>{
  const enabled=!!model&&!/cloud/i.test(model)&&localHost(host)&&facts.length>1;
  const fallback={san,facts,enabled,selected:false};
  if(!enabled||!ask||pending)return fallback;
  pending=true;
  try{
    const result=await send('http://'+host+':11434/api/generate',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,stream:false,format:'json',options:{temperature:0,num_predict:32},
        prompt:JSON.stringify({preference:prompt,choices:facts,task:'Select one existing choice. Return only JSON with a zero-based integer index.'})})
    });
    if(!result.ok)return fallback;
    const {index}=JSON.parse((await result.json() as {response:string}).response);
    if(!Number.isInteger(index)||index<0||index>=facts.length)return fallback;
    return {...fallback,selected:true,facts:[facts[index]!,...facts.filter((_,i)=>i!==index)]};
  }catch{return fallback;}finally{pending=false;}
}

export async function advise(store:CoachSettings,area:Area,caseId:string,san:string,facts:string[],ask:boolean,send=fetch,confirmation?:string):Promise<Advice>{
  const {model,prompt}=store.current(area);
  const enabled=models().includes(model)&&facts.length>1;
  const fallback={facts,san,enabled,selected:false};
  if(!enabled)return fallback;
  const group=store.group(area,prompt,model);
  const ticket=group+':'+hash([caseId,facts]);
  let index=store.trial(ticket)?.index;
  const usage=store.usage();
  if(usage){
    const cloud={confirmation:store.confirmation(ticket),prompt,cached:index!==undefined,remaining:Math.max(0,usage.limit-usage.used)};
    const preview={...fallback,model,cloud};
    if(!ask)return preview;
    if(confirmation!==cloud.confirmation)return {...preview,notice:'Advice changed. Review the new choices before requesting OpenAI.'};
    if(index===undefined){
      if(pending)return {...preview,notice:'Another request is running. No new request was sent.'};
      if(!store.reserve(model))return {...preview,notice:'Monthly OpenAI request limit reached.'};
      pending=true;
      try{
        const choice=await rankWithOpenAI(model,prompt,facts,send);
        if(typeof choice==='string')return {...preview,notice:choice,cloud:{...cloud,remaining:Math.max(0,cloud.remaining-1)}};
        index=choice;
        store.cache(ticket,group,index);
      }finally{pending=false;}
    }
  }else if(!ask)return fallback;
  if(index===undefined){
    const result=await pickClue(san,facts,true,model,process.env.COACH_HOST,send,prompt);
    if(!result.selected)return fallback;
    index=facts.indexOf(result.facts[0]!);
    store.cache(ticket,group,index);
  }
  return {san,enabled,selected:true,baseline:facts[0]!,ticket,model,
    facts:[facts[index]!,...facts.filter((_,i)=>i!==index)]};
}
