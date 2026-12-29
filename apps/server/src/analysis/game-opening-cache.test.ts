import {it,expect,vi} from 'vitest';
import {Chess} from 'chess.js';
import Database from 'better-sqlite3';
import {GameOpeningCache} from './game-opening-cache.js';
import {loadConfig} from '../config.js';

function setup(capacity=8){
 const db=new Database(':memory:');
 const cache=new GameOpeningCache(db,capacity);
 const config={...loadConfig(),stockfishMultiPv:1,stockfishDepth:14};
 const engine=vi.fn(async()=>({depth:14,lines:[{depth:14,rank:1,moveUci:'e2e4',moveSan:'e4',
    pvUci:['e2e4'],pvSan:['e4'],centipawnsWhite:10,mateInWhite:null}]}));
 function run(moves:string[],name='SF18',depth=14,drawClaimed=false,store=cache){
   const board=new Chess(),initialFen=board.fen();
   for(const move of moves)board.move(move);
   return store.lookup({...config,stockfishDepth:depth},name,board.fen(),{initialFen,moves,drawClaimed},engine);
 }
 return {db,cache,run,engine};
}
it('learns shared Pirc prefixes while separating move order, engine, depth and draws',async()=>{
 const {run,engine,db}=setup();
 const pirc=['e2e4','d7d6','d2d4','g8f6','b1c3','g7g6'];
 const modern=['e2e4','g7g6','d2d4','d7d6','b1c3','g8f6'];
 await run(pirc);await run(pirc,'SF18',14,false,new GameOpeningCache(db));
 expect(engine).toHaveBeenCalledTimes(1);
 await run([...pirc,'f2f4']);await run([...pirc,'g1f3']);await run(modern);
 await run(pirc,'SF19');await run(pirc,'SF18',15);await run(pirc,'SF18',14,true);
 expect(engine).toHaveBeenCalledTimes(7);
 db.close();
});
it('retains recently played branches, ignores damaged records and never reuses shallow results',async()=>{
 const {run,engine,db}=setup(2);
 const e4=['e2e4'],d4=['d2d4'];
 await run(e4);await run(d4);await run(e4);await run(['c2c4']);await run(e4);await run(d4);
 expect(engine).toHaveBeenCalledTimes(4);
 db.exec("UPDATE game_opening_searches SET result='invalid'");
 await run(d4);await run([],undefined,18);await run([],undefined,18);
 expect(engine).toHaveBeenCalledTimes(7);
 expect(db.prepare('SELECT count(*) FROM game_opening_searches').pluck().get()).toBe(2);
 db.close();
});
