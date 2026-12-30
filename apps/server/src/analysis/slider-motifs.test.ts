import {expect,it} from 'vitest';
import {tacticalMotif} from './tactical-motif.js';
import {tacticalLesson} from '../../../../packages/contracts/src/tactical-lessons.js';

it.each([
 ['skewer','4q3/8/4k3/8/8/8/8/R6K w - - 0 1','a1e1 e6d6 e1e8'],
 ['absolute pin','4k3/8/4q3/8/8/8/8/R6K w - - 0 1','a1e1 e8d8 e1e6'],
 ['discovered attack','k3q3/8/8/8/8/8/4B3/4R2K w - - 0 1','e2f3 a8b8 e1e8'],
 ['material threat','k3q3/8/8/8/8/8/5B2/4R2K w - - 0 1','f2g3 a8a7 e1e8']
])('recognises %s only with a supporting capture',(pattern,fen,line)=>{
 const pvUci=line.split(' '),root={uci:pvUci[0]!};
 expect(tacticalMotif(fen,root,{kind:'material',gainPawns:9,pvUci})).toBe(pattern);
 expect(tacticalLesson(pattern,true)?.habit).toBeTruthy();
 expect(tacticalMotif(fen,root,{kind:'material',gainPawns:9,pvUci:pvUci.slice(0,2)})).toBe('material threat');
});
