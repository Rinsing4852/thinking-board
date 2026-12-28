import {expect,it} from 'vitest';
import {skillStage} from './skill-stage.js';

it('requires real game evidence and recognises returning weaknesses',()=>{
 const clear=(n:number)=>Array<boolean>(n).fill(false);
 const baseline=[true,true,true,...clear(7)];
 expect(skillStage(false,baseline,clear(100))).toBe('Identified');
 expect(skillStage(true,baseline,[])).toBe('Training');
 expect(skillStage(true,baseline,clear(9))).toBe('Training');
 expect(skillStage(true,baseline,[...clear(9),true])).toBe('Improving');
 expect(skillStage(true,baseline,clear(10))).toBe('Under control');
 expect(skillStage(true,baseline,clear(20))).toBe('Maintenance');
 expect(skillStage(true,baseline,[...clear(20),true])).toBe('Recurring');
 expect(skillStage(true,baseline,[...clear(20),true,...clear(10)])).toBe('Under control');
 expect(skillStage(true,baseline,clear(25),true)).toBe('Training');
});
