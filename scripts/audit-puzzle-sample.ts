// Offline feasibility check only. No imports, network requests or learner scores.
import {createReadStream,statSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {Chess} from 'chess.js';
import {positionKey} from '../apps/server/src/training/practice-diversity.js';

export function auditPuzzle(row:string,seen:Set<string>){
  const fields=row.split(',');
  const [id,fen,line,rating,,,,themes]=fields;
  if(fields.length!==10||!id||!fen||!line||!rating||!/^\d+$/.test(rating)||!themes)return 'invalid';
  if(!themes.split(' ').includes('mateIn1'))return 'other';
  const moves=line.split(' ');
  if(moves.length!==2||moves.some(move=>!/^([a-h][1-8]){2}[qrbn]?$/.test(move)))return 'invalid';
  try{
    const board=new Chess(fen);
    if(board.isGameOver())return 'invalid';
    const setup=board.move(moves[0]!);
    if(setup.lan!==moves[0]||board.isGameOver())return 'invalid';
    const key=positionKey(board.fen());
    const side:'white'|'black'=board.turn()==='w'?'white':'black';
    const mates=board.moves({verbose:true}).filter(move=>move.san.endsWith('#'));
    if(!mates.some(move=>move.lan===moves[1]))return 'invalid';
    if(seen.has(key))return 'duplicate';
    seen.add(key);
    return {id,side,rating:Number(rating),alternatives:mates.length-1};
  }catch{return 'invalid';}
}

if(process.argv[1]?.endsWith('/audit-puzzle-sample.ts')){
  const file=process.argv[2];
  if(!file||statSync(file).size>5*1024*1024)throw Error('Supply a local Lichess puzzle CSV sample up to 5 MiB.');
  const rows=createInterface({input:createReadStream(file),crlfDelay:Infinity});
  const seen=new Set<string>();
  const counts={checked:0,other:0,duplicate:0,invalid:0,white:0,black:0,withAlternatives:0};
  for await(const row of rows){
    if(row.startsWith('PuzzleId,'))continue;
    if(counts.checked>=5000)break;
    counts.checked++;
    const result=auditPuzzle(row,seen);
    if(typeof result==='string')counts[result]++;
    else {counts[result.side]++;if(result.alternatives)counts.withAlternatives++;}
  }
  console.log(JSON.stringify({source:'Lichess puzzle database',scope:'Mate in one sample only',...counts}));
}
