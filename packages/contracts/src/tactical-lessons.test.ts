import {expect,it} from 'vitest';
import {tacticalLesson} from './tactical-lessons.js';
it('keeps attacking and defensive warnings distinct and makes no diagnosis for unknown evidence',()=>{
 expect(tacticalLesson('fork',false)?.warning).toContain('you can attack two valuable targets');
 expect(tacticalLesson('fork',true)?.warning).toContain('the opponent can attack two valuable targets');
 expect(tacticalLesson('fork',true)?.habit).toContain('whether both targets can be saved');
 expect(tacticalLesson('material threat',false)?.habit).toContain('whether you gain material');
 expect(tacticalLesson('material threat',true)?.habit).toContain('your opponent’s forcing replies');
 expect(tacticalLesson('missed mate',false)?.habit).toContain('every legal defence');
 expect(tacticalLesson('mating threat',true)?.habit).toContain('escape squares');
 expect(tacticalLesson('unclassified decision',false)).toBeNull();
});
