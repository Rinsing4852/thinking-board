import {it,expect} from 'vitest';
import {Chess} from 'chess.js';
import {opponentContinuationLabel as label} from '../../../../packages/contracts/src/tactical-lessons.js';
import {explainLine} from './decision-lines.js';

function example(moves:string){
 const board=new Chess(),fen=board.fen();
 const steps=moves.split(' ').map(san=>({uci:board.move(san).lan,san,fen:board.fen()}));
 return explainLine(fen,{label,steps},[]);
}
it('only calls out material that stays lost and avoids attributing an actual game loss',()=>{
 expect(example('e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6').outcome).toBeUndefined();
 expect(example('e4 e5 Qh5 Nf6 Qxe5+ Be7 Qxe7+').outcome).toBeUndefined();
 const loss=example('e4 e5 Qh5 Nf6 Qg5 Nxe4 Qxe5+ Be7 Qxe7+ Qxe7 d3 Nc3 Be3');
 expect(loss.outcome?.text).toContain('worse');
 expect(loss.outcome!.step).toBe(9);
 expect(example('f3 e5 g4 Qh4#').outcome).toMatchObject({step:3,text:expect.stringContaining('checkmated')});
});
