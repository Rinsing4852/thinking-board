// Disposable databases only. No changes to the learner's games, reports or queue.
import {isolatedBatch,longestFirst} from '../dist/apps/server/src/jobs/isolated-batch.js';
import {readFileSync} from 'node:fs';
import {SearchTrial,modes} from '../dist/apps/server/src/analysis/search-trial.js';
import {parsePgnText} from '../dist/apps/server/src/chess/pgn.js';
import {Chess} from 'chess.js';
import {UciEngine} from '../dist/apps/server/src/analysis/uci-engine.js';
import {assessMove,chances} from '../dist/apps/server/src/analysis/move-quality.js';
import assert from 'node:assert/strict';
import {loadConfig} from '../dist/apps/server/src/config.js';
import {Database} from '../dist/apps/server/src/db/database.js';
import {ImportService} from '../dist/apps/server/src/imports/import-service.js';
import {AnalysisService} from '../dist/apps/server/src/analysis/analysis-service.js';
import {GameOpeningCache} from '../dist/apps/server/src/analysis/game-opening-cache.js';
import {GameQualityService} from '../dist/apps/server/src/analysis/game-quality-service.js';
import {OpeningGameService} from '../dist/apps/server/src/openings/opening-game-service.js';

const config=loadConfig();
const experiment=process.argv.includes('--scores');
const fixtures=[
 ['Modern','1. e4 g6 2. d4 Bg7 3. Nc3 d6 4. Nf3 Nf6 5. Be2 O-O'],
 ['Pirc','1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. Nf3 Bg7 5. Be2 O-O'],
 ['Pirc Austrian','1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. f4 Bg7 5. Nf3 O-O'],
 ['Pirc Bg5','1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. Bg5 Bg7 5. Qd2 O-O'],
 ['Pirc dropped queen','1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. Nf3 Bg7 5. Qe2 O-O 6. Qb5 c6 7. Qd5 cxd5'],
 ['Mate','1. f3 e5 2. g4 Qh4#']
];
const matrix=process.argv.includes('--matrix');
const requested=process.argv.find(a=>a.startsWith('--mode='))?.slice(7);
if(requested)assert(matrix&&modes.slice(1).includes(requested),'Choose a trial mode: '+modes.slice(1).join(', '));
assert(!(matrix&&experiment),'Run score caching as a separate comparison');
const workers=Number(process.argv.find(x=>x.startsWith('--workers='))?.slice(10)??1);
assert([1,2,3,4].includes(workers)&& (workers===1||matrix&&!requested),'Use --matrix --workers=2, 3 or 4 alone');
const isolated=process.argv.includes('--isolated');
if(isolated)assert(workers>1&&config.stockfishThreads===1,'Use --matrix --isolated --workers=2, 3 or 4 and STOCKFISH_THREADS=1');
const path=process.argv.find(x=>x.startsWith('--pgn='))?.slice(6);
if(path){
 const name=process.env.BENCH_PLAYER?.trim().toLowerCase();
 assert(name,'Set BENCH_PLAYER for personal PGNs');
 const parsed=parsePgnText(readFileSync(path,'utf8'));
 assert(!parsed.errors.length,'PGN contains invalid games');
 fixtures.length=0;
 for(const g of parsed.games){
  const white=g.white.toLowerCase()===name,black=g.black.toLowerCase()===name;
  if(white===black||g.initialFen!==new Chess().fen()||g.result==='*')continue;
  const board=new Chess();
  for(const move of g.moves)board.move(move.uci);
  const label='Sample '+(fixtures.length+1);
  fixtures.push([label,board.pgn().split('\n').filter(l=>!l.startsWith('[')).join(' ').replace(/\s*\*$/,''),white?label:'Learner',g.result]);
 }
 assert(fixtures.length,'No eligible games found');
}
async function trial(cached,mode='control',batch=fixtures){
 const strategy=new SearchTrial(mode);
 const database=new Database(':memory:',config.migrationsDir),db=database.connection;
 const cache=cached&&experiment?new GameOpeningCache(db):undefined;
 const service=new AnalysisService(db,config,cache,cached||matrix,strategy),imports=new ImportService(db);
 const quality=new GameQualityService(db,config,new OpeningGameService(db));
 const games=[],names=new Map(),starts=new Map();
 try{
  for(const [name,line,owner,result="0-1"] of batch){
   const player=owner??(name==='Mate'||name.includes('queen')?name:'Learner');
   const saved=imports.import('[White "'+name+'"]\n[Black "Learner"]\n[Result "'+result+'"]\n\n'+line+' '+result,player);
   assert.equal(saved.imported,1,name);
   const id=db.prepare('SELECT id FROM games WHERE white_name=?').pluck().get(name);
   names.set(id,name);
   if(!isolated){
    const start=performance.now(),hits=cache?.hits??0;
    await service.analyzeGames([id],()=>{});
    record(id,start,hits);
   }
  }
  function record(id,start,hits){
   const name=names.get(id),ms=Math.round(performance.now()-start);
   const profile=db.prepare('SELECT profile_id FROM games WHERE id=?').pluck().get(id);
   const report=quality.report(id,profile,false);
   assert(report?.engine.startsWith('Stockfish ')&&!report.engine.includes('Fake'));
   const cards=db.prepare(`SELECT DISTINCT m.ply, json_extract(b.evidence_json,'$.exerciseKind') kind,a.move_uci
     FROM training_items i JOIN moves m ON m.id=i.source_move_id JOIN blunder_check_items b ON b.item_id=i.id
     JOIN acceptable_responses a ON a.item_id=i.id WHERE i.game_id=? AND i.active=1 ORDER BY 1,2,3`).all(id);
   games.push({name,ms,hits:(cache?.hits??0)-hits,report,cards});
   console.error(cached?'candidate':'reference',name,ms+'ms');
  }
  if(isolated){
    await isolatedBatch(cached?longestFirst(db,[...names.keys()]):[...names.keys()],cached?workers:1,id=>{
      starts.set(id,performance.now());
      return service.analyzeIsolated(id);
    },id=>record(id,starts.get(id),0),()=>true,(_,error)=>{throw error});
    const order=new Map(fixtures.map(([name],i)=>[name,i]));
    games.sort((a,b)=>order.get(a.name)-order.get(b.name));
  }
  games.timings=strategy.timings;
  return games;
 }finally{await service.close();database.close();}
}
// Independently recheck changed grades with game history and a fresh engine.
// Diagnostic only. This finite reference cannot certify an objective grade.
async function deeper(index,ply){
 const engine=new UciEngine(config.stockfishBinary,1,config.stockfishHashMb);
 const game=new Chess();game.loadPgn(fixtures[index][1]);
 const moves=game.history({verbose:true}).map(m=>m.lan);
 const board=new Chess(),history={initialFen:board.fen(),moves:moves.slice(0,ply-1)};
 for(const m of history.moves)board.move(m);
 const uci=moves[ply-1],color=board.turn()==='w'?'white':'black';
 const search=(roots=[])=>engine.analyze(board.fen(),24,roots.length?1:3,roots,undefined,8_000_000,history);
 try{
  const main=await search();
  const played=main.lines.find(l=>l.moveUci===uci)??(await search([uci])).lines[0];
  const best=chances(played,color)>chances(main.lines[0],color)?played:main.lines[0];
  return {depth:Math.min(main.lines[0].depth,played.depth),grade:assessMove(best,played,color,best.moveUci===uci).grade};
 }finally{await engine.close();}
}
// Each lane owns its engine and scratch database. Compare wall time, never
// the sum of concurrent search durations. Keep the serial warm-engine control.
async function parallel(){
 // Each independent worker takes the next longest available game.
 const pending=[...fixtures].sort((a,b)=>b[1].length-a[1].length);
 function* dequeue(){while(pending.length)yield pending.shift();}
 const batches=await Promise.all(Array.from({length:Math.min(workers,fixtures.length)},()=>trial(true,'control',dequeue())));
 const byName=new Map(batches.flat().map(g=>[g.name,g]));
 const ordered=fixtures.map(([name])=>byName.get(name));
 ordered.timings={};
 for(const batch of batches)for(const [key,value] of Object.entries(batch.timings)){
   const stage=ordered.timings[key]??={calls:0,ms:0};
   stage.calls+=value.calls;stage.ms+=value.ms;
 }
 return ordered;
}
// Laptop sleep or a blocked event loop can make either run appear faster.
let lastTick=performance.now(),largestGap=0;
function sampleClock(){
 const t=performance.now();
 largestGap=Math.max(largestGap,t-lastTick);
 lastTick=t;
}
const clock=setInterval(sampleClock,250);
clock.unref();
const start=performance.now();
const baseline=await trial(false);
const wallMs=Math.round(performance.now()-start);
const results=[];
for(const mode of workers>1?[isolated?'isolated':'parallel']:requested?[requested]:matrix?modes.slice(1):['control']){
const began=performance.now();
const candidate=isolated?await trial(true):workers>1?await parallel():await trial(true,mode);
const candidateWallMs=Math.round(performance.now()-began);
const serious=g=>['blunder','mistake'].includes(g);
const rows=baseline.map((b,i)=>{
 const c=candidate[i];
 assert.equal(c.report.cohort,b.report.cohort);
 assert.equal(c.report.moves.length,b.report.moves.length);
 const changes=b.report.moves.filter((m,j)=>m.grade!==c.report.moves[j].grade);
 return {game:b.name,referenceMs:b.ms,candidateMs:c.ms,hits:c.hits,plies:b.report.moves.length,
  differences:changes.map(m=>({ply:m.ply,move:m.san,original:m.grade,candidate:c.report.moves[m.ply-1].grade})),changedGrades:changes.length,seriousDifferences:changes.filter(m=>serious(m.grade)||serious(c.report.moves[m.ply-1].grade)).length,
  identicalReport:JSON.stringify(b.report.moves)===JSON.stringify(c.report.moves),
    learnerDelta:Math.abs(b.report[b.report.playerColor].accuracy-c.report[b.report.playerColor].accuracy),
  learnerChanges:changes.filter(m=>m.color===b.report.playerColor).length,
  changedCards:JSON.stringify(b.cards)!==JSON.stringify(c.cards),
  lostAnswers:b.cards.filter(card=>!c.cards.some(other=>JSON.stringify(card)===JSON.stringify(other))),
  addedAnswers:c.cards.filter(card=>!b.cards.some(other=>JSON.stringify(card)===JSON.stringify(other))),tacticalAnswers:b.cards.length,
  accuracyDelta:Math.max(...['white','black'].map(side=>Math.abs(b.report[side].accuracy-c.report[side].accuracy)))};
});
if(!matrix||process.argv.includes("--adjudicate"))for(const [index,row] of rows.entries()){
 for(const change of row.differences){
   change.reference=await deeper(index,change.ply);
   console.error(row.game,JSON.stringify(change));
 }
}
const sum=k=>rows.reduce((n,r)=>n+r[k],0);
sampleClock();
const timingValid=largestGap<3000;
const savedPercent=timingValid?Math.round(1000*(1-(workers>1?candidateWallMs/wallMs:sum('candidateMs')/sum('referenceMs'))))/10:null;
const qualityPassed=sum('tacticalAnswers')>0&&rows.every(r=>((matrix&&!isolated)||experiment||r.identicalReport)&&!r.changedGrades&&!r.changedCards&&r.accuracyDelta<=0.5);
const passed=timingValid&&qualityPassed&&(!experiment||sum('hits')>0)&&(matrix?savedPercent>=50:savedPercent>0);
results.push({timingValid,largestGapMs:Math.round(largestGap),candidateWallMs,mode:matrix?mode:experiment?'experimental score cache':'board reuse',timings:candidate.timings,rows,savedPercent,qualityPassed,passed});
console.error(mode,{savedPercent,changed:sum('changedGrades'),learner:sum('learnerChanges'),serious:sum('seriousDifferences'),cards:rows.filter(r=>r.changedCards).length});
}
console.log(JSON.stringify({engine:baseline[0].report.engine,depth:config.stockfishDepth,pv:config.stockfishMultiPv,
 threads:config.stockfishThreads,hashMb:config.stockfishHashMb,workers,wallMs,baseline:baseline.timings,results},null,2));
if(results.some(r=>!r.passed))process.exitCode=1;
