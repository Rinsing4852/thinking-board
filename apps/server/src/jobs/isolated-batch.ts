import type {SqliteDatabase} from '../db/database.js';
import {VerificationDepthError} from '../analysis/verify-move.js';

// One fresh engine per game keeps earlier games and lane order out of the search.
// All SQLite transactions stay synchronous on the main event loop.
export async function isolatedBatch(
  ids: readonly string[], workers:number,
  analyze:(id:string)=>Promise<number>, complete:(id:string)=>void,
  keepGoing:()=>boolean, defer:(id:string,error:VerificationDepthError)=>void,
){
  if(!Number.isInteger(workers)||workers<1||workers>4)throw new Error('Invalid analysis worker count');
  if(new Set(ids).size!==ids.length)throw new Error('Duplicate analysis game');
  let next=0, analyzed=0, items=0, stopped=false;
  const errors:unknown[]=[];
  async function lane(){
    try{
      while(!stopped&&next<ids.length){
        if(!keepGoing()){stopped=true;return;}
        const id=ids[next++]!;
        try{const count=await analyze(id);items+=count;}
        catch(error){
          if(!(error instanceof VerificationDepthError))throw error;
          defer(id,error);
          continue;
        }
        complete(id);
        analyzed++;
      }
    }catch(error){
      // Drain already-started games before releasing the queue or closing SQLite.
      stopped=true;
      errors.push(error);
    }
  }
  await Promise.all(Array.from({length:Math.min(ids.length,workers)},lane));
  if(errors.length)throw errors[0];
  return {analyzed,items};
}

// A long final game can otherwise leave the other engines idle. Preserve
// selection order for equal lengths and never move a completed checkpoint.
export function longestFirst(db:SqliteDatabase,ids:readonly string[]):string[]{
  const count=db.prepare("SELECT COUNT(*) FROM moves WHERE game_id=?").pluck();
  const lengths=new Map(ids.map(id=>[id,Number(count.get(id))]));
  return [...ids].sort((a,b)=>lengths.get(b)!-lengths.get(a)!);
}
