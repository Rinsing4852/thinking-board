import { assessMove, chances, type MoveGrade } from "./move-quality.js";
import type { EngineAnalysis, EngineLine, EngineScore, EngineHistory, UciEngine } from "./uci-engine.js";

// Frozen by chances-v3: changes to this policy require a new method version.
export const VERIFICATION_NODES = 2_000_000;
export const verificationDepth = (base:number) => Math.max(base,Math.min(24,base+4));
export function verificationReason(best:EngineScore,played:EngineScore,after:EngineScore|undefined,color:"white"|"black"):string|null {
  const loss=assessMove(best,played,color,false).loss;
  if(best.mateInWhite!==null||played.mateInWhite!==null)return "mate";
  if(loss>=4)return "possible-error";
  if(chances(played,color)>chances(best,color)+1)return "search-disagreement";
  if(after&&Math.abs(chances(played,color)-chances(after,color))>=3)return "search-disagreement";
  return null;
}
export class VerificationDepthError extends Error {
  constructor(readonly details:{ply:number|null;minimum:number;target:number;reached:number;nodes:number;search:string}){
    super("Verification search did not reach the original depth");
  }
}

export async function verifyMove(engine:Pick<UciEngine,"analyze">,fen:string,moveUci:string,baseDepth:number,multiPv:number,history?:EngineHistory) {
  const depth=verificationDepth(baseDepth);
  // Retry only a shallow search, once, with the same bounds and warm engine cache.
  // Never substitute the baseline evaluation or mix lines across iterations.
  const search=async(pv:number,moves:string[])=>{
    const run=()=>engine.analyze(fen,depth,pv,moves,undefined,VERIFICATION_NODES,history);
    let result=await run();
    if(result.lines.some(line=>line.depth<baseDepth))result=await run();
    if(result.lines.some(line=>line.depth<baseDepth))throw new VerificationDepthError({
      ply:history?history.moves.length+1:null,minimum:baseDepth,target:depth,
      reached:Math.min(...result.lines.map(line=>line.depth)),nodes:VERIFICATION_NODES,
      search:moves.length?'played move':'candidates'
    });
    return result;
  };
  const analysis=await search(multiPv,[]);
  let best=analysis.lines[0];
  if(!best)throw new Error("No verification line");
  let played=analysis.lines.find(line=>line.moveUci===moveUci);
  if(!played)played=(await search(1,[moveUci])).lines[0];
  if(!played||played.moveUci!==moveUci)throw new Error("Missing played move in verification search");
  // A restricted search can discover that the played move is stronger than the
  // unrestricted result. Never publish a worse alternative as the best move.
  const color=fen.split(" ")[1]==="w"?"white":"black";
  if(chances(played,color)>chances(best,color))best=played;
  const lines=[best,...analysis.lines.filter(line=>line.moveUci!==best.moveUci)]
    .map((line,rank):EngineLine=>({...line,rank:rank+1}));
  return {analysis:{depth:Math.min(best.depth,played.depth),lines} satisfies EngineAnalysis,played,best};
}
export type VerificationEvidence = {reason:string;initialGrade:MoveGrade;depth:number};
