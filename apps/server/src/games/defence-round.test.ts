import {it,expect} from 'vitest';
import type {OpeningAnalysisLine} from '../../../../packages/contracts/src/api.js';
import {assessDefence} from './defence-round.js';

function score(value:number,kind:'centipawns'|'mate'='centipawns',depth=14):OpeningAnalysisLine{
  return {moveSan:'e4',moveUci:'e2e4',rank:1,pvSan:[],depth,score:{value,kind,perspective:'side_to_move'}};
}
it('uses the opponent perspective and refuses to overclaim on unstable searches',()=>{
  expect(assessDefence(score(40),score(-140),score(145),150).verdict).toBe('missed');
  expect(assessDefence(score(40),score(25),score(-25),150).verdict).toBe('holding');
  expect(assessDefence(score(40),score(-140),score(-140),150).verdict).toBe('uncertain');
  expect(assessDefence(score(40),score(-140),score(145,'centipawns',7),150).verdict).toBe('uncertain');
  expect(assessDefence(score(-3,'mate'),score(-2,'mate'),score(2,'mate'),150).verdict).toBe('uncertain');
  expect(assessDefence(score(0),score(-2,'mate'),score(2,'mate'),150).verdict).toBe('missed');
});

import {Database} from '../db/database.js';
import {ImportService} from '../imports/import-service.js';
import {Chess} from 'chess.js';
import {historicalReply} from './defence-round.js';

it('matches legal opponent replies within one profile ignoring clocks only',()=>{
  const database=new Database(':memory:','migrations');
  try{
    const db=database.connection;
    const importer=new ImportService(db);
    const game=(name:string,reply:string)=>importer.import(`[White "Learner"]\n[Black "${name}"]\n[Result "*"]\n\n1. e4 ${reply} *`,'Learner');
    const profile=game('One','c5').profileId!;
    game('Two','e5');game('Three','e5');
    const board=new Chess();board.move('e4');
    expect(historicalReply(db,profile,new Chess(board.fen().replace(/ 0 1$/,' 2 7')))).toEqual({uci:'e7e5',games:2});
    expect(historicalReply(db,'another',board)).toBeUndefined();
    expect(historicalReply(db,profile,new Chess(board.fen().replace('KQkq','KQ')))).toBeUndefined();
    expect(historicalReply(db,profile,new Chess())).toBeUndefined();
  }finally{database.close();}
});
