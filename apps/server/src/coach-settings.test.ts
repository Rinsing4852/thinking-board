import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {Database} from './db/database.js';
import {CoachSettings,compare,models,recommend} from './coach-settings.js';
import {advise} from './move-coach.js';
import {defaults} from '../../../packages/contracts/src/coach.js';

let database:Database,store:CoachSettings;
beforeEach(()=>{
  database=new Database(':memory:','migrations');
  store=new CoachSettings(database.connection,'first');
  vi.stubEnv('COACH_PROVIDER','ollama');
  vi.stubEnv('COACH_MODEL','gemma3:4b');
  vi.stubEnv('COACH_HOST','ollama');
  vi.stubEnv('COACH_TRIAL_MODELS','second:v1,cloud-model');
});
afterEach(()=>{database.close();vi.unstubAllEnvs();});

it('separates prompt history by player and area, refuses stale edits and allows restoration',()=>{
  expect(models()).toEqual(['gemma3:4b','second:v1']);
  const original=store.current('opening');
  const saved=store.save('opening',{...original,model:'second:v1',prompt:'Focus on the centre.'});
  expect(saved.areas.opening.history).toEqual([original]);
  expect(store.current('review').prompt).toBe(defaults.review);
  expect(new CoachSettings(database.connection,'other').current('opening')).toEqual(original);
  expect(()=>store.save('opening',original)).toThrow(/changed/);
  expect(()=>store.save('weekly',{...original,model:'remote'})).toThrow(/Unknown/);
  expect(store.save('opening',{...original,version:1}).areas.opening).toMatchObject({...original,version:2});
});
it('sends only requested choices and the saved instruction, caches results and replaces repeat ratings',async()=>{
  const send=vi.fn().mockImplementation(async()=>Response.json({response:'{"index":1}'}));
  const request=(ask=true)=>advise(store,'plan','private-case','private-name',['A','B'],ask,send);
  await request(false);
  expect(send).not.toHaveBeenCalled();
  const advice=await request();
  expect(advice.facts).toEqual(['B','A']);
  expect(await request()).toEqual(advice);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![1].body).toContain(defaults.plan);
  expect(send.mock.calls[0]![1].body).not.toContain('private');
  const ticket=advice.ticket!;
  store.rate(ticket,{score:5,baseline:4,critical:false});
  store.rate(ticket,{score:9,baseline:4,critical:false});
  expect(store.settings().areas.plan.reports[0]).toMatchObject({count:1,mean:9,gain:5});
  expect(()=>new CoachSettings(database.connection,'other').rate(ticket,{score:9,baseline:4,critical:false})).toThrow();
  store.save('plan',{...store.current('plan'),prompt:'Review the previous game.'});
  expect(store.settings().areas.plan.reports[0]!.count).toBe(0);
  await request();
  expect(send.mock.calls[1]![1].body).toContain('Review the previous game.');
  vi.stubEnv('COACH_HOST','');
  expect((await request()).enabled).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
});
it('updates the recommendation when the trial clears the threshold and withdraws it after a critical error',()=>{
 const group=store.group('weekly',defaults.weekly,'second:v1');
 for(let i=0;i<50;i++){
   const key=group+':'+i;
   store.cache(key,group,1);
   store.rate(key,{baseline:6,score:9,critical:false});
 }
 expect(store.settings().areas.weekly.recommendation).toBe('second:v1');
 expect(store.current('weekly').model).toBe('gemma3:4b');
 store.rate(group+':0',{baseline:6,score:9,critical:true});
 expect(store.settings().areas.weekly.recommendation).toBeNull();
});
it('requires a sample, a meaningful advantage and no critical errors',()=>{
  const report=(n:number,score:number,baseline:number,critical=false)=>compare(Array.from({length:n},()=>({score,baseline,critical})),'candidate');
  expect(recommend([report(49,10,3),report(50,7,3),report(50,8,8),report(51,10,1,true)])).toBeNull();
  expect(recommend([report(50,8,7)])).toBe('candidate');
});
