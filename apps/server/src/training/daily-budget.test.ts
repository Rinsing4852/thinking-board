import {expect,it} from 'vitest';
import {allocateTime} from './daily-budget.js';

it('gives focused game decisions priority, reallocates empty blocks and respects the budget',()=>{
  const pace={game:150,opening:45};
  for(const minutes of [15,30,45,60]){
    const focused=allocateTime(minutes,pace,50,50,true);
    expect(focused.estimate).toBeLessThanOrEqual(minutes);
    expect(focused.thinkingCount).toBeGreaterThanOrEqual(allocateTime(minutes,pace,50,50,false).thinkingCount);
    expect(allocateTime(minutes,pace,50,0,true).thinkingCount).toBe(Math.floor(minutes*60/150));
    expect(allocateTime(minutes,pace,0,50,false).openingCount).toBe(Math.min(50,Math.floor(minutes*60/45)));
  }
  expect(allocateTime(15,pace,50,50,true).thinkingCount).toBeGreaterThan(allocateTime(15,{...pace,game:220},50,50,true).thinkingCount);
});
