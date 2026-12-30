import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Database} from './db/database.js';
import {CoachSettings,models} from './coach-settings.js';
import {advise} from './move-coach.js';

let db:Database,store:CoachSettings;
beforeEach(()=>{
  db=new Database(':memory:','migrations');
  store=new CoachSettings(db.connection,'one');
  vi.stubEnv('COACH_PROVIDER','openai');
  vi.stubEnv('OPENAI_API_KEY','mock-key');
  vi.stubEnv('OPENAI_MODEL',undefined);
  vi.stubEnv('OPENAI_MONTHLY_REQUEST_LIMIT',undefined);
});
afterEach(()=>{db.close();vi.unstubAllEnvs();vi.useRealTimers();});

async function ask(player:CoachSettings,send:typeof fetch){
  const args:[CoachSettings,'weekly',string,string,string[]]=[player,'weekly','case','title',['A','B']];
  const preview=await advise(...args,false,send);
  return advise(...args,true,send,preview.cloud?.confirmation);
}

it('does not send with credentials alone, missing keys, invalid limits or a disabled area',async()=>{
  const send=vi.fn();
  vi.stubEnv('COACH_PROVIDER','off');
  await ask(store,send);
  vi.stubEnv('COACH_PROVIDER','openai');vi.stubEnv('OPENAI_API_KEY','');
  expect(models()).toEqual([]);
  await ask(store,send);
  vi.stubEnv('OPENAI_API_KEY','mock-key');
  vi.stubEnv('OPENAI_MONTHLY_REQUEST_LIMIT','invalid');
  await ask(store,send);
  vi.stubEnv('OPENAI_MONTHLY_REQUEST_LIMIT','0');
  await ask(store,send);
  vi.stubEnv('OPENAI_MONTHLY_REQUEST_LIMIT','50');
  store.save('weekly',{...store.current('weekly'),model:''});
  await ask(store,send);
  expect(send).not.toHaveBeenCalled();
});

it.each([
  {status:'incomplete',output:[]},
  {status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'private'}]}]},
  {status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"index":2}'}]}]},
  {status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"index":1,"text":"private"}'}]}]},
])('retains normal advice on invalid or incomplete output %#',async data=>{
  const result=await ask(store,vi.fn().mockResolvedValue(Response.json(data)));
  expect(result).toMatchObject({selected:false,facts:['A','B']});
  expect(JSON.stringify(result)).not.toContain('private');
  expect(store.usage()?.used).toBe(1);
});

it('counts failed attempts across players and rolls over at UTC month boundaries',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
  vi.stubEnv('OPENAI_MONTHLY_REQUEST_LIMIT','1');
  const send=vi.fn().mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(new Response('private',{status:401}));
  expect((await ask(store,send)).notice).toContain('No automatic retry');
  const other=new CoachSettings(db.connection,'two');
  expect((await ask(other,send)).notice).toContain('limit');
  expect(send).toHaveBeenCalledTimes(1);
  vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  expect((await ask(other,send)).notice).toContain('API key');
  expect(send).toHaveBeenCalledTimes(2);
});
