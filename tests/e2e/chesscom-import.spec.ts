import { waitForGameReport } from "./workflow-helpers";
import { expect, test } from "@playwright/test";
test.use({ baseURL: "http://127.0.0.1:8192" });

test("imports Chess.com games through the existing review and requested-analysis workflow", async ({ page }, info) => {
  const username = `chesscom_fixture_${info.project.name}`;
  const currentMonth = new Date().toISOString().slice(0,7);
  let syncRequests = 0;
  page.on('request', request => { if (request.url().endsWith('/api/v1/chesscom/sync')) syncRequests++; });
  // Give each browser its own existing learner, then link a different source alias.
  const existing = await (await page.request.post("/api/v1/imports/pgn", { data: {
    playerName: `Learner ${info.project.name}`, pgn: `[White "Learner ${info.project.name}"]\n[Black "Existing opponent"]\n[Date "2026.10.19"]\n[Result "1-0"]\n\n1. d4 d5 1-0`,
  } })).json();
  await page.request.post(`/api/v1/profiles/${existing.profileId}/activate`);
  await page.goto("/#games?focus=import");
  const add = page.locator(".game-import-disclosure");
  if (!(await add.evaluate(element => (element as HTMLDetailsElement).open))) await add.locator("summary").first().click();
  const card = page.locator(".lichess-sync-card").filter({ has: page.locator("summary", { hasText: "Sync Chess.com games" }) });
  await card.locator("summary").first().click();
  await card.getByRole("button", {name:"Link Chess.com in Profile",exact:true}).click();
  const account=page.getByRole("region",{name:"Chess.com account",exact:true});
  await account.getByLabel("Chess.com username",{exact:true}).fill("missing_account");
  await account.getByRole("button",{name:"Save Chess.com username",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("not found");
  await account.getByLabel("Chess.com username",{exact:true}).fill(username);
  await account.getByRole("button",{name:"Save Chess.com username",exact:true}).click();
  await expect(page.getByRole("status")).toContainText("username saved");
  await page.getByRole("button",{name:"Import games from linked accounts",exact:true}).click();
  await card.locator("summary").first().click();
  await expect(card.getByRole("status")).toContainText("4 new Chess.com games saved");
  await expect(card.getByRole('button',{name:'Sync recent games',exact:true})).toBeEnabled();
  await card.getByText('Import a specific month',{exact:true}).click();
  await card.getByLabel("Chess.com game month", { exact: true }).fill(currentMonth);
  await card.getByRole("button", { name: "Import this month", exact: true }).click();
  await expect(card.getByRole("status")).toContainText("0 new Chess.com games saved · 2 already saved");
  const games = (await (await page.request.get("/api/v1/games")).json()).games;
  expect(games).toHaveLength(5);
  const imported = games.filter((game: {white: string; black: string}) => game.white === username || game.black === username);
  expect(imported.map((game: {playerColor: string}) => game.playerColor).sort()).toEqual(["black", "black", "white", "white"]);
  expect(await (await page.request.get("/api/v1/jobs/active")).json()).toBeNull();
  await card.getByRole("button", { name: "Import this month", exact: true }).click();
  await expect(card.getByRole("status")).toContainText("0 new Chess.com games saved · 2 already saved");
  await card.getByRole('button',{name:'Sync recent games',exact:true}).click();
  await expect(card.getByRole('status')).toContainText('0 new Chess.com games saved · 4 already saved');
  await page.reload();
  if (!(await add.evaluate(element => (element as HTMLDetailsElement).open))) await add.locator("summary").first().click();
  await expect(card.locator("summary").first()).toContainText(`Connected as ${username}`);
  expect(syncRequests).toBe(2); // First automatic check + explicit sync; reload is fresh.
  // A late PGN backfill must stay below the games fetched by the recent sync.
  const backfill=await page.request.post('/api/v1/imports/pgn',{data:{
    playerName:`Learner ${info.project.name}`,
    pgn:['Archive opponent','Undated opponent'].map((opponent,index)=>
      `[White "Learner ${info.project.name}"]\n[Black "${opponent}"]\n[Date "${index===0?'2020.01.01':'????.??.??'}"]\n[Result "1-0"]\n\n1. c4 e5 1-0`).join('\n\n'),
  }});
  expect((await backfill.json()).imported).toBe(2);
  await page.reload();
  const opponents=page.getByRole('table',{name:/Your games/}).locator('.game-opponent');
  await expect(opponents).toHaveCount(7);
  await expect(opponents.first()).toHaveText('Fixture opponent');
  await expect(opponents.nth(5)).toHaveText('Archive opponent');
  await expect(opponents.last()).toHaveText('Undated opponent');
  await page.goto(`/#games?game=${imported[0].id}`);
  await waitForGameReport(page);
  const report = page.getByRole("region", { name: "Game move-quality report", exact: true });
  await expect(report).toContainText("No analysis yet");
  await report.getByRole("button", { name: "Analyse this game", exact: true }).click();
  await expect(report.getByText("Engine accuracy", { exact: true })).toBeVisible({ timeout: 20000 });
  expect(await (await page.request.get(`/api/v1/games/${imported[1].id}/quality`)).json()).toBeNull();
  await expect(page.getByRole("region", { name: "Saved game replay", exact: true })).toBeVisible();
  const originalViewport = page.viewportSize()!;
  for (const width of [320, 360, 390, originalViewport.width]) {
    await page.setViewportSize({width,height:originalViewport.height});
    // Board resize/animation finishes asynchronously; persistent overflow must fail.
    try {
      await expect.poll(async()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),
        {message:`Game report must fit the ${width}px viewport`}).toBeLessThanOrEqual(0);
    } catch(error) {
      console.log(await page.locator('body *').evaluateAll(elements=>elements.map(element=>({tag:element.tagName,classes:element.getAttribute('class'),right:element.getBoundingClientRect().right})).filter(element=>element.right>innerWidth+.5).slice(0,15)));
      throw error;
    }
    // Clipping alone must not hide a misaligned native renderer after resize.
    const replayBoard=page.getByRole('grid',{name:'Game replay board',exact:true});
    await expect.poll(async()=>{
      const square=await replayBoard.getByRole('gridcell',{name:'a8 black rook',exact:true}).boundingBox();
      const rooks=await replayBoard.locator('cg-board piece.black.rook').evaluateAll(elements=>elements.map(element=>{const rect=element.getBoundingClientRect();return {x:rect.x,y:rect.y,width:rect.width,height:rect.height};}));
      return Boolean(square&&rooks.some(piece=>Math.abs(piece.x-square.x)<1&&Math.abs(piece.y-square.y)<1&&Math.abs(piece.width-square.width)<1&&Math.abs(piece.height-square.height)<1));
    }).toBe(true);
  }
  await page.setViewportSize(originalViewport);
  await page.screenshot({ path: info.outputPath("chesscom-game-review.png"), fullPage: true });
  await page.getByRole("button", {name:"Back to games",exact:true}).click();
  if (!(await add.evaluate(element => (element as HTMLDetailsElement).open))) await add.locator("summary").first().click();
  await card.locator("summary").first().click();
  await card.screenshot({ path: info.outputPath("chesscom-import-controls.png") });
  // PGN import can activate another learner without navigating away from My games.
  const other = `Other Chesscom Learner ${info.project.name}`;
  await page.getByLabel("PGN text").fill(`[White "${other}"]\n[Black "Another opponent"]\n[Date "2026.10.21"]\n[Result "1-0"]\n\n1. d4 Nf6 1-0`);
  await page.getByRole("button", { name: "Check PGN", exact: true }).click();
  await page.getByRole("combobox", { name: "I am", exact: true }).selectOption(other);
  await page.getByRole("button", { name: "Save games", exact: true }).click();
  await expect(card.locator("summary").first()).toContainText("Optional · use your username");
  await expect(card.getByRole("textbox", { name: "Chess.com username", exact: true })).toHaveCount(0);
  await page.getByRole("button",{name:"Profile",exact:true}).click();
  await expect(page.getByLabel("Chess.com username",{exact:true})).toHaveValue("");
  expect((await (await page.request.get("/api/v1/chesscom/connection")).json()).connected).toBe(false);
  await page.request.post(`/api/v1/profiles/${existing.profileId}/activate`);
  expect((await (await page.request.get("/api/v1/games")).json()).games).toHaveLength(7);
});

test('shows a failed automatic Chess.com check and allows manual retry without falsely advancing freshness', async ({page},info) => {
  const player=`Retry learner ${info.project.name}`;
  const imported=await (await page.request.post('/api/v1/imports/pgn',{data:{playerName:player,pgn:`[White "${player}"]\n[Black "Retry opponent"]\n[Result "1-0"]\n\n1. d4 d5 1-0`}})).json();
  await page.request.post(`/api/v1/profiles/${imported.profileId}/activate`);
  await page.request.post('/api/v1/chesscom/connect',{data:{username:'chesscom_fixture_retry'}});
  await page.route('**/api/v1/chesscom/sync',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Chess.com is temporarily unavailable. Retry later.'})}));
  await page.goto('/#games?add');
  const add=page.locator('.game-import-disclosure');
  if(!(await add.evaluate(element=>(element as HTMLDetailsElement).open)))await add.locator('summary').first().click();
  const card=page.locator('.lichess-sync-card').filter({has:page.locator('summary',{hasText:'Sync Chess.com games'})});
  await card.locator('summary').first().click();
  await expect(card.getByRole('status')).toContainText('temporarily unavailable');
  expect((await (await page.request.get('/api/v1/chesscom/connection')).json()).lastSyncedAt).toBeNull();
  expect((await (await page.request.get('/api/v1/games')).json()).games).toHaveLength(1);
  await page.unroute('**/api/v1/chesscom/sync');
  await card.getByRole('button',{name:'Sync recent games',exact:true}).click();
  await expect(card.getByRole('status')).toContainText('4 new Chess.com games saved');
  expect((await (await page.request.get('/api/v1/chesscom/connection')).json()).lastSyncedAt).toBeTruthy();
  expect((await (await page.request.get('/api/v1/games')).json()).games).toHaveLength(5);
  expect(await (await page.request.get('/api/v1/jobs/active')).json()).toBeNull();
});
