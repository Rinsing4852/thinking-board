import {expect,test,type Page} from '@playwright/test';
test.use({baseURL:'http://127.0.0.1:8192'});
async function ownGames(page:Page,label:string){
 const name=`Quality ${label}`;
 await page.request.post('/api/v1/openings/imports/pgn',{data:{name:`Preparation ${label}`,learnerColor:'white',ownershipConfirmed:true,pgn:'1. e4 e5 2. Nf3 Nc6 *'}});
 const pgn=['f3','a3','h3','b3','g3'].map((move,i)=>`[White "${name}"]\n[Black "Quality opponent ${i}"]\n[Date "2026.10.${20+i}"]\n[Result "1-0"]\n\n1. ${move} e5 1-0`).join('\n\n');
 const saved=await(await page.request.post('/api/v1/imports/pgn',{data:{playerName:name,pgn}})).json();
 await page.request.post(`/api/v1/profiles/${saved.profileId}/activate`);
 return (await(await page.request.get('/api/v1/games')).json()).games;
}
test('[G1_UI] separates library and focused board and restores search on Back and reload',async({page},info)=>{
 const games=await ownGames(page,`navigation ${info.project.name}`);
 await page.goto('/#games');await expect(page.getByRole('grid',{name:'Game replay board',exact:true})).toBeHidden();
 await page.getByLabel('Find a game',{exact:true}).fill('Quality opponent 3');
 await page.getByRole('button',{name:'Quality opponent 3',exact:true}).click();
 await expect(page.getByRole('grid',{name:'Game replay board',exact:true})).toHaveCount(1);
 await expect(page.getByLabel('Find a game',{exact:true})).toBeHidden();
 await expect(page.getByRole('region',{name:'Opening follow-ups across games',exact:true})).toBeHidden();
 expect(await(await page.request.get('/api/v1/jobs/active')).json()).toBeNull();
 await page.getByRole('button',{name:'Back to games',exact:true}).click();
 await expect(page.getByLabel('Find a game',{exact:true})).toHaveValue('Quality opponent 3');
 await page.goBack();await expect(page.getByRole('grid',{name:'Game replay board',exact:true})).toBeVisible();
 await page.reload();await expect(page.getByRole('grid',{name:'Game replay board',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:info.outputPath('focused-game.png'),fullPage:true});
 expect(games.length).toBe(5);
});
test('[G1_PATTERNS] bounds pattern rows and expands one pattern without losing the complete inbox',async({page},info)=>{
 await ownGames(page,`patterns ${info.project.name}`);await page.goto('/#games?view=patterns');
 const inbox=page.getByRole('region',{name:'Opening follow-ups across games',exact:true});
 await expect(inbox.locator('.opening-inbox-item')).toHaveCount(3);
 await inbox.getByText('Where you left your lines').click();
 await expect(inbox.getByText('5/5',{exact:true})).toBeVisible();
 await expect(inbox.getByRole('button',{name:'See example'})).toBeVisible();
 await inbox.getByText('Where you left your lines').click();
 await expect(page.getByRole('grid',{name:'Game replay board',exact:true})).toBeHidden();
 await expect(inbox.getByRole('button',{name:'Inspect latest game',exact:true})).toBeHidden();
 await inbox.getByRole('button',{name:'Review pattern',exact:true}).first().click();
 await expect(inbox.getByRole('button',{name:'Inspect latest game',exact:true})).toHaveCount(1);
 await inbox.getByRole('button',{name:/Show more patterns/}).click();
 await expect(inbox.locator('.opening-inbox-item')).toHaveCount(5);
 await inbox.getByRole('button',{name:'Review pattern',exact:true}).last().click();
 await expect(inbox.getByRole('button',{name:'Inspect latest game',exact:true})).toHaveCount(1);
});
test('[G2_UI] offers verified tactical categories and retains the selected mating limit',async({page},info)=>{
 const games=await ownGames(page,`tactical ${info.project.name}`),game=games[0];
 // Exercise the public analysis path, not a special UI-only flag.
 const job=await(await page.request.post('/api/v1/games/analysis',{data:{gameIds:[game.id]}})).json();
 await expect.poll(async()=>(await(await page.request.get(`/api/v1/jobs/${job.id}`)).json()).status,{timeout:20000}).toBe('completed');
 await page.goto('/#profile');
 const preference=page.getByLabel('Default maximum mate length');
 for(const limit of ['1','2','4','3']){
   await preference.selectOption(limit);
   const saved=page.waitForResponse(r=>r.url().endsWith('/practice/mate-limit')&&r.request().method()==='POST');
   await page.getByRole('button',{name:'Save mate length'}).click();
   expect((await saved).ok()).toBe(true);
 }
 await page.reload();await expect(preference).toHaveValue('3');
 await page.goto(`/#games?game=${game.id}`);
 const controls=page.getByRole('region',{name:'Practise from this game',exact:true});await controls.locator('summary').click();
 await expect(controls.getByRole('checkbox',{name:/Defending/})).toBeEnabled();
 await expect(controls.getByRole('combobox',{name:'Maximum mating length',exact:true})).toHaveValue('3');
 await controls.getByRole('combobox',{name:'Maximum mating length',exact:true}).selectOption('4');
 await controls.screenshot({path:info.outputPath('tactical-practice.png')});
 await controls.getByRole('checkbox',{name:/Opening recall/}).check();
 await controls.getByRole('button',{name:'Start practice',exact:true}).click();
 await page.reload();await controls.locator('summary').click();
 await expect(controls.getByRole('combobox',{name:'Maximum mating length',exact:true})).toHaveValue('4');
 await expect(page.getByRole('region',{name:'Saved game replay',exact:true}).getByText(/Accepted in this saved review/)).toBeHidden();
 await page.getByRole('button',{name:'Back to games',exact:true}).click();
 await page.getByRole('button',{name:'Practise across games'}).click();
 await expect(page.getByLabel('Maximum mate length',{exact:true})).toHaveValue('3');
 await page.goto('/#profile');await expect(preference).toHaveValue('3');
 const profiles=page.getByLabel('Profile player');
 const active=await profiles.inputValue();
 const other=await profiles.locator('option').evaluateAll((opts,id)=>opts.map(o=>(o as HTMLOptionElement).value).find(v=>v!==id),active);
 if(other){
   await profiles.selectOption(other);
   await expect(profiles).toHaveValue(other);
   await profiles.selectOption(active);
   await expect(profiles).toHaveValue(active);await expect(preference).toHaveValue('3');
 }
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('[G3_COACH_UI] [G3_UI] explains a recurring weakness, links its games and starts existing focused practice',async({page},info)=>{
 const name=`Focus ${info.project.name}`;
 const pgn=[0,1].map(i=>`[White "${name}"]\n[Black "Focus opponent ${i}"]\n[Date "2026.10.${29+i}"]\n[TimeControl "600+0"]\n[Result "0-1"]\n\n1. ${i?'f4':'f3'} e5 2. g4 Qh4# 0-1`).join('\n\n');
 const saved=await(await page.request.post('/api/v1/imports/pgn',{data:{playerName:name,pgn}})).json();await page.request.post(`/api/v1/profiles/${saved.profileId}/activate`);
 const job=await(await page.request.post('/api/v1/games/analysis',{data:{all:true}})).json();
 await expect.poll(async()=>(await(await page.request.get(`/api/v1/jobs/${job.id}`)).json()).status,{timeout:20000}).toBe('completed');
 await page.goto('/#today');const focus=page.getByRole('region',{name:'Learning focus from your games',exact:true});
 await expect(focus).toContainText('Preventing mating threats');await expect(focus).toContainText('2 of 2 comparable');
 await expect(focus.getByRole('button',{name:'Practise this focus',exact:true})).toBeHidden();
 await expect(focus).toContainText('What to look for:');
 await focus.getByRole('button',{name:'Save this focus',exact:true}).click();
 await expect(focus).toContainText('Saved focus');
 const chosen=(await(await page.request.get('/api/v1/practice/focus')).json()).personalPlan.id;
 await page.reload();await expect(focus).toContainText('Saved focus');
 await focus.getByText('Saved plan and progress',{exact:true}).click();
 await expect(focus).toContainText('Not studied since choosing this plan');
 await expect(focus.getByRole('heading',{name:'Recall after 24 hours'})).toBeVisible();
 await expect(focus).toContainText('0 studied · no delayed checks yet');
 await focus.getByText('Baseline saved when you chose this focus',{exact:true}).click();
 await expect(focus.getByRole('table',{name:'Serious errors at choice'})).toContainText('2 games · 4 own moves');

 await focus.getByText('Supporting games and evidence',{exact:true}).click();await expect(focus.getByRole('link')).toHaveCount(3);
 await focus.getByText('Which checking habit should I practise?').click();
 await expect(focus.locator('details').filter({has:page.locator('summary',{hasText:'Which checking habit'})}).last().getByRole('listitem').first()).toBeVisible();
 await focus.screenshot({path:info.outputPath('learning-focus.png')});
 const target=focus.getByRole('link').first();await target.click();
 await expect(page.getByRole('grid',{name:'Game replay board',exact:true})).toBeVisible();
 await expect(page).toHaveURL(/checkpoint=engine%3A/);
 await expect(page.getByRole('button',{name:/2\.g4 · Analysed blunder/,exact:false})).toHaveAttribute('aria-current','step');
 await page.goto('/#today');await focus.getByText('Supporting games and evidence',{exact:true}).click();await focus.getByText('Practise only this focus',{exact:true}).click();await focus.getByRole('button',{name:'Practise this focus',exact:true}).click();
 await expect(page.getByRole('button',{name:'Practise this focus',exact:true})).toBeHidden();
 const session=await(await page.request.get('/api/v1/training/session/active')).json();
 // The regular trainer owns the queue and progress; no second board is introduced.
 expect(session?.remainingCount??session?.session?.remainingCount).toBe(2);
 for(let i=0;i<2;i++){
  const trainer=page.locator('#trainer');
  await trainer.getByRole('button',{name:'Play my move on the board',exact:true}).click();
  await trainer.getByRole('button',{name:'Show answer',exact:true}).click();
  await trainer.getByRole('button',{name:'Continue session',exact:true}).click();
 }
 const daily=page.getByRole('region',{name:'Your daily practice plan',exact:true});
 await expect(daily).toContainText('Your short plan is complete');
 await page.reload();await expect(daily).toContainText('Your short plan is complete');
 const retained=await(await page.request.get('/api/v1/practice/focus')).json();expect(retained.personalPlan.id).toBe(chosen);expect(retained.personalPlan.studiedAt).toBeTruthy();
 await focus.getByText('Saved plan and progress',{exact:true}).click();await expect(focus).toContainText('not mastery');
 await expect(focus).toContainText('2 studied · no delayed checks yet');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await focus.screenshot({path:info.outputPath('saved-plan-complete.png')});
 await page.getByRole('button',{name:'Progress',exact:true}).click();
 const followup=page.getByRole('region',{name:'Saved focus in later games'});
 await expect(followup).toContainText('Preventing mating threats');
 await followup.getByText('Saved plan and progress',{exact:true}).click();
 await expect(followup).toContainText('2 studied · no delayed checks yet');
 await page.getByRole('button',{name:'Today',exact:true}).click();
 const recognition=focus.getByText('Check recognition on new positions',{exact:true});
 await expect(recognition).toBeVisible();
 await page.locator('.manual-practice-options > summary').click();
 for(const name of ['1 · What changed','2 · Candidates','3 · Blunder check','4 · Punish','5 · Quiet plan']){
   await page.getByRole('button',{name,exact:true}).click();
   await expect(recognition).toBeHidden();
   await page.getByRole('button',{name:'Back to plan',exact:true}).click();
   await expect(recognition).toBeVisible();
 }
 await page.getByRole('button',{name:'3 · Blunder check',exact:true}).click();
 await page.getByRole('button',{name:'Progress',exact:true}).click();
 await page.getByRole('button',{name:'Today',exact:true}).click();
 await expect(recognition).toBeVisible();
 await expect(page.locator('#trainer .training-section')).toHaveCount(0);

 // The actual learner has only the two study games here, so model
 // a stocked library at the response boundary to exercise the board and controls.
 const quiet={fen:'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',side:'white'};
 const threat={fen:'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2',side:'black'};
 const reviewedQuiet={kind:'quiet',result:'quiet',line:['Bb5','a6','Ba4'],gameId:'example',ply:4};
 await page.route(`**/api/v1/practice/focus/${chosen}/recognition`,async route=>{
   if(route.request().method()==='GET')return route.continue();
   const body=route.request().postDataJSON();
   if(body.action==='start')return route.fulfill({json:{round:{id:'example',index:0,total:2,position:quiet,feedback:[]}}});
   if(body.index===0){
    expect(body.answer).toEqual({kind:'quiet'});
    return route.fulfill({json:{round:{id:'example',index:1,total:2,position:threat,feedback:[]}}});
   }
   expect(body.answer).toEqual({kind:'move',uci:'d8h4'});
   return route.fulfill({json:{round:{id:'example',index:2,total:2,position:null,
    feedback:[reviewedQuiet,{kind:'threat',result:'found',line:['Qh4#'],gameId:'example',ply:3}]},
    summary:{found:1,detected:0,missed:0,quiet:1,false_alarm:0,unsure:0,tactical:1,threats:1,missedThreats:0,quietBoards:1}}});
 });
 await focus.getByText('Check recognition on new positions',{exact:true}).click();
 await focus.getByRole('button',{name:'Start recognition check',exact:true}).click();
 const board=focus.getByRole('grid',{name:'Recognition board',exact:true});
 await expect(board).toHaveCount(1);
 await expect(focus).not.toContainText('Saved Stockfish line');
 await focus.getByRole('button',{name:'No clear tactic',exact:true}).click();
 await expect(focus).toContainText('Position 2 of 2');
 await expect(focus).not.toContainText('Saved Stockfish line');
 await focus.getByRole('button',{name:'I see a tactic',exact:true}).click();
 await board.getByRole('gridcell',{name:'d8 black queen',exact:true}).click();
 await board.getByRole('gridcell',{name:'h4 empty',exact:true}).click();
 await focus.getByRole('button',{name:'Check my move',exact:true}).click();
 await expect(focus).toContainText('Recognition check complete.');
 await expect(focus).toContainText('The saved analysis stayed roughly level.');
 await expect(focus).toContainText('1/1 tactics found');

 expect(await(await page.request.get('/api/v1/jobs/active')).json()).toBeNull();
});

test('[G3_TRANSFER_UI] follows recorded practice with later comparable games and honest sample counts',async({page},info)=>{
 const name=`Transfer ${info.project.name}`;
 const pgn=[0,1].map(i=>`[White "${name}"]\n[Black "Earlier ${i}"]\n[Date "2026.10.${29+i}"]\n[TimeControl "600+0"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1`).join('\n\n');
 const saved=await(await page.request.post('/api/v1/imports/pgn',{data:{playerName:name,pgn}})).json();await page.request.post(`/api/v1/profiles/${saved.profileId}/activate`);
 let job=await(await page.request.post('/api/v1/games/analysis',{data:{all:true}})).json();
 await expect.poll(async()=>(await(await page.request.get(`/api/v1/jobs/${job.id}`)).json()).status,{timeout:20000}).toBe('completed');
 let plan=await(await page.request.get('/api/v1/practice/focus')).json();
 const attempt=await(await page.request.post(`/api/v1/training/items/${plan.focus.itemIds[0]}/start`,{data:{}})).json();
 expect((await page.request.post(`/api/v1/training/attempts/${attempt.attemptId}/reveal`)).ok()).toBeTruthy();
 const later=new Date(Math.ceil((Date.now()+1000)/1000)*1000);
 await expect.poll(()=>Date.now()>=later.getTime(),{timeout:4000,intervals:[100,250]}).toBe(true);
 const text=later.toISOString();
 await page.request.post('/api/v1/imports/pgn',{data:{playerName:name,pgn:`[White "${name}"]\n[Black "Later opponent"]\n[UTCDate "${text.slice(0,10).replaceAll('-','.')}"]\n[UTCTime "${text.slice(11,19)}"]\n[TimeControl "600+0"]\n[WhiteElo "487"]\n[BlackElo "500"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1`}});
 job=await(await page.request.post('/api/v1/games/analysis',{data:{all:true}})).json();
 await expect.poll(async()=>(await(await page.request.get(`/api/v1/jobs/${job.id}`)).json()).status,{timeout:20000}).toBe('completed');
 plan=await(await page.request.get('/api/v1/practice/focus')).json();expect(plan.focus.transfer.before.games).toBe(2);expect(plan.focus.transfer.after.games).toBe(1);
 await page.goto('/#today');const focus=page.getByRole('region',{name:'Learning focus from your games',exact:true});
 await focus.getByText('Is this focus recurring less in later games?',{exact:true}).click();
 await expect(focus.getByRole('table')).toContainText('1 games · 2 own moves');
 await expect(focus).toContainText('Small sample');await expect(focus).toContainText('do not show that practice caused a change');
 await expect(focus).toContainText('opponents 500–500');
 await page.screenshot({path:info.outputPath('focus-later-games.png'),fullPage:true});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('keeps a chosen focus until an explicit change and retains the previous plan',async({page},info)=>{
 const learner=`Plan choice ${info.project.name}`;
 const pgn=['600+0','600+0','60+0'].map((clock,i)=>`[White "${learner}"]\n[Black "Plan opponent ${i}"]\n[Date "2026.10.${27+i}"]\n[TimeControl "${clock}"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1`).join('\n\n');
 const saved=await(await page.request.post('/api/v1/imports/pgn',{data:{playerName:learner,pgn}})).json();
 await page.request.post(`/api/v1/profiles/${saved.profileId}/activate`);
 const job=await(await page.request.post('/api/v1/games/analysis',{data:{all:true}})).json();
 await expect.poll(async()=>(await(await page.request.get(`/api/v1/jobs/${job.id}`)).json()).status,{timeout:20000}).toBe('completed');
 await page.goto('/#today');const focus=page.getByRole('region',{name:'Learning focus from your games',exact:true});
 await focus.getByRole('button',{name:'Save this focus',exact:true}).click();await expect(focus).toContainText('Saved focus');
 const before=await(await page.request.get('/api/v1/practice/focus')).json();expect(before.timeControl).toBe('rapid');
 await focus.getByText('Supporting games and evidence',{exact:true}).click();
 await focus.getByRole('combobox',{name:'Focus time control',exact:true}).selectOption('bullet');
 await focus.getByRole('button',{name:'Keep this focus',exact:true}).click();
 await expect(focus.getByText('Other recommended focus',{exact:true})).toBeVisible();
 expect((await(await page.request.get('/api/v1/practice/focus')).json()).personalPlan.id).toBe(before.personalPlan.id);
 await focus.getByText('Other recommended focus',{exact:true}).click();
 const changed=page.waitForResponse(response=>response.url().endsWith('/api/v1/practice/focus/plan')&&response.ok());
 await focus.getByRole('button',{name:'Change focus',exact:true}).click();await changed;
 const after=await(await page.request.get('/api/v1/practice/focus')).json();expect(after.timeControl).toBe('bullet');expect(after.personalPlan.id).not.toBe(before.personalPlan.id);
 expect(after.personalPlan.history[0].id).toBe(before.personalPlan.id);
 await page.reload();await expect(focus).toContainText('Saved focus');
 await focus.getByText('Saved plan and progress',{exact:true}).click();await expect(focus).toContainText('Previous focuses');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('selects exactly the filtered game and fits the source and review in the library',async({page},info)=>{
 const games=await ownGames(page,`matching ${info.project.name}`);
 await page.goto('/#games');
 await page.getByLabel('Find a game',{exact:true}).fill('Quality opponent 3');
 await page.getByRole('button',{name:'Select games to analyse'}).click();
 await page.getByRole('button',{name:'Select all 5 games'}).click();
 await page.getByRole('button',{name:'Select matching games (1)'}).click();
 await expect(page.locator('.game-batch-analysis')).toContainText('1 selected');
 const library=page.locator('.game-chips');
 if(info.project.name==='webkit'){
   expect(await library.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
   await library.scrollIntoViewIfNeeded();
   await library.evaluate(el=>{el.scrollLeft=el.scrollWidth;});
   expect(await library.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
   await expect(library.locator('.review-cell span')).toBeInViewport();
   await expect(library.locator('.game-opponent')).toBeInViewport();
   const bounds=await library.evaluate(el=>({left:el.querySelector('.review-cell span')!.getBoundingClientRect().left,right:el.querySelector('tbody th')!.getBoundingClientRect().right}));
   expect(bounds.left).toBeGreaterThanOrEqual(bounds.right);
   await library.screenshot({path:info.outputPath('scrolled-table.png')});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }
 await expect(library.locator('.source-cell')).toBeVisible();
 await expect(library.locator('.review-cell span')).toBeVisible();
 const requested=page.waitForRequest('**/api/v1/games/analysis');
 await page.getByRole('button',{name:'Analyse selected games'}).click();
 expect((await requested).postDataJSON()).toEqual({gameIds:[games.find((g:{black:string})=>g.black==='Quality opponent 3').id],reanalyse:false});
});

test('Today links to finding and preventing checkmate in separate rounds',async({page},info)=>{
 const playerName='Mate sides '+info.project.name;
 const pgn=`[White "${playerName}"]\n[Black "Mate opponent"]\n[Date "2026.10.30"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1`;
 const profile=await(await page.request.post('/api/v1/imports/pgn',{data:{playerName,pgn}})).json();
 await page.request.post(`/api/v1/profiles/${profile.profileId}/activate`);
 const job=await(await page.request.post('/api/v1/games/analysis',{data:{all:true}})).json();
 await expect.poll(async()=>(await(await page.request.get(`/api/v1/jobs/${job.id}`)).json()).status,{timeout:20000}).toBe('completed');
 await page.goto('/#today');
 await page.getByRole('link',{name:/Practise checkmate/}).click();
 const type=page.getByLabel('Practice type',{exact:true});
 await expect(type).toHaveValue('mates');
 await page.getByLabel('Maximum mate length',{exact:true}).selectOption('1');
 await page.getByRole('button',{name:'Find practice positions'}).click();
 await expect(page.getByText(/No eligible positions/)).toBeVisible();
 await type.selectOption('prevent_mate');
 await page.getByRole('button',{name:'Find practice positions'}).click();
 await expect(page.getByText('Which move avoids allowing checkmate?')).toBeVisible();
 await expect(page.getByText(/Position 2 of 4/)).toBeVisible();
});
