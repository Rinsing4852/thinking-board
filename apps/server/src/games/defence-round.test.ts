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
