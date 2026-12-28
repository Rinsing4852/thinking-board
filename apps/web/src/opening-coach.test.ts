import {it,expect} from 'vitest';
import {Chess} from 'chess.js';
import {moveFacts,studyPlan} from './opening-coach';
import type {OpeningStudyReplay} from '../../../packages/contracts/src/api';
it('grounds the Ruy Lopez explanation in the board without claiming a win',()=>{
  const board=new Chess();
  for(const move of ['e4','e5','Nf3','Nc6'])board.move(move);
  expect(moveFacts(board.fen(),'f1b5')).toContain('knight on c6');
  expect(moveFacts(new Chess().fen(),'f1b5')).toBeNull();
});
it('uses a central push from the matching continuation on the selected side',()=>{
  const board=new Chess(),initialFen=board.fen();
  const moves=['e4','g6','d4','Bg7','Nc3','d5'].map((san,index)=>{
    const m=board.move(san);
    return {san,ply:index+1,moveNumber:Math.floor(index/2)+1,uci:m.lan,moverColor:m.color==='w'?'white':'black',fenAfter:board.fen()};
  });
  const replay={initialFen,moves,game:{matchPly:4}} as OpeningStudyReplay;
  expect(studyPlan(replay,'black')).toMatchObject({ply:6,move:'3…d5'});
  expect(studyPlan(replay,'white')).toBeNull();
});
