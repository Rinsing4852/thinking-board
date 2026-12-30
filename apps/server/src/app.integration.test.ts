import { AnalysisSchedule } from './jobs/analysis-schedule.js';
import { GameQualityService } from './analysis/game-quality-service.js';
import { OpeningGameService } from './openings/opening-game-service.js';
import { UciEngine } from "./analysis/uci-engine.js";
import { V1Generator } from "./analysis/v1-generator.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { Chess } from "chess.js";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "./config.js";
import { buildApp } from "./app.js";
import { Database } from "./db/database.js";
import { OpeningContentService } from "./openings/opening-content-service.js";
import { STARTER_OPENING_CURRICULA } from "./openings/starter-curricula.js";

const FOOLS_MATE = `[Event "Checklist fixture"]
[Date "2026.08.14"]
[White "Alice"]
[Black "Bob"]
[Result "0-1"]

1. f3 e5 2. g4 Qh4# 0-1`;

const OPENING_REPERTOIRE_PGN = `[Event "My French notes"]
[Result "*"]

1. e4 e6 {Black builds a solid centre.}
2. d4 d5 (2... c5 3. d5) 3. Nc3 *`;

const PRIVATE_LICHESS_STUDY_PGN = `[Event "My Private Study: Italian"]
[StudyName "My Private Study"]
[ChapterName "Italian"]
[Result "*"]

1. e4 e5 (1... c5 2. Nf3) 2. Nf3 *

[Event "My Private Study: Caro-Kann"]
[StudyName "My Private Study"]
[ChapterName "Caro-Kann"]
[Result "*"]

1. e4 c6 2. d4 d5 *`;

const ITALIAN_DEVIATION = `[Event "Opening connection"]
[White "Alice"]
[Black "Bob"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. h3 *`;

const REPEATED_ITALIAN_DEVIATIONS = `[Event "Opening miss one"]
[Date "2026.09.18"]
[White "Alice"]
[Black "Bob"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. h3 Nf6 5. d3 *

[Event "Opening miss two"]
[Date "2026.09.19"]
[White "Alice"]
[Black "Carol"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. h3 d6 5. d3 *`;

const ITALIAN_OPPONENT_DEVIATION = `[Event "Opponent leaves the line"]
[White "Alice"]
[Black "Bob"]
[Result "*"]

1. e4 e5 2. Nf3 d6 *`;

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const tempDirs: string[] = [];
const originalFetch = globalThis.fetch;

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const directory of tempDirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function config(runWorker: boolean, seedLegacyFixtures = true): AppConfig {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "thinking-board-test-"));
  tempDirs.push(directory);
  if (seedLegacyFixtures) {
    const database = new Database(path.join(directory, "test.sqlite3"), path.resolve("migrations"));
    new OpeningContentService(database.connection).sync(STARTER_OPENING_CURRICULA);
    database.close();
  }
  return {
    host: "127.0.0.1",
    port: 0,
    dataDir: directory,
    databasePath: path.join(directory, "test.sqlite3"),
    migrationsDir: path.resolve("migrations"),
    webDistDir: path.join(directory, "no-web"),
    stockfishBinary: path.resolve("tests/fake-stockfish.mjs"),
    stockfishDepth: 14,
    stockfishMultiPv: 3,
    stockfishThreads: 1,
    stockfishHashMb: 16,
    acceptableToleranceCp: 40,
    meaningfulLossCp: 150,
    runWorker,
  };
}

async function requestAllAnalysis(app: Awaited<ReturnType<typeof buildApp>>):Promise<string> {
  const response=await app.inject({method:"POST",url:"/api/v1/games/analysis",payload:{all:true}});
  expect(response.statusCode).toBe(202);return response.json().id;
}

async function waitForCompleted(app: Awaited<ReturnType<typeof buildApp>>, jobId: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await app.inject({ method: "GET", url: `/api/v1/jobs/${jobId}` });
    const body = response.json() as { status: string; error?: string };
    if (body.status === "completed") return;
    if (body.status === "failed") throw new Error(body.error ?? "Job failed");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Job did not complete");
}

describe("vertical slice", () => {
  it("previews before paid requests, keeps the key private, persists cache and caps requests",async()=>{
    const cfg=config(false,false);
    const app=await buildApp(cfg);apps.push(app);
    try{
      vi.stubEnv('COACH_PROVIDER','openai');
      vi.stubEnv('OPENAI_API_KEY','mock-only-secret');
      vi.stubEnv('OPENAI_MODEL','gpt-6-luna');
      vi.stubEnv('OPENAI_MONTHLY_REQUEST_LIMIT','1');
      const send=vi.fn().mockImplementation(async()=>Response.json({status:'completed',output:[
        {type:'reasoning'},{type:'message',content:[{type:'output_text',text:'{"index":1}'}]}
      ]}));
      globalThis.fetch=send;
      const imported=await app.inject({method:'POST',url:'/api/v1/imports/pgn',payload:{playerName:'Alice',pgn:FOOLS_MATE}});
      await app.inject({method:'POST',url:'/api/v1/profiles/'+imported.json().profileId+'/activate'});
      const body={area:'opening',fen:new Chess().fen(),uci:'e2e4'};
      const post=async(payload:object)=>(await app.inject({method:'POST',url:'/api/v1/coach/move',payload})).json();
      const preview=await post(body);
      expect(preview.cloud).toMatchObject({remaining:1,cached:false});
      const ask={...body,ask:true,confirmation:preview.cloud.confirmation};
      await post({...body,ask:true});
      await post({...ask,area:'review'});
      expect(send).not.toHaveBeenCalled();
      const advice=await post(ask);
      expect(advice.selected).toBe(true);
      expect(advice.facts[0]).toBe(preview.facts[1]);
      const [url,request]=send.mock.calls[0]!;
      expect(url).toBe('https://api.openai.com/v1/responses');
      expect(request.headers.Authorization).toBe('Bearer mock-only-secret');
      expect(request.redirect).toBe('error');
      expect(JSON.parse(request.body)).toMatchObject({model:'gpt-6-luna',store:false,text:{format:{strict:true}}});
      for(const value of [body.fen,'Alice','mock-only-secret'])expect(request.body).not.toContain(value);
      expect((await post(body)).cloud.cached).toBe(true);
      expect(await post(ask)).toEqual(advice);
      const next=await post({...body,area:'review'});
      expect((await post({...ask,area:'review',confirmation:next.cloud.confirmation})).notice).toContain('limit');
      const settings=await app.inject({method:'GET',url:'/api/v1/coach/settings'});
      expect(settings.body+JSON.stringify(advice)).not.toContain('mock-only-secret');
      expect(settings.json().openai.used).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
    }finally{vi.unstubAllEnvs();}
  });
  it("persists practice preferences and idea help without claiming an independent recall", async () => {
    const app = await buildApp(config(false, false)); apps.push(app);
    const preferences = { ratingGroup: 1400, platform: "lichess", useExplorer: false, practicePace: "relaxed", pauseAfterMove: "mistakes" };
    expect((await app.inject({ method: "PATCH", url: "/api/v1/openings/preferences", payload: preferences })).statusCode).toBe(200);
    expect((await app.inject({ method: "PATCH", url: "/api/v1/openings/preferences", payload: {
      ratingGroup: 1600, platform: "lichess", useExplorer: false,
    } })).json()).toMatchObject({ practicePace: "relaxed", pauseAfterMove: "mistakes" });
    expect((await app.inject({ method: "PATCH", url: "/api/v1/openings/preferences", payload: { ...preferences, pauseAfterMove: "sometimes" } })).statusCode).toBe(400);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "Idea hint audit"]\n[Result "*"]\n\n1. e4 *', learnerColor: "white", ownershipConfirmed: true,
    } });
    const repertoireId = imported.json().repertoireIds[0];
    const detail = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    const move = detail.chapters[0].lines[0].moves[0];
    const noteUrl = `/api/v1/openings/repertoires/${repertoireId}/moves/${move.id}/comment`;
    expect((await app.inject({ method: "PATCH", url: noteUrl, payload: { comment: "My explanation", ideaHint: "Claim central space." } })).json())
      .toMatchObject({ ideaHint: "Claim central space." });
    // Legacy clients can edit the comment without erasing the separately written hint.
    expect((await app.inject({ method: "PATCH", url: noteUrl, payload: { comment: "" } })).json())
      .toMatchObject({ comment: null, ideaHint: "Claim central space." });
    const exercise = (await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${repertoireId}/reviews/start` })).json();
    const help = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${exercise.sessionId}/help`, payload: { kind: "idea", queueEntryId: exercise.queueEntryId } });
    expect(help.statusCode).toBe(200);
    expect(help.json().assistance).toEqual({ ideaHint: true, pieceHint: false, moveShown: false });
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/reviews/active" })).json().assistance.ideaHint).toBe(true);
    const answered = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${exercise.sessionId}/move`, payload: {
      moveUci: "e2e4", queueEntryId: exercise.queueEntryId, assisted: false,
    } });
    expect(answered.json()).toMatchObject({ outcome: "learning", assisted: true, revealed: false });
    const completed = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${exercise.sessionId}/continue`, payload: { queueEntryId: exercise.queueEntryId } });
    expect(completed.json()).toMatchObject({ kind: "complete", firstTryRemembered: 0, helpedPositions: 1, mistakePositions: 0 });
  });

  it("recalls all enabled shared responses without requiring them in one fixed order", async () => {
    const app = await buildApp(config(false, false)); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "Shared responses"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 (2. Nc3) (2. Bc4) *', learnerColor: "white", ownershipConfirmed: true,
    } });
    const repertoireId = imported.json().repertoireIds[0];
    let exercise = (await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${repertoireId}/reviews/start` })).json();
    const sessionId = exercise.sessionId;
    for (const [index, moveUci] of ["e2e4", "b1c3", "f1c4", "g1f3"].entries()) {
      expect(exercise.kind).toBe("exercise");
      if (index >= 2) expect(exercise.prompt).toContain("another saved response");
      const response = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${sessionId}/move`, payload: { moveUci, queueEntryId: exercise.queueEntryId } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ outcome: "remembered" });
      const oldQueue = exercise.queueEntryId;
      const next = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${sessionId}/continue`, payload: { queueEntryId: oldQueue } });
      expect(next.statusCode).toBe(200);
      exercise = next.json();
      const duplicate = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${sessionId}/continue`, payload: { queueEntryId: oldQueue } });
      expect(duplicate.json()).toEqual(exercise);
    }
    expect(exercise).toMatchObject({ kind: "complete", positions: 4, firstTryRemembered: 4, helpedPositions: 0, repeatAttempts: 0 });
  });

  it("keeps automatic branch saves idempotent and analysis sequences atomic", async () => {
    const app = await buildApp(config(false, false)); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "Builder requests"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 *', learnerColor: "white", ownershipConfirmed: true,
    } });
    const repertoireId = imported.json().repertoireIds[0];
    const detailUrl = `/api/v1/openings/repertoires/${repertoireId}`;
    const original = (await app.inject({ method: "GET", url: detailUrl })).json();
    const lineId = original.chapters[0].lines[0].id;
    const url = `${detailUrl}/lines/${lineId}/moves`;
    const payload = { afterPly: 1, moveUci: "c7c5", requestId: "audit-branch-save" };
    const saved = (await app.inject({ method: "POST", url, payload })).json();
    const retry = (await app.inject({ method: "POST", url, payload })).json();
    expect(retry).toMatchObject({ lineId: saved.lineId, moveId: saved.moveId, changed: false });
    expect(retry.detail.chapters[0].lines).toHaveLength(2);
    expect((await app.inject({ method: "POST", url, payload: { ...payload, moveUci: "c7c6" } })).statusCode).toBe(400);
    const before = (await app.inject({ method: "GET", url: detailUrl })).json();
    const sequenceUrl = `${detailUrl}/lines/${lineId}/sequence`;
    const invalid = await app.inject({ method: "POST", url: sequenceUrl, payload: {
      afterPly: 3, moveUcis: ["b8c6", "e2e4"], requestId: "invalid-sequence",
    } });
    expect(invalid.statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: detailUrl })).json()).toEqual(before);
    const sequence = { afterPly: 3, moveUcis: ["b8c6", "f1c4"], requestId: "valid-sequence" };
    expect((await app.inject({ method: "POST", url: sequenceUrl, payload: sequence })).statusCode).toBe(200);
    const repeated = await app.inject({ method: "POST", url: sequenceUrl, payload: sequence });
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json().detail.chapters[0].lines.find((line: { id: string }) => line.id === lineId).moveCount).toBe(5);
  });

  it("does not add paused alternatives to shared-response practice", async () => {
    const app = await buildApp(config(false, false)); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "Paused alternative"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 (2. Bc4) *', learnerColor: "white", ownershipConfirmed: true,
    } });
    const repertoireId = imported.json().repertoireIds[0];
    const detail = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    const paused = detail.chapters[0].lines.find((line: { moves: Array<{ moveUci: string }> }) => line.moves.some(move => move.moveUci === "f1c4"));
    expect((await app.inject({ method: "PATCH", url: `/api/v1/openings/repertoires/${repertoireId}/practice-selection`,
      payload: { lineIds: [paused.id], enabled: false } })).statusCode).toBe(200);
    let exercise = (await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${repertoireId}/reviews/start` })).json();
    for (const moveUci of ["e2e4", "g1f3"]) {
      const base = `/api/v1/openings/reviews/${exercise.sessionId}`;
      expect((await app.inject({ method: "POST", url: `${base}/move`, payload: { moveUci, queueEntryId: exercise.queueEntryId } })).statusCode).toBe(200);
      exercise = (await app.inject({ method: "POST", url: `${base}/continue`, payload: { queueEntryId: exercise.queueEntryId } })).json();
    }
    expect(exercise).toMatchObject({ kind: "complete", positions: 2, firstTryRemembered: 2 });
  });

  it("counts first encounters and includes corrected full runs in the recall denominator", async () => {
    const app = await buildApp(config(false, false)); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "First encounter recall"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. d3 *', learnerColor: "white", ownershipConfirmed: true,
    } });
    const repertoireId = imported.json().repertoireIds[0];
    const detail = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    const lineId = detail.chapters[0].lines[0].id;
    let exercise = (await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lineId}/reviews/start` })).json();
    for (let attempt = 0; exercise.kind === "exercise" && attempt < 10; attempt++) {
      const base = `/api/v1/openings/reviews/${exercise.sessionId}`;
      if (attempt === 0) {
        await app.inject({ method: "POST", url: `${base}/mistakes`, payload: { moveUci: "d2d4", queueEntryId: exercise.queueEntryId } });
        await app.inject({ method: "POST", url: `${base}/mistakes`, payload: { moveUci: "d2d3", queueEntryId: exercise.queueEntryId } });
      }
      expect((await app.inject({ method: "POST", url: `${base}/move`, payload: {
        moveUci: exercise.introduction.repertoireMove.moveUci, queueEntryId: exercise.queueEntryId,
      } })).statusCode).toBe(200);
      exercise = (await app.inject({ method: "POST", url: `${base}/continue`, payload: { queueEntryId: exercise.queueEntryId } })).json();
    }
    const selection = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/practice-selection` })).json();
    expect(selection.lines[0]).toMatchObject({ recall: { accuracyPercent: 75, recallAttempts: 4, testedDecisions: 4 },
      fullRuns: { completed: 1, unaided: 0, accuracyPercent: 0 } });
    const local = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/coverage?local=true` })).json();
    expect(local.positions.flatMap((position: any) => position.branches).find((branch: any) => branch.moveSan === "e5"))
      .toMatchObject({ recallPercent: 100, recallAttempts: 1, status: "needs_practice" });
  });

  it("does not relabel a successful later retry as first-try recall", async () => {
    const app = await buildApp(config(false, false)); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "Honest results"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. d3 *', learnerColor: "white", ownershipConfirmed: true,
    } });
    const repertoireId = imported.json().repertoireIds[0];
    let exercise = (await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${repertoireId}/reviews/start` })).json();
    const sessionId = exercise.sessionId;
    expect((await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${sessionId}/mistakes`, payload: { moveUci: "d2d4", queueEntryId: exercise.queueEntryId } })).statusCode).toBe(200);
    for (let attempt = 0; exercise.kind === "exercise" && attempt < 10; attempt++) {
      const response = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${sessionId}/move`, payload: {
        moveUci: exercise.introduction.repertoireMove.moveUci, queueEntryId: exercise.queueEntryId,
      } });
      expect(response.statusCode).toBe(200);
      const continued = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${sessionId}/continue`, payload: { queueEntryId: exercise.queueEntryId } });
      expect(continued.statusCode).toBe(200);
      exercise = continued.json();
    }
    expect(exercise).toMatchObject({ firstTryRemembered: 3, positions: 4, repeatAttempts: 1, helpedPositions: 0, mistakePositions: 1 });
  });
  it("assesses an actual opponent surprise, keeps ideas without cards and carries them into later practice", async () => {
    let calls = 0;
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input));
      expect(url.hostname).toBe("explorer.lichess.org");
      expect(Number(url.searchParams.get("moves"))).toBeGreaterThan(12);
      calls++;
      return new Response(JSON.stringify({ white: 5000, draws: 1000, black: 4000, moves: [
        { uci: "g8f6", san: "Nf6", white: 3000, draws: 600, black: 2400 },
        { uci: "d7d6", san: "d6", white: 10, draws: 2, black: 8 },
      ] }), { status: 200 });
    }) as typeof fetch;
    const appConfig = config(true);
    appConfig.lichessApiToken = "test-explorer-token";
    let app = await buildApp(appConfig); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: {
      pgn: '[Event "Preparation safety"]\n[White "Alice"]\n[Black "Bob"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 d6 3. d4 *', playerName: "Alice",
    } });
    await waitForCompleted(app, await requestAllAnalysis(app));
    expect((await app.inject({ method: "PATCH", url: "/api/v1/openings/preferences", payload: {
      ratingGroup: 1600, platform: "lichess", useExplorer: true,
    } })).statusCode).toBe(200);
    const inbox = (await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" })).json();
    const group = inbox.groups.find((item: { opening: { status: string } }) => item.opening.status === "opponent_deviation");
    expect(group.preparation.frequency.status).toBe("unknown");
    expect(calls).toBe(0); // Reading the inbox must not block on Lichess.
    const target = { fen: group.opening.departure.fenBefore, opponentMoveUci: "d7d6", learnerColor: "white",
      repertoireId: group.opening.repertoire.id, groupKey: group.key };
    const checked = await app.inject({ method: "POST", url: "/api/v1/openings/preparation/assess", payload: { ...target, refresh: true, analyze: true } });
    expect(checked.statusCode).toBe(200);
    expect(checked.json()).toMatchObject({ frequency: { status: "known", percent: 0.2, moveGames: 20, positionGames: 10000 },
      personal: { occurrences: 1, responsesAnalyzed: 1, responseMistakes: 0 }, priority: "low", recommendation: "optional" });
    const database = new BetterSqlite3(appConfig.databasePath);
    const counts = () => ["opening_lines", "opening_review_items", "opening_move_review_cards"]
      .map(table => database.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get());
    const before = counts();
    const note = "Take the centre and finish development; no deep line needed.";
    const kept = await app.inject({ method: "PATCH", url: `/api/v1/openings/game-inbox/${group.key}/preparation`, payload: { choice: "idea", note } });
    expect(kept.statusCode).toBe(200);
    expect(kept.json()).toMatchObject({ assessment: { decision: { choice: "idea", note } } });
    expect(kept.json().inbox.groups[0].unreviewedCount).toBe(0);
    expect(counts()).toEqual(before);
    await app.close();
    app = await buildApp(appConfig); apps.push(app);
    const restored = (await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" })).json().groups[0];
    expect(restored.preparation).toMatchObject({ decision: { choice: "idea", note }, personal: { responsesAnalyzed: 1 }, frequency: { status: "known" } });
    expect(calls).toBe(1);
    const skipped = await app.inject({ method: "PATCH", url: `/api/v1/openings/game-inbox/${group.key}/preparation`, payload: { choice: "unprepared", note } });
    expect(skipped.json().assessment.decision.choice).toBe("unprepared");
    expect(counts()).toEqual(before);
    const prepared = await app.inject({ method: "POST", url: `/api/v1/openings/game-inbox/${group.key}/prepare`, payload: { replyMoveUci: "d2d4" } });
    expect(prepared.statusCode).toBe(200);
    const preparedTarget = prepared.json();
    const decisions = database.prepare("SELECT repertoire_id, choice, note FROM opening_preparation_decisions WHERE repertoire_id = ?")
      .all(preparedTarget.repertoire.id);
    expect(decisions).toEqual([expect.objectContaining({ choice: "line", note })]);
    let exercise = (await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${preparedTarget.repertoire.id}/lines/${preparedTarget.lineId}/reviews/start` })).json();
    for (let index = 0; index < 3 && !exercise.preparationNote; index++) {
      expect(exercise.kind).toBe("exercise");
      await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${exercise.sessionId}/move`,
        payload: { moveUci: exercise.acceptedMoves[0].moveUci, queueEntryId: exercise.queueEntryId } });
      exercise = (await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${exercise.sessionId}/continue`, payload: { queueEntryId: exercise.queueEntryId } })).json();
    }
    expect(exercise.preparationNote).toBe(note);
    expect(database.pragma("foreign_key_check")).toEqual([]);
    database.close();
  });

  it("keeps missing, small and stale Explorer samples uncertain and rejects invalid preparation decisions", async () => {
    let mode: "missing" | "small" | "failure" = "missing";
    globalThis.fetch = (async () => {
      if (mode === "failure") throw new Error("Explorer offline");
      return new Response(JSON.stringify({ white: mode === "small" ? 10 : 500, draws: 0, black: 0,
        moves: mode === "small" ? [{ uci: "d7d6", san: "d6", white: 1, draws: 0, black: 0 }] : [] }), { status: 200 });
    }) as typeof fetch;
    const appConfig = config(false); appConfig.lichessApiToken = "test-token";
    const app = await buildApp(appConfig); apps.push(app);
    await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: ITALIAN_OPPONENT_DEVIATION, playerName: "Alice" } });
    await app.inject({ method: "PATCH", url: "/api/v1/openings/preferences", payload: { ratingGroup: 1600, platform: "lichess", useExplorer: true } });
    const group = (await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" })).json().groups[0];
    const target = { fen: group.opening.departure.fenBefore, opponentMoveUci: "d7d6", learnerColor: "white", groupKey: group.key, refresh: true };
    const missing = (await app.inject({ method: "POST", url: "/api/v1/openings/preparation/assess", payload: target })).json();
    expect(missing).toMatchObject({ priority: "unknown", frequency: { status: "unknown", percent: null } });
    mode = "small";
    const small = (await app.inject({ method: "POST", url: "/api/v1/openings/preparation/assess", payload: target })).json();
    expect(small).toMatchObject({ priority: "unknown", frequency: { status: "small_sample", percent: 10 } });
    const database = new BetterSqlite3(appConfig.databasePath);
    database.prepare("UPDATE opening_explorer_cache SET fetched_at = '2020-01-01T00:00:00.000Z'").run();
    mode = "failure";
    const stale = (await app.inject({ method: "POST", url: "/api/v1/openings/preparation/assess", payload: target })).json();
    expect(stale.frequency.stale).toBe(true); expect(stale.priority).toBe("unknown");
    for (const payload of [{ choice: "idea", note: " " }, { choice: "line", note: "Not actually saved" }]) {
      expect((await app.inject({ method: "PATCH", url: `/api/v1/openings/game-inbox/${group.key}/preparation`, payload })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: "POST", url: "/api/v1/openings/preparation/assess", payload: { fen: new Chess().fen(), opponentMoveUci: "e2e4", learnerColor: "white" } })).statusCode).toBe(400);
    await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: '[White "Other"]\n[Black "Bob"]\n[Result "*"]\n\n1. e4 e5 *', playerName: "Other" } });
    const otherProfile = (await app.inject({ method: "GET", url: "/api/v1/profiles" })).json().profiles.find((profile: { displayName: string }) => profile.displayName === "Other");
    await app.inject({ method: "POST", url: `/api/v1/profiles/${otherProfile.id}/activate` });
    expect((await app.inject({ method: "PATCH", url: `/api/v1/openings/game-inbox/${group.key}/preparation`, payload: { choice: "idea", note: "Private" } })).statusCode).toBe(400);
    expect(database.prepare("SELECT COUNT(*) FROM opening_preparation_decisions").pluck().get()).toBe(0);
    database.close();
  });

  it("reconsiders repeated encounters while preserving a deliberate no-line choice", async () => {
    const settings = config(false);
    const app = await buildApp(settings); apps.push(app);
    await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: ITALIAN_OPPONENT_DEVIATION, playerName: "Alice" } });
    const first = (await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" })).json().groups[0];
    await app.inject({ method: "PATCH", url: `/api/v1/openings/game-inbox/${first.key}/preparation`, payload: { choice: "unprepared", note: "Use development principles." } });
    for (const opponent of ["Carol", "Dan"]) {
      const pgn = ITALIAN_OPPONENT_DEVIATION.replace('[Black "Bob"]', `[Black "${opponent}"]`)
        .replace("d6 *", opponent === "Carol" ? "d6 3. d4 *" : "d6 3. Bc4 *");
      const imported = await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: { pgn, playerName: "Alice" } });
      expect(imported.json().imported).toBe(1);
    }
    const repeated = (await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" })).json().groups[0];
    expect(repeated).toMatchObject({ key: first.key, occurrenceCount: 3, unreviewedCount: 2,
      preparation: { priority: "high", personal: { occurrences: 3 }, decision: { choice: "unprepared", note: "Use development principles." } } });
    const database = new BetterSqlite3(settings.databasePath);
    const reviewsBefore = database.prepare("SELECT COUNT(*) FROM opening_review_sessions").pluck().get();
    expect(reviewsBefore).toBe(0);
    const deleted = await app.inject({ method: "DELETE", url: `/api/v1/openings/repertoires/${first.opening.repertoire.id}` });
    expect(deleted.statusCode).toBe(200);
    expect(database.prepare("SELECT COUNT(*) FROM opening_preparation_decisions").pluck().get()).toBe(0);
    expect(database.prepare("SELECT COUNT(*) FROM games").pluck().get()).toBe(3);
    expect(database.pragma("foreign_key_check")).toEqual([]);
    database.close();
  });

  it("starts with an empty opening library without silently restoring starter repertoires", async () => {
    const settings = config(false, false);
    const app = await buildApp(settings);
    apps.push(app);
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json()).toEqual({ repertoires: [] });
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/reviews/recommended" })).json()).toMatchObject({ available: false });
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/progress" })).json()).toMatchObject({ totalLines: 0, lines: [] });
    await app.close();
    const restarted = await buildApp(settings);
    apps.push(restarted);
    expect((await restarted.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json()).toEqual({ repertoires: [] });
  });

  it("deletes built-in lines without restoring them after a restart", async () => {
    const settings = config(false);
    const app = await buildApp(settings);
    apps.push(app);
    const repertoireId = "repertoire.white-e4-principled";
    const before = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    const lines = before.chapters.flatMap((chapter: { lines: Array<{ id: string }> }) => chapter.lines);
    await app.inject({ method: "PATCH", url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lines[0].id}/archive`, payload: { archived: true } });
    const removed = await app.inject({ method: "DELETE", url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lines[0].id}` });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().detail.chapters.flatMap((chapter: { lines: Array<{ id: string }> }) => chapter.lines)).toHaveLength(lines.length - 1);
    await app.close();
    const restarted = await buildApp(settings);
    apps.push(restarted);
    const after = (await restarted.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    expect(after.chapters.flatMap((chapter: { lines: Array<{ id: string }> }) => chapter.lines).map((line: { id: string }) => line.id)).not.toContain(lines[0].id);
    const db = new BetterSqlite3(settings.databasePath);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    db.close();
  });

  it("clears the confirmed library including archives but keeps games, jobs and preferences", async () => {
    const settings = config(false);
    const app = await buildApp(settings);
    apps.push(app);
    await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: FOOLS_MATE, playerName: "Alice" } });
    await requestAllAnalysis(app);
    const preferences = (await app.inject({ method: "GET", url: "/api/v1/openings/preferences" })).json();
    await app.inject({ method: "POST", url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start", payload: { mode: "new" } });
    await app.inject({ method: "PATCH", url: "/api/v1/openings/repertoires/repertoire.black-modern-e4/archive", payload: { archived: true } });
    const snapshot = (await app.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json().repertoires.map((repertoire: { id: string }) => repertoire.id);
    expect((await app.inject({ method: "POST", url: "/api/v1/openings/library/delete", payload: { repertoireIds: snapshot, confirmed: false } })).statusCode).toBe(400);
    await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: { pgn: OPENING_REPERTOIRE_PGN, learnerColor: "white", ownershipConfirmed: true } });
    expect((await app.inject({ method: "POST", url: "/api/v1/openings/library/delete", payload: { repertoireIds: snapshot, confirmed: true } })).statusCode).toBe(400);
    const catalogue = (await app.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json();
    expect(catalogue.repertoires).toHaveLength(3);
    const ids = catalogue.repertoires.map((repertoire: { id: string }) => repertoire.id);
    const deleted = await app.inject({ method: "POST", url: "/api/v1/openings/library/delete", payload: { repertoireIds: ids, confirmed: true } });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().deletedRepertoireIds.sort()).toEqual(ids.sort());
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json()).toEqual({ repertoires: [] });
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/reviews/active" })).json()).toBeNull();
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/preferences" })).json()).toEqual(preferences);
    const db = new BetterSqlite3(settings.databasePath);
    for (const table of ["opening_imports", "opening_moves", "opening_review_items", "opening_move_review_cards", "opening_review_sessions", "opening_lesson_attempts"]) {
      expect(db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0);
    }
    expect(db.prepare("SELECT COUNT(*) FROM games").pluck().get()).toBe(1);
    expect(db.prepare("SELECT COUNT(*) FROM jobs").pluck().get()).toBeGreaterThan(0);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    db.close();
    await app.close();
    const restarted = await buildApp(settings);
    apps.push(restarted);
    expect((await restarted.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json()).toEqual({ repertoires: [] });
  });

  it("rolls back every repertoire deletion if clearing the library fails part-way through", async () => {
    const settings = config(false);
    const app = await buildApp(settings);
    apps.push(app);
    const ids = (await app.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json().repertoires.map((repertoire: { id: string }) => repertoire.id).sort();
    const db = new BetterSqlite3(settings.databasePath);
    db.exec("CREATE TRIGGER reject_library_delete BEFORE DELETE ON opening_repertoires WHEN OLD.id = 'repertoire.white-e4-principled' BEGIN SELECT RAISE(ABORT, 'test deletion failure'); END;");
    db.close();
    const failed = await app.inject({ method: "POST", url: "/api/v1/openings/library/delete", payload: { repertoireIds: ids, confirmed: true } });
    expect(failed.statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json().repertoires.map((repertoire: { id: string }) => repertoire.id).sort()).toEqual(ids);
  });

  it("can re-import a repertoire export containing multiple practice lines", async () => {
    const app = await buildApp(config(false, false));
    apps.push(app);
    const repertoireId = (await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: OPENING_REPERTOIRE_PGN, learnerColor: "black", ownershipConfirmed: true,
    } })).json().repertoireIds[0];
    const exported = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/export.pgn` });
    const preview = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn/preview", payload: { pgn: exported.body, learnerColor: "black" } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().lineCount).toBe(2);
  });

  it("previews and confirms a PGN source update through the API without creating another repertoire", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const imported = (await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: OPENING_REPERTOIRE_PGN, learnerColor: "white", sourceTitle: "My French notes", ownershipConfirmed: true,
    } })).json();
    const repertoireId = imported.repertoireIds[0];
    const base = `/api/v1/openings/repertoires/${repertoireId}`;
    const updatedPgn = OPENING_REPERTOIRE_PGN.replace("Black builds a solid centre.", "Black prepares to challenge the centre.").replace("3. Nc3 *", "3. Nc3 Nf6 4. e5 *");
    const preview = await app.inject({ method: "POST", url: `${base}/updates/preview`, payload: { pgn: updatedPgn } });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ extendedLines: 1, updatedNotes: 1 });
    const payload = { previewId: preview.json().previewId, ownershipConfirmed: true };
    expect((await app.inject({ method: "POST", url: `${base}/updates`, payload: { ...payload, ownershipConfirmed: false } })).statusCode).toBe(400);
    const applied = await app.inject({ method: "POST", url: `${base}/updates`, payload });
    expect(applied.statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `${base}/updates`, payload })).json()).toEqual(applied.json());
    const detail = (await app.inject({ method: "GET", url: base })).json();
    expect(detail.chapters[0].lines).toHaveLength(2);
    expect(detail.chapters[0].lines[0].moves.at(-1).moveSan).toBe("e5");
    const catalogue = (await app.inject({ method: "GET", url: "/api/v1/openings/catalog" })).json();
    expect(catalogue.repertoires.filter((repertoire: { origin: string }) => repertoire.origin === "imported")).toHaveLength(1);
  });

  it("refreshes a private study once and applies its preview without downloading again", async () => {
    const settings = config(false);
    settings.lichessApiToken = "test-private-study-token";
    const pgn = '[Event "Private Italian"]\n[ChapterName "Italian"]\n[ChapterURL "https://lichess.org/study/abcdefgh/ABCDEFGH"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 *';
    let downloads = 0;
    globalThis.fetch = async (url, options) => {
      expect(String(url)).toContain("variations=true");
      expect(options?.headers).toMatchObject({ Authorization: "Bearer test-private-study-token" });
      downloads += 1;
      return new Response(pgn.replace("2. Nf3 *", "2. Nf3 Nc6 3. Bc4 *"));
    };
    const app = await buildApp(settings);
    apps.push(app);
    const repertoireId = (await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn, learnerColor: "white", sourceType: "lichess_study", sourceTitle: "https://lichess.org/study/abcdefgh", ownershipConfirmed: true,
    } })).json().repertoireIds[0];
    const base = `/api/v1/openings/repertoires/${repertoireId}/updates`;
    const preview = await app.inject({ method: "POST", url: `${base}/preview`, payload: { studyUrl: "https://lichess.org/study/abcdefgh" } });
    expect(preview.statusCode).toBe(200);
    const applied = await app.inject({ method: "POST", url: base, payload: { previewId: preview.json().previewId, ownershipConfirmed: true } });
    expect(applied.statusCode).toBe(200);
    expect(downloads).toBe(1);
  });

  it("finishes a short assisted drill instead of immediately repeating the shown answer forever", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const imported = (await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "One move"]\n[Result "*"]\n\n1. e4 *', learnerColor: "white", name: "One move",
      sourceType: "self_authored", sourceTitle: "My notes", ownershipConfirmed: true,
    } })).json();
    const started = (await app.inject({ method: "POST",
      url: `/api/v1/openings/repertoires/${imported.repertoireIds[0]}/reviews/start` })).json();
    const shown = (await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${started.sessionId}/reveal` })).json();
    expect(shown).toMatchObject({ outcome: "learning", lapseQueued: false });
    const completed = (await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${started.sessionId}/continue`,
      payload: { queueEntryId: started.queueEntryId } })).json();
    expect(completed).toMatchObject({ kind: "complete", introduced: 1, remembered: 0 });
  });

  it("persists requested hints and move reveals without completing the answer", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const started = (await app.inject({ method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start", payload: { mode: "new" } })).json();
    for (const kind of ["piece", "move"]) {
      const help = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${started.sessionId}/help`,
        payload: { kind, queueEntryId: started.queueEntryId } });
      expect(help.statusCode).toBe(200);
      expect(help.json()).toMatchObject({ kind: "exercise", assistance: { pieceHint: true, moveShown: kind === "move" } });
    }
    const restored = (await app.inject({ method: "GET", url: "/api/v1/openings/reviews/active" })).json();
    expect(restored).toMatchObject({ kind: "exercise", assistance: { pieceHint: true, moveShown: true } });
    const answer = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${started.sessionId}/move`,
      payload: { moveUci: "e2e4", assisted: false, queueEntryId: started.queueEntryId } });
    expect(answer.json()).toMatchObject({ outcome: "learning", assisted: true, revealed: true });
    const repeated = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${started.sessionId}/move`,
      payload: { moveUci: "e2e4", queueEntryId: started.queueEntryId } });
    expect(repeated.json()).toEqual(answer.json());
    const first = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${started.sessionId}/continue`,
      payload: { queueEntryId: started.queueEntryId } });
    const retry = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${started.sessionId}/continue`,
      payload: { queueEntryId: started.queueEntryId } });
    expect(retry.json()).toEqual(first.json());
  });

  it("credits the actual alternative move without mastering another branch", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const imported = (await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: OPENING_REPERTOIRE_PGN, learnerColor: "black", name: "Branch evidence", sourceType: "self_authored",
      sourceTitle: "My notes", ownershipConfirmed: true,
    } })).json();
    const repertoireId = imported.repertoireIds[0];
    const detail = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    const lines = detail.chapters.flatMap((chapter: { lines: Array<{ id: string; moves: Array<{ moveUci: string; id: string }> }> }) => chapter.lines);
    const branch = lines.find((line: { moves: Array<{ moveUci: string }> }) => line.moves.some((move) => move.moveUci === "c7c5"));
    const main = lines.find((line: { moves: Array<{ moveUci: string }> }) => line.moves.some((move) => move.moveUci === "d7d5"));
    const start = (await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${repertoireId}/lines/${branch.id}/reviews/start` })).json();
    await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${start.sessionId}/move`, payload: { moveUci: "e7e6" } });
    const position = (await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${start.sessionId}/continue` })).json();
    const db = new BetterSqlite3(appConfig.databasePath);
    const c5 = branch.moves.find((move: { moveUci: string }) => move.moveUci === "c7c5");
    const d5 = main.moves.find((move: { moveUci: string }) => move.moveUci === "d7d5");
    db.prepare("UPDATE opening_move_annotations SET summary = 'My c5 explanation' WHERE move_id = ?").run(c5.id);
    // Convert this queue entry to position recall, where both saved moves are accepted.
    db.prepare("UPDATE opening_review_queue SET expected_move_id = NULL, source_line_id = NULL WHERE id = ?").run(position.queueEntryId);
    const feedback = (await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${start.sessionId}/move`, payload: { moveUci: "c7c5" } })).json();
    expect(feedback).toMatchObject({ outcome: "remembered", repertoireMove: { moveId: c5.id, moveUci: "c7c5" },
      explanation: { summary: "My c5 explanation" } });
    expect(db.prepare("SELECT repetitions FROM opening_move_review_cards WHERE move_id = ?").pluck().get(c5.id)).toBe(1);
    expect(db.prepare("SELECT repetitions FROM opening_move_review_cards WHERE move_id = ?").pluck().get(d5.id)).toBeUndefined();
    const progress = (await app.inject({ method: "GET", url: "/api/v1/openings/progress" })).json();
    expect(progress.lines.find((line: { lineId: string }) => line.lineId === branch.id)).toMatchObject({ accuracyPercent: 100, mastered: 0 });
    db.close();
  });

  it("reuses game matches until the repertoire graph or archive state changes", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: ITALIAN_DEVIATION, playerName: "Alice" } });
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" })).statusCode).toBe(200);
    const db = new BetterSqlite3(appConfig.databasePath);
    const before = db.prepare("SELECT id FROM game_opening_matches ORDER BY id").pluck().all();
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" })).statusCode).toBe(200);
    expect(db.prepare("SELECT id FROM game_opening_matches ORDER BY id").pluck().all()).toEqual(before);
    await app.inject({ method: "PATCH", url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/archive", payload: { archived: true } });
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" })).statusCode).toBe(200);
    expect(db.prepare("SELECT id FROM game_opening_matches WHERE repertoire_id = 'repertoire.white-e4-principled'").all()).toEqual([]);
    db.close();
  });

  it("varies bounded line rehearsals and rejects archived repertoires", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const start = async () => app.inject({ method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/tree/start" });
    const first = (await start()).json();
    const second = (await start()).json();
    expect(first.lineRun.lineId).not.toBe(second.lineRun.lineId);
    expect(second.totalPositions).toBeLessThanOrEqual(8);
    await app.inject({ method: "PATCH", url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/archive", payload: { archived: true } });
    expect((await start()).statusCode).toBe(400);
  });

  it("stores the player's practical opening context", async () => {
    const appConfig = config(false);
    appConfig.lichessApiToken = "opening-context-token";
    const app = await buildApp(appConfig);
    apps.push(app);

    expect((await app.inject({ method: "GET", url: "/api/v1/openings/preferences" })).json()).toMatchObject({
      configured: false,
      ratingGroup: 1600,
      platform: "not_sure",
      useExplorer: false,
      explorerAvailable: true,
    });

    const saved = await app.inject({
      method: "PATCH",
      url: "/api/v1/openings/preferences",
      payload: { ratingGroup: 1400, platform: "lichess", useExplorer: true },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      configured: true,
      ratingGroup: 1400,
      platform: "lichess",
      useExplorer: true,
      explorerAvailable: true,
      updatedAt: expect.any(String),
    });
    expect((await app.inject({ method: "GET", url: "/api/v1/openings/preferences" })).json())
      .toMatchObject(saved.json());

    expect((await app.inject({
      method: "PATCH",
      url: "/api/v1/openings/preferences",
      payload: { ratingGroup: 1500, platform: "lichess", useExplorer: true },
    })).statusCode).toBe(400);
  });

  it("keeps practical frequencies off when no Lichess token is configured", async () => {
    const app = await buildApp(config(false));
    apps.push(app);

    expect((await app.inject({ method: "GET", url: "/api/v1/openings/preferences" })).json()).toMatchObject({
      useExplorer: false,
      explorerAvailable: false,
    });

    const response = await app.inject({
      method: "PATCH",
      url: "/api/v1/openings/preferences",
      payload: { ratingGroup: 1600, platform: "lichess", useExplorer: true },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: "Add LICHESS_API_TOKEN to Docker before enabling practical frequencies",
    });
  });

  it("serves the independently authored opening preview catalog", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const response = await app.inject({ method: "GET", url: "/api/v1/openings/catalog" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      repertoires: expect.arrayContaining([expect.objectContaining({
        id: "repertoire.white-e4-principled",
        learnerColor: "white",
        firstMoveSan: "e4",
        status: "published",
        chapterCount: 7,
      })]),
    });
  });

  it("exposes every named opening line and can practise a selected branch", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const detail = await app.inject({
      method: "GET",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled",
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      repertoire: {
        id: "repertoire.white-e4-principled",
        learnerColor: "white",
        origin: "built_in",
      },
      chapters: expect.arrayContaining([expect.objectContaining({
        title: expect.any(String),
        lines: expect.arrayContaining([expect.objectContaining({
          id: expect.any(String),
          sanSequence: expect.stringMatching(/^1\. e4/),
          moves: expect.arrayContaining([expect.objectContaining({
            moveUci: "e2e4",
            role: "learner",
            fenBefore: expect.any(String),
            fenAfter: expect.any(String),
          })]),
        })]),
      })]),
    });
    const body = detail.json() as { chapters: Array<{ lines: Array<{ id: string; title: string }> }> };
    const selected = body.chapters.flatMap((chapter) => chapter.lines).at(-1)!;
    const started = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/repertoire.white-e4-principled/lines/${selected.id}/lessons/start`,
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ lineTitle: selected.title, learnerColor: "white" });
  });

  it("previews, privately imports, and deduplicates a trainable opening PGN", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const payload = {
      pgn: OPENING_REPERTOIRE_PGN,
      learnerColor: "black",
      name: "My French",
      sourceType: "book_notes",
      sourceTitle: "Private reading notes",
      ownershipConfirmed: true,
    };
    const preview = await app.inject({
      method: "POST",
      url: "/api/v1/openings/imports/pgn/preview",
      payload,
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      suggestedName: "My French",
      learnerColors: ["black"],
      firstMoveSan: "e4",
      chapterCount: 1,
      lineCount: 2,
    });

    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload });
    expect(imported.statusCode).toBe(200);
    expect(imported.json()).toMatchObject({ imported: 1, duplicates: 0 });
    const repertoireId = (imported.json() as { repertoireIds: string[] }).repertoireIds[0]!;

    const catalog = await app.inject({ method: "GET", url: "/api/v1/openings/catalog" });
    expect(catalog.json()).toMatchObject({
      repertoires: expect.arrayContaining([
        expect.objectContaining({
          id: repertoireId,
          name: "My French",
          learnerColor: "black",
          origin: "imported",
          sourceTitle: "Private reading notes",
        }),
      ]),
    });
    const started = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lessons/start`,
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ learnerColor: "black", opponentMove: { moveSan: "e4" } });
    const attemptId = (started.json() as { attemptId: string }).attemptId;
    const firstMove = await app.inject({
      method: "POST", url: `/api/v1/openings/lessons/${attemptId}/move`, payload: { moveUci: "e7e6" },
    });
    expect(firstMove.json()).toMatchObject({
      whyOptions: [{ value: "imported_note" }],
      message: expect.stringMatching(/personal note/i),
    });
    await app.inject({
      method: "POST", url: `/api/v1/openings/lessons/${attemptId}/why`, payload: { concept: "imported_note" },
    });
    await app.inject({ method: "POST", url: `/api/v1/openings/lessons/${attemptId}/continue` });
    const secondMove = await app.inject({
      method: "POST", url: `/api/v1/openings/lessons/${attemptId}/move`, payload: { moveUci: "d7d5" },
    });
    expect(secondMove.json()).toMatchObject({
      whyOptions: [{ value: "missing_explanation" }],
      message: expect.stringMatching(/reason has not been written/i),
    });
    await app.inject({
      method: "POST", url: `/api/v1/openings/lessons/${attemptId}/why`, payload: { concept: "missing_explanation" },
    });
    const completed = await app.inject({ method: "POST", url: `/api/v1/openings/lessons/${attemptId}/continue` });
    expect(completed.json()).toMatchObject({ kind: "complete" });

    const nextLine = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lessons/start`,
    });
    expect(nextLine.json()).toMatchObject({ lineTitle: "Variation 2" });

    const duplicate = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload });
    expect(duplicate.json()).toMatchObject({ imported: 0, duplicates: 1 });
  });

  it("authenticates, previews, and imports a private multi-chapter Lichess Study", async () => {
    const authorizationHeaders: Array<string | null> = [];
    globalThis.fetch = (async (input, init) => {
      expect(String(input)).toBe("https://lichess.org/api/study/abcdefgh.pgn?comments=true&variations=true&clocks=false");
      authorizationHeaders.push(new Headers(init?.headers).get("Authorization"));
      return new Response(PRIVATE_LICHESS_STUDY_PGN, {
        status: 200,
        headers: { "Content-Type": "application/x-chess-pgn" },
      });
    }) as typeof fetch;
    const appConfig = config(false);
    appConfig.lichessApiToken = "private-study-token";
    const app = await buildApp(appConfig);
    apps.push(app);

    const preview = await app.inject({
      method: "POST",
      url: "/api/v1/openings/imports/lichess/preview",
      payload: {
        studyUrl: "https://lichess.org/study/abcdefgh",
        learnerColor: "white",
      },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      suggestedName: "My Private Study",
      chapterCount: 2,
      lineCount: 3,
      chapters: [
        expect.objectContaining({ title: "Italian", lineCount: 2 }),
        expect.objectContaining({ title: "Caro-Kann", lineCount: 1 }),
      ],
    });

    const imported = await app.inject({
      method: "POST",
      url: "/api/v1/openings/imports/lichess",
      payload: {
        studyUrl: "https://lichess.org/study/abcdefgh",
        learnerColor: "white",
        selectedChapterIndexes: [0, 1],
        ownershipConfirmed: true,
      },
    });
    expect(imported.statusCode).toBe(200);
    expect(imported.json()).toMatchObject({ imported: 1, duplicates: 0 });
    const repertoireId = (imported.json() as { repertoireIds: string[] }).repertoireIds[0]!;
    const detail = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` });
    expect(detail.json()).toMatchObject({
      repertoire: { name: "My Private Study", sourceTitle: "https://lichess.org/study/abcdefgh" },
      chapters: [
        expect.objectContaining({ title: "Italian", lines: expect.arrayContaining([expect.objectContaining({ title: "Variation 2" })]) }),
        expect.objectContaining({ title: "Caro-Kann" }),
      ],
    });
    const importedDetail = detail.json() as { chapters: Array<{ title: string; lines: Array<{ id: string; title: string }> }> };
    const italianVariation = importedDetail.chapters
      .find((chapter) => chapter.title === "Italian")?.lines
      .find((line) => line.title === "Variation 2");
    expect(italianVariation).toBeDefined();
    const practice = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${italianVariation!.id}/lessons/start`,
    });
    expect(practice.statusCode).toBe(200);
    expect(practice.json()).toMatchObject({
      repertoire: { name: "My Private Study" },
      chapter: { title: "Italian" },
      lineTitle: "Variation 2",
      learnerColor: "white",
    });
    expect(authorizationHeaders).toEqual(["Bearer private-study-token", "Bearer private-study-token"]);
  });

  it("edits a private repertoire without overwriting its original line", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const imported = await app.inject({
      method: "POST",
      url: "/api/v1/openings/imports/pgn",
      payload: {
        pgn: OPENING_REPERTOIRE_PGN,
        learnerColor: "black",
        name: "Editable French",
        sourceType: "self_authored",
        sourceTitle: "My board",
        ownershipConfirmed: true,
      },
    });
    const repertoireId = (imported.json() as { repertoireIds: string[] }).repertoireIds[0]!;
    const before = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` });
    const beforeBody = before.json() as {
      repertoire: { editable: boolean };
      chapters: Array<{ lines: Array<{ id: string; moves: Array<{ id: string }> }> }>;
    };
    expect(beforeBody.repertoire.editable).toBe(true);
    const originalLine = beforeBody.chapters[0]!.lines[0]!;
    const originalLineCount = beforeBody.chapters[0]!.lines.length;

    const branched = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${originalLine.id}/moves`,
      payload: { afterPly: 2, moveUci: "c2c4", branchTitle: "French with c4", summary: "Challenges the centre immediately." },
    });
    expect(branched.statusCode).toBe(200);
    expect(branched.json()).toMatchObject({ createdBranch: true, message: expect.stringMatching(/original line is unchanged/i) });
    const branchBody = branched.json() as {
      lineId: string;
      detail: { chapters: Array<{ lines: Array<{ id: string; title: string; moves: Array<{ id: string; moveUci: string; explanation: { summary: string } }> }> }> };
    };
    expect(branchBody.detail.chapters[0]!.lines).toHaveLength(originalLineCount + 1);
    expect(branchBody.detail.chapters[0]!.lines.find((line) => line.id === originalLine.id)!.moves).toHaveLength(5);
    const branch = branchBody.detail.chapters[0]!.lines.find((line) => line.id === branchBody.lineId)!;
    expect(branch.moves.map((move) => move.moveUci)).toEqual(["e2e4", "e7e6", "c2c4"]);

    const changedMove = branch.moves[2]!;
    const explained = await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/${repertoireId}/moves/${changedMove.id}/explanation`,
      payload: { summary: "Claims space and asks Black how the centre will be defended." },
    });
    expect(explained.statusCode).toBe(200);
    expect(explained.json()).toMatchObject({
      chapters: expect.arrayContaining([expect.objectContaining({
        lines: expect.arrayContaining([expect.objectContaining({
          id: branch.id,
          moves: expect.arrayContaining([expect.objectContaining({
            id: changedMove.id,
            explanation: expect.objectContaining({ summary: "Claims space and asks Black how the centre will be defended." }),
          })]),
        })]),
      })]),
    });
  });

  it("archives built-in opening material without deleting its lines or progress", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const repertoireId = "repertoire.white-e4-principled";
    const before = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` });
    const beforeBody = before.json() as {
      chapters: Array<{ lines: Array<{ id: string; archived: boolean }> }>;
    };
    const lines = beforeBody.chapters.flatMap((chapter) => chapter.lines);
    const lineId = lines[0]!.id;
    const progressBefore = (await app.inject({ method: "GET", url: "/api/v1/openings/progress" })).json() as {
      totalLines: number;
    };

    const archivedLine = await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lineId}/archive`,
      payload: { archived: true },
    });
    expect(archivedLine.statusCode).toBe(200);
    expect(archivedLine.json()).toMatchObject({
      entity: "line",
      id: lineId,
      archived: true,
      detail: { chapters: expect.arrayContaining([expect.objectContaining({
        lines: expect.arrayContaining([expect.objectContaining({ id: lineId, archived: true })]),
      })]) },
    });
    const catalogWithLineArchived = await app.inject({ method: "GET", url: "/api/v1/openings/catalog" });
    expect(catalogWithLineArchived.json()).toMatchObject({
      repertoires: expect.arrayContaining([expect.objectContaining({
        id: repertoireId,
        activeLineCount: lines.length - 1,
        archivedLineCount: 1,
      })]),
    });
    const progressAfter = (await app.inject({ method: "GET", url: "/api/v1/openings/progress" })).json() as {
      totalLines: number;
    };
    expect(progressAfter.totalLines).toBe(progressBefore.totalLines - 1);
    expect((await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lineId}/lessons/start`,
    })).statusCode).toBe(400);

    expect((await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lineId}/archive`,
      payload: { archived: false },
    })).json()).toMatchObject({ archived: false });
    expect((await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/${repertoireId}/archive`,
      payload: { archived: true },
    })).json()).toMatchObject({ entity: "repertoire", archived: true });
    const catalogArchived = await app.inject({ method: "GET", url: "/api/v1/openings/catalog" });
    expect(catalogArchived.json()).toMatchObject({
      repertoires: expect.arrayContaining([expect.objectContaining({ id: repertoireId, archived: true })]),
    });
    expect((await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/reviews/start`,
      payload: { mode: "new" },
    })).statusCode).toBe(400);
    expect((await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/${repertoireId}/archive`,
      payload: { archived: false },
    })).json()).toMatchObject({ archived: false });
    const restored = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` });
    expect((restored.json() as typeof beforeBody).chapters.flatMap((chapter) => chapter.lines)).toHaveLength(lines.length);
  });

  it("renames, reorders, exports and immediately undoes changes to a personal repertoire", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const imported = await app.inject({
      method: "POST",
      url: "/api/v1/openings/imports/pgn",
      payload: {
        pgn: OPENING_REPERTOIRE_PGN,
        learnerColor: "black",
        name: "Editable French",
        sourceType: "self_authored",
        sourceTitle: "My board",
        ownershipConfirmed: true,
      },
    });
    const repertoireId = (imported.json() as { repertoireIds: string[] }).repertoireIds[0]!;
    const detail = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` });
    const lines = (detail.json() as {
      chapters: Array<{ lines: Array<{ id: string; title: string; priority: number; moves: Array<{ id: string }> }> }>;
    }).chapters[0]!.lines;
    const firstLine = lines[0]!;
    const secondLine = lines[1]!;

    const renamed = await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/${repertoireId}`,
      payload: { name: "My Dependable French" },
    });
    expect(renamed.json()).toMatchObject({ detail: { repertoire: { name: "My Dependable French" } } });
    const reordered = await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${secondLine.id}`,
      payload: { title: "Advance option", direction: "earlier" },
    });
    expect(reordered.statusCode).toBe(200);
    const reorderedLines = (reordered.json() as {
      detail: { chapters: Array<{ lines: Array<{ id: string; title: string }> }> };
    }).detail.chapters[0]!.lines;
    expect(reorderedLines[0]).toMatchObject({ id: secondLine.id, title: "Advance option" });

    const added = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${firstLine.id}/moves`,
      payload: { afterPly: 5, moveUci: "c7c5", summary: "Challenge White's centre." },
    });
    expect(added.statusCode).toBe(200);
    const addedBody = added.json() as { moveId: string; createdBranch: boolean };
    expect(addedBody).toMatchObject({ moveId: expect.any(String), createdBranch: false });
    const undone = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${firstLine.id}/moves/undo`,
      payload: { moveId: addedBody.moveId },
    });
    expect(undone.statusCode).toBe(200);
    expect(undone.json()).toMatchObject({ lineId: firstLine.id, message: expect.stringMatching(/c5 was removed/i) });

    expect((await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${secondLine.id}/archive`,
      payload: { archived: true },
    })).statusCode).toBe(200);
    const exported = await app.inject({
      method: "GET",
      url: `/api/v1/openings/repertoires/${repertoireId}/export.pgn`,
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers["content-type"]).toContain("application/x-chess-pgn");
    expect(exported.headers["content-disposition"]).toContain("my-dependable-french.pgn");
    expect(exported.body).toContain('[Event "My Dependable French"]');
    expect(exported.body).toContain('[%tbline Advance%20option]');
    expect(exported.body).not.toContain("Challenge White's centre");
  });

  it("deletes a personal line safely and can remove the whole repertoire to start again", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const imported = await app.inject({
      method: "POST",
      url: "/api/v1/openings/imports/pgn",
      payload: {
        pgn: OPENING_REPERTOIRE_PGN,
        learnerColor: "black",
        name: "Temporary French",
        sourceType: "self_authored",
        sourceTitle: "Temporary board",
        ownershipConfirmed: true,
      },
    });
    const repertoireId = (imported.json() as { repertoireIds: string[] }).repertoireIds[0]!;
    const detail = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` });
    const lines = (detail.json() as {
      chapters: Array<{ lines: Array<{ id: string; title: string }> }>;
    }).chapters.flatMap((chapter) => chapter.lines);
    expect(lines).toHaveLength(2);

    const review = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/reviews/start`,
      payload: { mode: "new" },
    });
    expect(review.statusCode).toBe(200);

    await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lines[1]!.id}/lessons/start`,
    });
    const deletedLine = await app.inject({
      method: "DELETE",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lines[1]!.id}`,
    });
    expect(deletedLine.statusCode).toBe(200);
    expect(deletedLine.json()).toMatchObject({
      deletedLineId: lines[1]!.id,
      nextLineId: lines[0]!.id,
      message: expect.stringMatching(/shared moves remain/i),
      detail: { chapters: [expect.objectContaining({ lines: [expect.objectContaining({ id: lines[0]!.id })] })] },
    });
    const afterLineDelete = new BetterSqlite3(appConfig.databasePath);
    expect(afterLineDelete.prepare(`
      SELECT COUNT(*)
      FROM opening_review_items ori
      JOIN opening_moves m ON m.id = ori.move_id
      WHERE ori.repertoire_id = ?
        AND NOT EXISTS (SELECT 1 FROM opening_line_moves olm WHERE olm.move_id = m.id)
    `).pluck().get(repertoireId)).toBe(0);
    expect(afterLineDelete.prepare(`
      SELECT COUNT(*) FROM opening_review_sessions
      WHERE repertoire_id = ? AND status = 'active'
    `).pluck().get(repertoireId)).toBe(0);
    afterLineDelete.close();

    const finalLine = await app.inject({
      method: "DELETE",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${lines[0]!.id}`,
    });
    expect(finalLine.statusCode).toBe(200);
    expect(finalLine.json()).toMatchObject({ deletedRepertoireId: repertoireId, detail: null, nextLineId: null });

    const protectedCourse = await app.inject({
      method: "DELETE",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled",
    });
    expect(protectedCourse.statusCode).toBe(200);
    expect(protectedCourse.json()).toMatchObject({ deletedRepertoireId: "repertoire.white-e4-principled" });

    const deletedRepertoire = await app.inject({
      method: "DELETE",
      url: "/api/v1/openings/repertoires/repertoire.black-modern-e4",
    });
    expect(deletedRepertoire.statusCode).toBe(200);
    expect(deletedRepertoire.json()).toMatchObject({
      deletedRepertoireId: "repertoire.black-modern-e4",
      message: expect.stringMatching(/imported games were kept/i),
    });
    expect((await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).statusCode).toBe(404);

    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_imports WHERE repertoire_id = ?").pluck().get(repertoireId)).toBe(0);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_lesson_attempts WHERE repertoire_id = ?").pluck().get(repertoireId)).toBe(0);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_moves WHERE repertoire_id = ?").pluck().get(repertoireId)).toBe(0);
    connection.close();
  });

  it("connects and incrementally saves public Lichess games without starting engine analysis", async () => {
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.includes("/api/user/")) {
        return new Response(JSON.stringify({ id: "alice", username: "Alice" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/games/user/")) {
        return new Response(FOOLS_MATE, {
          status: 200,
          headers: { "Content-Type": "application/x-chess-pgn" },
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    }) as typeof fetch;
    const app = await buildApp(config(false));
    apps.push(app);

    const connected = await app.inject({
      method: "POST", url: "/api/v1/lichess/connect", payload: { username: "alice" },
    });
    expect(connected.statusCode).toBe(200);
    expect(connected.json()).toMatchObject({ connected: true, username: "Alice", tokenConfigured: false });

    const synced = await app.inject({
      method: "POST", url: "/api/v1/lichess/sync", payload: { maxGames: 25 },
    });
    expect(synced.statusCode).toBe(200);
    expect(synced.json()).toMatchObject({ imported: 1, duplicates: 0, jobId: null });
    const games = await app.inject({ method: "GET", url: "/api/v1/games" });
    expect(games.json()).toMatchObject({ games: [expect.objectContaining({ white: "Alice", playerColor: "white" })] });

    const duplicate = await app.inject({
      method: "POST", url: "/api/v1/lichess/sync", payload: { maxGames: 25 },
    });
    expect(duplicate.json()).toMatchObject({ imported: 0, duplicates: 1, jobId: null });
  });

  it("reports practical opening gaps and reuses cached explorer data", async () => {
    let explorerCalls = 0;
    globalThis.fetch = (async (input) => {
      expect(String(input)).toContain("https://explorer.lichess.org/lichess");
      explorerCalls += 1;
      return new Response(JSON.stringify({
        white: 55,
        draws: 10,
        black: 35,
        moves: [
          { uci: "e7e5", san: "e5", white: 40, draws: 8, black: 32 },
          { uci: "c7c5", san: "c5", white: 15, draws: 2, black: 3 },
        ],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const appConfig = config(false);
    appConfig.lichessApiToken = "coverage-token";
    const app = await buildApp(appConfig);
    apps.push(app);

    const first = await app.inject({
      method: "GET",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/coverage?rating=1600",
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      ratingGroup: 1600,
      positionsChecked: expect.any(Number),
      positionsAvailable: expect.any(Number),
      coveragePercent: null, // A 100-game sample is too small for the headline estimate.
      gaps: expect.arrayContaining([expect.objectContaining({ moveUci: "e7e5", frequencyPercent: 80 })]),
    });
    const callsAfterFirst = explorerCalls;
    const second = await app.inject({
      method: "GET",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/coverage?rating=1600",
    });
    expect(second.statusCode).toBe(200);
    expect(explorerCalls - callsAfterFirst).toBeLessThanOrEqual(2);
    expect(second.json().evidence.freshPositions + second.json().evidence.smallSamplePositions)
      .toBeGreaterThanOrEqual(first.json().evidence.smallSamplePositions);
  });

  it("separates missing responses, recall and deliberately bounded preparation", async () => {
    globalThis.fetch = (async input => {
      const fen = new URL(String(input)).searchParams.get("fen")!;
      const move = new Chess(fen).moves({ verbose: true }).find(move => move.san === "e5")!;
      return new Response(JSON.stringify({ white: 600, draws: 100, black: 300,
        moves: [{ uci: `${move.from}${move.to}`, san: move.san, white: 600, draws: 100, black: 300 }] }), { status: 200 });
    }) as typeof fetch;
    const appConfig = config(false, false); appConfig.lichessApiToken = "fixture-token";
    const app = await buildApp(appConfig); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "Response absent"]\n[Result "*"]\n\n1. e4 e5 *', learnerColor: "white", name: "Response absent",
      sourceType: "self_authored", sourceTitle: "Fixture", ownershipConfirmed: true,
    } });
    const repertoireId = imported.json().repertoireIds[0];
    const path = `/api/v1/openings/repertoires/${repertoireId}/coverage`;
    const first = await app.inject({ method: "GET", url: `${path}?throughMove=2` });
    expect(first.json()).toMatchObject({ coveragePercent: 0, model: { preparedPercent: 0, missingPercent: 100, unknownPercent: 0 },
      gaps: [expect.objectContaining({ moveSan: "e5", status: "missing_response", responseSan: null })] });
    const position = first.json().positions[0];
    expect((await app.inject({ method: "PATCH", url: `${path}/boundary`, payload: { positionId: position.positionId, preparedEnough: true } })).statusCode).toBe(200);
    const bounded = await app.inject({ method: "GET", url: `${path}?local=true` });
    expect(bounded.json()).toMatchObject({ gaps: [], model: { preparedPercent: 100 }, positions: [expect.objectContaining({ boundary: true })] });
    expect((await app.inject({ method: "PATCH", url: `${path}/boundary`, payload: { positionId: "unknown", preparedEnough: true } })).statusCode).toBe(400);
    await app.inject({ method: "PATCH", url: `${path}/boundary`, payload: { positionId: position.positionId, preparedEnough: false } });
    expect((await app.inject({ method: "GET", url: `${path}?local=true` })).json().model.missingPercent).toBe(100);
    const detail = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    expect(detail.chapters[0].lines[0].moves).toHaveLength(2);
    expect((await app.inject({ method: "GET", url: `${path}?throughMove=31` })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `${path}?lineId=unknown` })).statusCode).toBe(400);
  });

  it("weights paths by opponent probabilities and does not confuse saved content with recall", async () => {
    globalThis.fetch = (async input => {
      const chess = new Chess(new URL(String(input)).searchParams.get("fen")!);
      const first = Number(chess.fen().split(" ")[5]) === 1;
      const sans = first ? ["e5", "c5"] : ["Nc6", "d6"];
      return new Response(JSON.stringify({ white: 600, draws: 100, black: 300,
        moves: sans.map(san => { const move = chess.moves({ verbose: true }).find(move => move.san === san)!;
          return { uci: `${move.from}${move.to}`, san, white: 300, draws: 50, black: 150 }; }) }), { status: 200 });
    }) as typeof fetch;
    const appConfig = config(false, false); appConfig.lichessApiToken = "fixture-token";
    const app = await buildApp(appConfig); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "Weighted coverage"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 *', learnerColor: "white", name: "Weighted coverage",
      sourceType: "self_authored", sourceTitle: "Fixture", ownershipConfirmed: true,
    } });
    const repertoireId = imported.json().repertoireIds[0];
    const result = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/coverage?throughMove=3` })).json();
    expect(result).toMatchObject({ model: { preparedPercent: 25, missingPercent: 75 },
      evidence: { totalPositions: 2, freshPositions: 2, remainingPositions: 0 } });
    expect(result.gaps).toEqual(expect.arrayContaining([expect.objectContaining({ moveSan: "Nc6", reachPercent: 25,
      status: "needs_practice", responseSan: "Bc4", recallPercent: null })]));
    const selection = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/practice-selection` })).json();
    expect(selection.lines[0].frequency.pathPercent).toBeNull(); // Practical frequencies are off by default.
    await app.inject({ method: "PATCH", url: "/api/v1/openings/preferences", payload: { ratingGroup: 1600, platform: "lichess", useExplorer: true } });
    const enabled = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/practice-selection` })).json();
    expect(enabled.lines[0].frequency).toMatchObject({ percent: 50, pathPercent: 25 });
    const target = result.gaps.find((gap: any) => gap.moveSan === "Nc6");
    const focused = await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${repertoireId}/moves/${target.responseMoveId}/reviews/start` });
    expect(focused.statusCode).toBe(200);
    expect(focused.json()).toMatchObject({ totalPositions: 1, lineRun: null, introduction: { repertoireMove: { moveUci: "f1c4" } } });
    const expected = new Chess(); for (const san of ["e4", "e5", "Nf3", "Nc6"]) expected.move(san);
    expect(focused.json().fenToMove).toBe(expected.fen());
    const answer = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${focused.json().sessionId}/move`,
      payload: { queueEntryId: focused.json().queueEntryId, moveUci: "f1c4" } });
    expect(answer.json().outcome).toBe("remembered");
    expect((await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${focused.json().sessionId}/continue`,
      payload: { queueEntryId: focused.json().queueEntryId } })).json()).toMatchObject({ kind: "complete", firstTryRemembered: 1 });
    const afterFocus = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/practice-selection` })).json();
    expect(afterFocus.lines[0]).toMatchObject({ recall: { testedDecisions: 1, recallAttempts: 1 }, fullRuns: { completed: 0 } });
    expect((await app.inject({ method: "POST", url: `/api/v1/openings/repertoires/${repertoireId}/moves/unknown/reviews/start` })).statusCode).toBe(400);
    await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: {
      playerName: "Coverage Learner", pgn: '[Event "Memory gap"]\n[White "Coverage Learner"]\n[Black "Opponent one"]\n[Result "*"]\n\n1. e4 e5 2. Nc3 *\n\n[Event "Content gap"]\n[White "Coverage Learner"]\n[Black "Opponent two"]\n[Result "*"]\n\n1. e4 c5 2. Nf3 *',
    } });
    const personal = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/coverage?throughMove=3&local=true` })).json();
    expect(personal.personal).toMatchObject({ gamesChecked: 2, gamesMatched: 2, playerDeviations: 1, opponentDeviations: 1 });
    await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: {
      playerName: "Coverage Learner", pgn: '[Event "Unobserved globally"]\n[White "Coverage Learner"]\n[Black "Opponent three"]\n[Result "*"]\n\n1. e4 a6 2. Nf3 *',
    } });
    const uncached = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}/coverage?throughMove=3&local=true` })).json();
    expect(uncached.gaps).toContainEqual(expect.objectContaining({ moveSan: "a6", games: 0, status: "missing_response",
      personalFrequency: { games: 1, positionGames: 3, percent: 33.3 },
      preparation: expect.objectContaining({ personal: expect.objectContaining({ occurrences: 1 }), frequency: expect.objectContaining({ status: "unknown", percent: null }) }) }));
    expect(uncached.model).toMatchObject({ preparedPercent: 25, missingPercent: 75 });
  });

  it("resumes coverage beyond 32 positions in bounded batches and keeps paused content", async () => {
    const games: string[] = [];
    const start = new Chess(); start.move("e4");
    for (const reply of start.moves({ verbose: true })) for (const whiteMove of ["Nc3", "Nf3"]) {
      const chess = new Chess(); chess.move("e4"); chess.move(reply.san); chess.move(whiteMove);
      chess.setHeader("Event", "Wide repertoire"); chess.setHeader("ChapterName", `${reply.san} ${whiteMove}`); games.push(chess.pgn());
    }
    let calls = 0;
    globalThis.fetch = (async input => {
      calls++; const chess = new Chess(new URL(String(input)).searchParams.get("fen")!);
      const moves = chess.moves({ verbose: true });
      return new Response(JSON.stringify({ white: moves.length * 100, draws: 0, black: 0,
        moves: moves.map(move => ({ uci: `${move.from}${move.to}${move.promotion ?? ""}`, san: move.san,
          white: 100, draws: 0, black: 0 })) }), { status: 200 });
    }) as typeof fetch;
    const appConfig = config(false, false); appConfig.lichessApiToken = "fixture-token";
    const app = await buildApp(appConfig); apps.push(app);
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: games.join("\n\n"), learnerColor: "white", name: "Wide repertoire", sourceType: "self_authored", sourceTitle: "Fixture", ownershipConfirmed: true,
    } });
    expect(imported.statusCode, imported.body).toBe(200);
    const repertoireId = imported.json().repertoireIds[0];
    const path = `/api/v1/openings/repertoires/${repertoireId}/coverage`;
    let offset = 0; let result: any;
    for (let batch = 0; batch < 30; batch++) {
      const before = calls;
      const response = await app.inject({ method: "GET", url: `${path}?offset=${offset}` });
      expect(response.statusCode).toBe(200); result = response.json();
      expect(calls - before).toBeLessThanOrEqual(2);
      if (result.evidence.nextOffset === null) break;
      expect(result.evidence.nextOffset).toBeGreaterThan(offset); offset = result.evidence.nextOffset;
    }
    expect(result.evidence).toMatchObject({ remainingPositions: 0, nextOffset: null });
    expect(result.evidence.totalPositions).toBeGreaterThan(32);
    const before = calls;
    const local = (await app.inject({ method: "GET", url: `${path}?local=true` })).json();
    expect(calls).toBe(before);
    const detail = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    const ids = detail.chapters.flatMap((chapter: any) => chapter.lines.map((line: any) => line.id));
    await app.inject({ method: "PATCH", url: `/api/v1/openings/repertoires/${repertoireId}/practice-selection`, payload: { lineIds: ids, enabled: false } });
    const paused = (await app.inject({ method: "GET", url: `${path}?local=true` })).json();
    expect(paused.model).toEqual(local.model);
    expect(paused.positions.flatMap((position: any) => position.branches).filter((branch: any) => branch.responseSan).every((branch: any) => !branch.practiceEnabled)).toBe(true);
  // This fixture imports 40 lines and checks every remote-sample batch. Hosted
  // runners need more than the default 5 seconds; retain every assertion.
  }, 20_000);

  it("checks for replies after a pasted repertoire line ends", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      white: 60,
      draws: 20,
      black: 20,
      moves: [{ uci: "g8f6", san: "Nf6", white: 36, draws: 12, black: 12 }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    const appConfig = config(false);
    appConfig.lichessApiToken = "coverage-token";
    const app = await buildApp(appConfig);
    apps.push(app);

    const imported = await app.inject({
      method: "POST",
      url: "/api/v1/openings/imports/pgn",
      payload: {
        pgn: `[Event "Short personal line"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 *`,
        learnerColor: "white",
        name: "Short personal line",
        sourceType: "self_authored",
        sourceTitle: "Built for coverage testing",
        ownershipConfirmed: true,
      },
    });
    const repertoireId = (imported.json() as { repertoireIds: string[] }).repertoireIds[0]!;
    const coverage = await app.inject({
      method: "GET",
      url: `/api/v1/openings/repertoires/${repertoireId}/coverage?rating=1600`,
    });

    expect(coverage.statusCode).toBe(200);
    expect(coverage.json()).toMatchObject({
      positionsChecked: 2,
      gaps: expect.arrayContaining([expect.objectContaining({
        moveUci: "g8f6",
        lineTitle: "Main line",
        fen: expect.stringContaining("5N2"),
      })]),
    });
  });

  it("serves cached local analysis and current-position practical moves for the opening studio", async () => {
    let explorerCalls = 0;
    globalThis.fetch = (async (input, init) => {
      expect(String(input)).toContain("https://explorer.lichess.org/lichess");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer explorer-token");
      explorerCalls += 1;
      return new Response(JSON.stringify({
        white: 50,
        draws: 20,
        black: 30,
        opening: { eco: "A00", name: "Starting position" },
        moves: [{ uci: "e2e4", san: "e4", white: 25, draws: 10, black: 15 }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const appConfig = config(false);
    appConfig.lichessApiToken = "explorer-token";
    const app = await buildApp(appConfig);
    apps.push(app);
    const fen = new Chess().fen();

    const analysis = await app.inject({
      method: "POST", url: "/api/v1/openings/analysis", payload: { fen },
    });
    expect(analysis.statusCode).toBe(200);
    expect(analysis.json()).toMatchObject({
      fen,
      depth: 14,
      lines: expect.arrayContaining([expect.objectContaining({
        rank: 1,
        moveUci: expect.any(String),
        moveSan: expect.any(String),
        score: { kind: "centipawns", value: 0, perspective: "side_to_move" },
      })]),
    });

    const explorerUrl = `/api/v1/openings/explorer?rating=1600&fen=${encodeURIComponent(fen)}`;
    const explorer = await app.inject({ method: "GET", url: explorerUrl });
    expect(explorer.statusCode).toBe(200);
    expect(explorer.json()).toMatchObject({
      ratingGroup: 1600,
      totalGames: 100,
      opening: { eco: "A00", name: "Starting position" },
      replies: [{
        moveUci: "e2e4",
        moveSan: "e4",
        games: 50,
        frequencyPercent: 50,
        whiteWins: 25,
        draws: 10,
        blackWins: 15,
      }],
      cached: false,
    });
    const cached = await app.inject({ method: "GET", url: explorerUrl });
    expect(cached.json()).toMatchObject({ cached: true });
    expect(explorerCalls).toBe(1);
  });

  it("teaches and restores a guided opening line before any PGN is imported", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);

    const noLesson = await app.inject({ method: "GET", url: "/api/v1/openings/lessons/active" });
    expect(noLesson.json()).toBeNull();
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/lessons/start",
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({
      kind: "step",
      learnerColor: "white",
      decisionNumber: 1,
      totalDecisions: 6,
      opponentMove: null,
      movesBefore: [],
    });
    const attemptId = (started.json() as { attemptId: string }).attemptId;

    const decisions = [
      { move: "e2e4", reason: "central_control", nextOpponent: "e5" },
      { move: "g1f3", reason: "development", nextOpponent: "Nc6" },
      { move: "f1c4", reason: "development", nextOpponent: "Bc5" },
      { move: "d2d3", reason: "pawn_structure", nextOpponent: "Nf6" },
      { move: "e1g1", reason: "king_safety", nextOpponent: "d6" },
      { move: "c2c3", reason: "pawn_break", nextOpponent: null },
    ];
    for (const [index, decision] of decisions.entries()) {
      const move = await app.inject({
        method: "POST",
        url: `/api/v1/openings/lessons/${attemptId}/move`,
        payload: { moveUci: decision.move },
      });
      expect(move.statusCode).toBe(200);
      expect(move.json()).toMatchObject({ moveOutcome: "repertoire" });
      const restoredAfterMove = await app.inject({ method: "GET", url: "/api/v1/openings/lessons/active" });
      expect(restoredAfterMove.json()).toMatchObject({
        decisionNumber: index + 1,
        moveAnswer: { moveOutcome: "repertoire" },
      });
      const why = await app.inject({
        method: "POST",
        url: `/api/v1/openings/lessons/${attemptId}/why`,
        payload: { concept: decision.reason },
      });
      expect(why.statusCode).toBe(200);
      expect(why.json()).toMatchObject({ outcome: "correct" });
      const next = (why.json() as { next: Record<string, unknown> }).next;
      if (index < decisions.length - 1) {
        expect(next).toMatchObject({
          kind: "step",
          decisionNumber: index + 2,
          opponentMove: { moveSan: decision.nextOpponent },
        });
        const restoredFeedback = await app.inject({ method: "GET", url: "/api/v1/openings/lessons/active" });
        expect(restoredFeedback.json()).toMatchObject({ kind: "feedback", outcome: "correct" });
      } else {
        expect(next).toMatchObject({
          kind: "complete",
          decisions: 6,
          repertoireMoves: 6,
          reasonsUnderstood: 6,
        });
      }
      const continued = await app.inject({
        method: "POST",
        url: `/api/v1/openings/lessons/${attemptId}/continue`,
      });
      expect(continued.statusCode).toBe(200);
      if (index < decisions.length - 1) {
        expect(continued.json()).toMatchObject({ kind: "step", decisionNumber: index + 2 });
      } else {
        expect(continued.json()).toMatchObject({ kind: "complete", decisions: 6 });
      }
    }

    const noLongerActive = await app.inject({ method: "GET", url: "/api/v1/openings/lessons/active" });
    expect(noLongerActive.json()).toBeNull();
    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_lesson_answers").pluck().get()).toBe(6);
    expect(connection.prepare("SELECT status FROM opening_lesson_attempts").pluck().get()).toBe("completed");
    connection.close();

    const dashboard = await app.inject({ method: "GET", url: "/api/v1/dashboard" });
    expect(dashboard.json()).toMatchObject({ totals: { games: 0, attempts: 6 } });

    const imported = await app.inject({
      method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: FOOLS_MATE, playerName: "Alice" },
    });
    expect(imported.statusCode).toBe(202);
    const profiles = await app.inject({ method: "GET", url: "/api/v1/profiles" });
    expect(profiles.json()).toMatchObject({ profiles: [{ displayName: "Alice" }] });
  });

  it("keeps due review separate from new learning", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
      payload: { mode: "new" },
    });
    const connection = new BetterSqlite3(appConfig.databasePath);
    connection.prepare(`
      UPDATE opening_review_items
      SET state = 2, repetitions = 2, due_at = '2020-01-01T00:00:00.000Z'
      WHERE move_id IN (SELECT id FROM opening_moves WHERE move_uci = 'e2e4')
    `).run();
    connection.close();

    const due = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
      payload: { mode: "due" },
    });
    expect(due.json()).toMatchObject({ kind: "exercise", totalPositions: 1, learningStage: "review" });

    const fresh = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
      payload: { mode: "new" },
    });
    expect(fresh.json()).toMatchObject({ kind: "exercise", totalPositions: 5, learningStage: "new" });
  });

  it("practises one selected line continuously and keeps its branch move exact", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const imported = await app.inject({
      method: "POST",
      url: "/api/v1/openings/imports/pgn",
      payload: {
        pgn: OPENING_REPERTOIRE_PGN,
        learnerColor: "black",
        name: "Exact French line",
        sourceType: "self_authored",
        sourceTitle: "My board",
        ownershipConfirmed: true,
      },
    });
    const repertoireId = (imported.json() as { repertoireIds: string[] }).repertoireIds[0]!;
    const detail = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` });
    const lines = (detail.json() as {
      chapters: Array<{ lines: Array<{ id: string; moves: Array<{ moveUci: string }> }> }>;
    }).chapters.flatMap((chapter) => chapter.lines);
    const c5Line = lines.find((line) => line.moves.some((move) => move.moveUci === "c7c5"));
    expect(c5Line).toBeDefined();

    const started = await app.inject({
      method: "POST",
      url: `/api/v1/openings/repertoires/${repertoireId}/lines/${c5Line!.id}/reviews/start`,
    });
    expect(started.statusCode, started.body).toBe(200);
    expect(started.json()).toMatchObject({
      kind: "exercise",
      totalPositions: 2,
      acceptedMoves: [{ moveUci: "e7e6" }],
    });
    const sessionId = (started.json() as { sessionId: string }).sessionId;
    await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/move`,
      payload: { moveUci: "e7e6" },
    });
    const continued = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/continue`,
    });
    expect(continued.json()).toMatchObject({
      kind: "exercise",
      positionNumber: 2,
      acceptedMoves: [{ moveUci: "c7c5" }],
      introduction: { repertoireMove: { moveUci: "c7c5" } },
    });

    const branchMistake = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/mistakes`,
      payload: { moveUci: "d7d5" },
    });
    expect(branchMistake.statusCode).toBe(200);
    expect(branchMistake.json()).toMatchObject({ moveUci: "d7d5", attemptNumber: 1 });
  });

  it("records an honest answer reveal as assisted learning", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
      payload: { mode: "new" },
    });
    const sessionId = (started.json() as { sessionId: string }).sessionId;
    const revealed = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/reveal`,
    });
    expect(revealed.statusCode).toBe(200);
    expect(revealed.json()).toMatchObject({
      kind: "feedback",
      outcome: "learning",
      assisted: true,
      revealed: true,
      recallSpeed: null,
      repertoireMove: { moveSan: "e4" },
      lapseQueued: true,
    });
    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT assisted FROM opening_review_events").pluck().get()).toBe(1);
    connection.close();
  });

  it("keeps the exact wrong move and prevents a corrected retry counting as independent recall", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
      payload: { mode: "new" },
    });
    const sessionId = (started.json() as { sessionId: string }).sessionId;

    const mistake = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/mistakes`,
      payload: { moveUci: "d2d4" },
    });
    expect(mistake.statusCode).toBe(200);
    expect(mistake.json()).toMatchObject({ moveUci: "d2d4", moveSan: "d4", attemptNumber: 1 });

    const corrected = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/move`,
      payload: { moveUci: "e2e4", assisted: false },
    });
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json()).toMatchObject({ outcome: "learning", assisted: true, lapseQueued: true });

    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT played_move_uci FROM opening_review_mistakes").pluck().get()).toBe("d2d4");
    expect(connection.prepare("SELECT assisted FROM opening_review_events").pluck().get()).toBe(1);
    connection.close();
  });

  it("stores a personal learning comment without modifying built-in opening content", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const before = await app.inject({
      method: "GET",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled",
    });
    const beforeBody = before.json() as {
      chapters: Array<{ lines: Array<{ moves: Array<{ id: string; moveUci: string; explanation: { summary: string } }> }> }>;
    };
    const move = beforeBody.chapters.flatMap((chapter) => chapter.lines)
      .flatMap((line) => line.moves)
      .find((candidate) => candidate.moveUci === "e2e4")!;
    const providedSummary = move.explanation.summary;

    const saved = await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/repertoires/repertoire.white-e4-principled/moves/${move.id}/comment`,
      payload: { comment: "  Claim the centre before developing the king's knight.  " },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      moveId: move.id,
      comment: "Claim the centre before developing the king's knight.",
    });

    const after = await app.inject({
      method: "GET",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled",
    });
    const afterBody = after.json() as {
      chapters: Array<{ lines: Array<{ moves: Array<{ id: string; explanation: { summary: string; personalComment: string | null } }> }> }>;
    };
    const updatedMove = afterBody.chapters.flatMap((chapter) => chapter.lines)
      .flatMap((line) => line.moves)
      .find((candidate) => candidate.id === move.id)!;
    expect(updatedMove.explanation).toMatchObject({
      summary: providedSummary,
      personalComment: "Claim the centre before developing the king's knight.",
    });

    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
      payload: { mode: "new" },
    });
    expect(started.json()).toMatchObject({
      introduction: {
        repertoireMove: { moveId: move.id },
        explanation: { personalComment: "Claim the centre before developing the king's knight." },
      },
    });
  });

  it("records active recall time and rejects stale or invalid timed attempts", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const started = (await app.inject({ method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start", payload: { mode: "new" } })).json();
    const connection = new BetterSqlite3(appConfig.databasePath);
    connection.prepare("UPDATE opening_review_queue SET started_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(started.queueEntryId);
    const resumed = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${started.sessionId}/resume`, payload: { preserveTiming: true } });
    expect(resumed.statusCode).toBe(200);
    expect(connection.prepare("SELECT started_at FROM opening_review_queue WHERE id = ?").pluck().get(started.queueEntryId)).toBe("2020-01-01T00:00:00.000Z");
    const route = `/api/v1/openings/reviews/${started.sessionId}`;
    expect((await app.inject({ method: "POST", url: `${route}/mistakes`, payload: { moveUci: "d2d4", queueEntryId: "stale", activeResponseMs: 1000 } })).statusCode).toBe(400);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_review_mistakes").pluck().get()).toBe(0);
    expect((await app.inject({ method: "POST", url: `${route}/move`, payload: { moveUci: "e2e4", activeResponseMs: -1 } })).statusCode).toBe(400);
    const answered = await app.inject({ method: "POST", url: `${route}/move`, payload: { moveUci: "e2e4", queueEntryId: started.queueEntryId, activeResponseMs: 2300 } });
    expect(answered.json()).toMatchObject({ outcome: "remembered", recallSpeed: "normal" });
    expect(connection.prepare("SELECT rating, response_ms FROM opening_review_events WHERE session_id = ?").get(started.sessionId)).toEqual({ rating: 3, response_ms: 2300 });
    connection.close();
  });

  it("restarts the response timer when a paused opening review resumes", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
      payload: { mode: "new" },
    });
    const sessionId = (started.json() as { sessionId: string }).sessionId;
    const connection = new BetterSqlite3(appConfig.databasePath);
    connection.prepare(`
      UPDATE opening_review_queue SET started_at = '2020-01-01T00:00:00.000Z'
      WHERE session_id = ? AND status = 'active'
    `).run(sessionId);
    connection.close();

    const resumed = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/resume`,
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toMatchObject({ kind: "exercise", sessionId });

    const answered = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/move`,
      payload: { moveUci: "e2e4", assisted: false },
    });
    expect(answered.json()).toMatchObject({ outcome: "remembered", recallSpeed: "normal" });
    const verified = new BetterSqlite3(appConfig.databasePath);
    const event = verified.prepare("SELECT rating, response_ms FROM opening_review_events").get() as {
      rating: number;
      response_ms: number;
    };
    expect(event.rating).toBe(3);
    expect(event.response_ms).toBeLessThan(60_000);
    verified.close();
  });

  it("teaches new opening decisions without counting assisted moves as remembered", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);

    const initialCatalog = await app.inject({ method: "GET", url: "/api/v1/openings/catalog" });
    expect(initialCatalog.json()).toMatchObject({
      repertoires: expect.arrayContaining([expect.objectContaining({
        id: "repertoire.white-e4-principled",
        review: { total: 29, due: 0, new: 29, reviewed: 0, learning: 0 },
      })]),
    });

    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({
      kind: "exercise",
      learnerColor: "white",
      positionNumber: 1,
      totalPositions: 5,
      opponentMove: null,
      learningStage: "new",
      acceptedMoves: [{ moveUci: "e2e4", moveSan: "e4" }],
      introduction: { repertoireMove: { moveSan: "e4" } },
    });
    const sessionId = (started.json() as { sessionId: string }).sessionId;

    const introduced = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/move`,
      payload: { moveUci: "e2e4", assisted: true },
    });
    expect(introduced.statusCode).toBe(200);
    expect(introduced.json()).toMatchObject({
      kind: "feedback",
      outcome: "learning",
      assisted: true,
      revealed: false,
      playedMove: { moveSan: "e4" },
      repertoireMove: { moveSan: "e4" },
      lapseQueued: true,
    });
    const restored = await app.inject({ method: "GET", url: "/api/v1/openings/reviews/active" });
    expect(restored.json()).toMatchObject({ kind: "feedback", outcome: "learning", assisted: true });

    for (let index = 0; index < 5; index += 1) {
      const next = await app.inject({
        method: "POST",
        url: `/api/v1/openings/reviews/${sessionId}/continue`,
      });
      expect(next.statusCode).toBe(200);
      expect(next.json()).toMatchObject({
        kind: "exercise",
        positionNumber: index + 2,
        ...(index === 4 ? { presentationKind: "lapse_repeat" } : {}),
      });
      const nextBody = next.json() as {
        presentationKind: string;
        introduction: { repertoireMove: { moveUci: string } };
      };
      if (index === 4) expect(nextBody.presentationKind).toBe("lapse_repeat");
      const answer = await app.inject({
        method: "POST",
        url: `/api/v1/openings/reviews/${sessionId}/move`,
        payload: { moveUci: nextBody.introduction.repertoireMove.moveUci, assisted: false },
      });
      expect(answer.json()).toMatchObject({ outcome: "remembered" });
    }

    const completed = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/continue`,
    });
    expect(completed.json()).toMatchObject({
      kind: "complete",
      attempts: 6,
      positions: 5,
      remembered: 5,
      introduced: 1,
      lapses: 0,
    });

    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_review_items").pluck().get()).toBe(29);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_review_events").pluck().get()).toBe(6);
    expect(connection.prepare("SELECT SUM(assisted) FROM opening_review_events").pluck().get()).toBe(1);
    // The successful extra retry must preserve the first assisted review schedule.
    expect(connection.prepare("SELECT state FROM opening_review_items WHERE move_id IN (SELECT id FROM opening_moves WHERE move_uci = 'e2e4')").pluck().get()).toBe(1);
    connection.close();
  });

  it("records an unassisted off-repertoire move as a lapse", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
    });
    const sessionId = (started.json() as { sessionId: string }).sessionId;

    const missed = await app.inject({
      method: "POST",
      url: `/api/v1/openings/reviews/${sessionId}/move`,
      payload: { moveUci: "d2d4", assisted: false },
    });
    expect(missed.statusCode).toBe(200);
    expect(missed.json()).toMatchObject({
      kind: "feedback",
      outcome: "again",
      assisted: false,
      playedMove: { moveSan: "d4" },
      repertoireMove: { moveSan: "e4" },
      lapseQueued: true,
    });

    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT correct FROM opening_review_events").pluck().get()).toBe(0);
    expect(connection.prepare("SELECT assisted FROM opening_review_events").pluck().get()).toBe(0);
    connection.close();
  });

  it("connects a game deviation to its exact repertoire review position", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    await app.inject({
      method: "POST",
      url: "/api/v1/imports/pgn",
      payload: { pgn: ITALIAN_DEVIATION, playerName: "Alice" },
    });
    const games = await app.inject({ method: "GET", url: "/api/v1/games" });
    const gameId = (games.json() as { games: Array<{ id: string }> }).games[0]!.id;

    const review = await app.inject({ method: "GET", url: `/api/v1/games/${gameId}/review` });
    expect(review.statusCode).toBe(200);
    expect(review.json()).toMatchObject({
      opening: {
        status: "player_deviation",
        repertoire: {
          id: "repertoire.white-e4-principled",
          name: "Practical 1.e4 Repertoire",
        },
        matchedPlies: 6,
        matchedPlayerMoves: 3,
        lastBookPly: 6,
        departure: {
          ply: 7,
          moveNumber: 4,
          moverColor: "white",
          moveSan: "h3",
          fenBefore: expect.stringContaining(" w "),
          fenAfter: expect.stringContaining(" b "),
        },
        expectedMove: {
          moveUci: "d2d3",
          moveSan: "d3",
          chapterTitle: "1...e5: Italian development",
          explanation: { summary: expect.any(String), changes: expect.any(Array) },
        },
        practiceAvailable: true,
      },
      mistakes: [],
    });

    const practice = await app.inject({
      method: "POST",
      url: `/api/v1/games/${gameId}/opening/practice`,
    });
    expect(practice.statusCode).toBe(200);
    expect(practice.json()).toMatchObject({
      kind: "exercise",
      repertoire: { id: "repertoire.white-e4-principled" },
      learnerColor: "white",
      totalPositions: 1,
      learningStage: "new",
      opponentMove: { moveSan: "Bc5" },
      introduction: { repertoireMove: { moveUci: "d2d3", moveSan: "d3" } },
    });

    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT COUNT(*) FROM game_opening_matches WHERE game_id = ?").pluck().get(gameId)).toBe(1);
    expect(connection.prepare("SELECT focus_game_id FROM opening_review_sessions WHERE status = 'active'").pluck().get()).toBe(gameId);
    const answered = await app.inject({ method: "POST", url: `/api/v1/openings/reviews/${practice.json().sessionId}/move`,
      payload: { moveUci: "d2d3", queueEntryId: practice.json().queueEntryId } });
    expect(answered.json().sourceGames).toMatchObject({ occurrences: 1, games: [{ gameId, white: "Alice",
      playedMove: "h3", repertoireMove: "d3", moveNumber: 4 }] });
    expect(practice.json()).not.toHaveProperty("sourceGames");
    connection.close();
  });

  it("groups repeated game deviations in a persistent opening inbox", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const imported = await app.inject({
      method: "POST",
      url: "/api/v1/imports/pgn",
      payload: { pgn: REPEATED_ITALIAN_DEVIATIONS, playerName: "Alice" },
    });
    expect(imported.json()).toMatchObject({ imported: 2 });

    const inbox = await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" });
    expect(inbox.statusCode).toBe(200);
    const body = inbox.json() as {
      groups: Array<{
        key: string;
        occurrenceCount: number;
        unreviewedCount: number;
        opening: { status: string; departure: { moveSan: string }; expectedMove: { moveSan: string } };
      }>;
    };
    expect(inbox.json().bands).toEqual([expect.objectContaining({range:'1–5',games:2,departures:2,color:'white',example:expect.any(String)})]);
    const repeated = body.groups.find((group) => group.opening.status === "player_deviation");
    expect(repeated).toMatchObject({
      occurrenceCount: 2,
      unreviewedCount: 2,
      opening: {
        status: "player_deviation",
        departure: { moveSan: "h3" },
        expectedMove: { moveSan: "d3" },
      },
    });

    const reviewed = await app.inject({
      method: "PATCH",
      url: `/api/v1/openings/game-inbox/${repeated!.key}/reviewed`,
    });
    expect(reviewed.statusCode).toBe(200);
    expect(reviewed.json()).toMatchObject({
      unreviewedGroups: 0,
      repeatedGroups: 1,
      groups: [expect.objectContaining({ occurrenceCount: 2, unreviewedCount: 0 })],
    });

    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT COUNT(*) FROM game_opening_review_states").pluck().get()).toBe(2);
    connection.close();
  });

  it("builds one recommended opening session from game misses, due work, and limited new material", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    await app.inject({
      method: "POST",
      url: "/api/v1/imports/pgn",
      payload: { pgn: REPEATED_ITALIAN_DEVIATIONS, playerName: "Alice" },
    });

    await app.inject({
      method: "GET",
      url: "/api/v1/openings/reviews/recommended",
    });
    const prepared = new BetterSqlite3(appConfig.databasePath);
    prepared.prepare(`
      UPDATE opening_review_items
      SET state = 2, repetitions = 2, due_at = '2020-01-01T00:00:00.000Z'
      WHERE id = (
        SELECT ori.id
        FROM opening_review_items ori
        JOIN opening_moves m ON m.id = ori.move_id
        WHERE ori.repertoire_id = 'repertoire.white-e4-principled'
          AND m.move_uci <> 'd2d3'
        ORDER BY ori.id
        LIMIT 1
      )
    `).run();
    prepared.close();

    const recommended = await app.inject({
      method: "GET",
      url: "/api/v1/openings/reviews/recommended",
    });
    expect(recommended.statusCode).toBe(200);
    expect(recommended.json()).toMatchObject({
      available: true,
      repertoire: {
        id: "repertoire.white-e4-principled",
        learnerColor: "white",
      },
      counts: {
        gameMisses: 1,
        due: 1,
        new: 5,
        total: 7,
      },
      message: expect.stringMatching(/game mistakes come first/i),
    });

    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/reviews/recommended/start",
    });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({
      kind: "exercise",
      repertoire: { id: "repertoire.white-e4-principled" },
      totalPositions: 7,
      practiceReason: {
        kind: "game_miss",
        label: "Missed in 2 of your games",
      },
      introduction: { repertoireMove: { moveUci: "d2d3", moveSan: "d3" } },
    });

    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare(`
      SELECT selection_pool FROM opening_review_sessions WHERE status = 'active'
    `).pluck().get()).toBe("mixed");
    connection.close();
  });

  it("does not blame the player when the opponent leaves the repertoire first", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    await app.inject({
      method: "POST",
      url: "/api/v1/imports/pgn",
      payload: { pgn: ITALIAN_OPPONENT_DEVIATION, playerName: "Alice" },
    });
    const games = await app.inject({ method: "GET", url: "/api/v1/games" });
    const gameId = (games.json() as { games: Array<{ id: string }> }).games[0]!.id;
    const review = await app.inject({ method: "GET", url: `/api/v1/games/${gameId}/review` });
    expect(review.json()).toMatchObject({
      opening: {
        status: "opponent_deviation",
        matchedPlies: 3,
        matchedPlayerMoves: 2,
        departure: { moveNumber: 2, moverColor: "black", moveSan: "d6" },
        expectedMove: null,
        practiceAvailable: false,
      },
    });
    const practice = await app.inject({
      method: "POST",
      url: `/api/v1/games/${gameId}/opening/practice`,
    });
    expect(practice.statusCode).toBe(400);
  });

  it("turns an opponent surprise into an editable repertoire branch", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    await app.inject({
      method: "POST",
      url: "/api/v1/imports/pgn",
      payload: { pgn: ITALIAN_OPPONENT_DEVIATION, playerName: "Alice" },
    });
    const inbox = await app.inject({ method: "GET", url: "/api/v1/openings/game-inbox" });
    const surprise = (inbox.json() as {
      groups: Array<{ key: string; opening: { status: string } }>;
    }).groups.find((group) => group.opening.status === "opponent_deviation")!;

    const invalid = await app.inject({
      method: "POST",
      url: `/api/v1/openings/game-inbox/${surprise.key}/prepare`,
      payload: { replyMoveUci: "d7d5" },
    });
    expect(invalid.statusCode).toBe(400);
    const beforeSave = new BetterSqlite3(appConfig.databasePath);
    expect(beforeSave.prepare("SELECT COUNT(*) FROM opening_imports").pluck().get()).toBe(0);
    beforeSave.close();

    const prepared = await app.inject({
      method: "POST",
      url: `/api/v1/openings/game-inbox/${surprise.key}/prepare`,
      payload: {
        replyMoveUci: "d2d4",
        opponentSummary: "Black supports e5 but blocks the dark-squared bishop.",
        replySummary: "Builds a broad centre before Black develops.",
      },
    });
    expect(prepared.statusCode).toBe(200);
    expect(prepared.json()).toMatchObject({
      repertoire: {
        name: "Practical 1.e4 Repertoire — My repertoire",
        copiedFromBuiltIn: true,
      },
      opponentMove: { moveUci: "d7d6", moveSan: "d6" },
      replyMove: { moveUci: "d2d4", moveSan: "d4" },
      message: expect.stringMatching(/created.*saved d6 with your d4 reply/i),
      inbox: { groups: [] },
    });

    const repertoireId = (prepared.json() as { repertoire: { id: string } }).repertoire.id;
    const detail = await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` });
    expect(detail.json()).toMatchObject({ repertoire: { editable: true, origin: "imported" } });
    const lines = (detail.json() as {
      chapters: Array<{ lines: Array<{ moves: Array<{ moveUci: string; explanation: { summary: string } }> }> }>;
    }).chapters.flatMap((chapter) => chapter.lines);
    expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({
      moves: expect.arrayContaining([
        expect.objectContaining({
          moveUci: "d7d6",
          explanation: expect.objectContaining({ summary: "Black supports e5 but blocks the dark-squared bishop." }),
        }),
        expect.objectContaining({
          moveUci: "d2d4",
          explanation: expect.objectContaining({ summary: "Builds a broad centre before Black develops." }),
        }),
      ]),
    })]));

    const connection = new BetterSqlite3(appConfig.databasePath);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_imports WHERE repertoire_id = ?").pluck().get(repertoireId)).toBe(1);
    expect(connection.prepare("SELECT COUNT(*) FROM opening_repertoires WHERE id = 'repertoire.white-e4-principled'").pluck().get()).toBe(1);
    connection.close();
  });

  it("offers an early opening review when every learned position is scheduled for later", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
    });
    const connection = new BetterSqlite3(appConfig.databasePath);
    connection.prepare(`
      UPDATE opening_review_items
      SET state = 2, repetitions = 3, stability = 20, difficulty = 4,
          due_at = '2099-01-01T00:00:00.000Z', last_reviewed_at = '2026-09-12T00:00:00.000Z'
    `).run();
    connection.close();

    const early = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/reviews/start",
    });
    expect(early.statusCode).toBe(200);
    expect(early.json()).toMatchObject({ kind: "exercise", totalPositions: 5 });
    const verified = new BetterSqlite3(appConfig.databasePath);
    expect(verified.prepare(`
      SELECT selection_pool FROM opening_review_sessions
      WHERE status = 'active'
    `).pluck().get()).toBe("early");
    verified.close();
  });

  it("describes an off-repertoire opening move without calling it a blunder", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/lessons/start",
    });
    const attemptId = (started.json() as { attemptId: string }).attemptId;
    const move = await app.inject({
      method: "POST",
      url: `/api/v1/openings/lessons/${attemptId}/move`,
      payload: { moveUci: "d2d4" },
    });
    expect(move.json()).toMatchObject({
      moveOutcome: "outside_repertoire",
      playedMoveSan: "d4",
      repertoireMove: { moveSan: "e4" },
    });
    expect((move.json() as { message: string }).message).toContain("not being called a blunder");
    const hiddenReason = await app.inject({
      method: "POST",
      url: `/api/v1/openings/lessons/${attemptId}/why`,
      payload: { concept: "space" },
    });
    expect(hiddenReason.statusCode).toBe(400);
    expect(hiddenReason.json()).toMatchObject({ error: "Choose one of the explanation options shown" });
    const revealed = await app.inject({
      method: "POST",
      url: `/api/v1/openings/lessons/${attemptId}/why`,
      payload: { reveal: true },
    });
    expect(revealed.json()).toMatchObject({ outcome: "revealed", correctConcept: "central_control" });
  });

  it("acknowledges an authored secondary benefit without calling it wrong", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/lessons/start",
    });
    const attemptId = (started.json() as { attemptId: string }).attemptId;
    const move = await app.inject({
      method: "POST",
      url: `/api/v1/openings/lessons/${attemptId}/move`,
      payload: { moveUci: "e2e4" },
    });
    expect(move.json()).toMatchObject({
      whyOptions: expect.arrayContaining([expect.objectContaining({ value: "development" })]),
    });
    const reason = await app.inject({
      method: "POST",
      url: `/api/v1/openings/lessons/${attemptId}/why`,
      payload: { concept: "development" },
    });
    expect(reason.json()).toMatchObject({
      outcome: "partial",
      selectedConcept: "development",
      selectedIsPrimary: false,
      correctConcept: "central_control",
    });
  });

  it("abandons an active lesson safely when its curriculum version changes", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const started = await app.inject({
      method: "POST",
      url: "/api/v1/openings/repertoires/repertoire.white-e4-principled/lessons/start",
    });
    expect(started.statusCode).toBe(200);

    const connection = new BetterSqlite3(appConfig.databasePath);
    connection.prepare(`
      UPDATE opening_repertoires SET content_version = content_version + 1
      WHERE id = 'repertoire.white-e4-principled'
    `).run();
    connection.close();

    const active = await app.inject({ method: "GET", url: "/api/v1/openings/lessons/active" });
    expect(active.statusCode).toBe(200);
    expect(active.json()).toBeNull();
    const verified = new BetterSqlite3(appConfig.databasePath);
    expect(verified.prepare("SELECT status FROM opening_lesson_attempts").pluck().get()).toBe("abandoned");
    verified.close();
  });

  it("restores a failed analysis job for the active player and retries it", async () => {
    const appConfig = config(false);
    const app = await buildApp(appConfig);
    apps.push(app);
    const imported = await app.inject({
      method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: FOOLS_MATE, playerName: "Alice" },
    });
    const jobId = await requestAllAnalysis(app);
    const connection = new BetterSqlite3(appConfig.databasePath);
    connection.prepare("UPDATE jobs SET status = 'failed', error_message = 'Engine stopped' WHERE id = ?").run(jobId);
    connection.close();

    const active = await app.inject({ method: "GET", url: "/api/v1/jobs/active" });
    expect(active.json()).toMatchObject({ id: jobId, status: "failed", error: "Engine stopped" });
    const retry = await app.inject({ method: "POST", url: `/api/v1/jobs/${jobId}/retry` });
    expect(retry.statusCode).toBe(202);
    const queued = await app.inject({ method: "GET", url: `/api/v1/jobs/${jobId}` });
    expect(queued.json()).toMatchObject({ id: jobId, status: "queued", error: null });
  });

  it("previews, imports, and deduplicates PGN", async () => {
    const app = await buildApp(config(false));
    apps.push(app);
    const preview = await app.inject({
      method: "POST", url: "/api/v1/imports/pgn/preview", payload: { pgn: FOOLS_MATE },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ games: [{ white: "Alice", black: "Bob", duplicate: false }] });

    const imported = await app.inject({
      method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: FOOLS_MATE, playerName: "alice" },
    });
    expect(imported.statusCode).toBe(202);
    expect(imported.json()).toMatchObject({ imported: 1, duplicates: 0, rejected: 0 });
    const activeJob = await app.inject({ method: "GET", url: "/api/v1/jobs/active" });
    expect(activeJob.json()).toBeNull();
    await requestAllAnalysis(app);

    const duplicate = await app.inject({
      method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: FOOLS_MATE, playerName: "Alice" },
    });
    expect(duplicate.json()).toMatchObject({ imported: 0, duplicates: 1 });
  });

  it("turns an allowed mate into a Blunder Check and records the answer", async () => {
    const app = await buildApp(config(true));
    apps.push(app);
    const imported = await app.inject({
      method: "POST", url: "/api/v1/imports/pgn", payload: { pgn: FOOLS_MATE, playerName: "Alice" },
    });
    const jobId = await requestAllAnalysis(app);
    await waitForCompleted(app, jobId);
    const noActiveJob = await app.inject({ method: "GET", url: "/api/v1/jobs/active" });
    expect(noActiveJob.json()).toBeNull();

    const games = await app.inject({ method: "GET", url: "/api/v1/games" });
    const gameId = (games.json() as { games: Array<{ id: string }> }).games[0]!.id;
    const review = await app.inject({ method: "GET", url: `/api/v1/games/${gameId}/review` });
    const mistakes = (review.json() as {
      mistakes: Array<{ ply: number; playedMove: string; trainingItemId: string | null }>;
    }).mistakes;
    expect(mistakes).toContainEqual(expect.objectContaining({ playedMove: "g4" }));
    expect(mistakes.every((mistake) => mistake.ply % 2 === 1)).toBe(true);

    const g4Item = mistakes.find((mistake) => mistake.playedMove === "g4")?.trainingItemId;
    expect(g4Item).toBeTruthy();
    const selected = await app.inject({
      method: "POST", url: "/api/v1/training/next", payload: { pool: "early", itemId: g4Item },
    });
    expect(selected.statusCode).toBe(200);
    expect(selected.json()).toMatchObject({
      kind: "exercise", itemId: g4Item, attemptId: null, candidateMoveUci: "g2g4",
    });
    const started = await app.inject({
      method: "POST", url: `/api/v1/training/items/${g4Item}/start`, payload: {},
    });
    expect(started.statusCode).toBe(200);
    const selectedExercise = started.json() as { attemptId: string };

    const missing = await app.inject({
      method: "POST", url: "/api/v1/training/items/not-a-real-item/start", payload: {},
    });
    expect(missing.statusCode).toBe(400);

    const next = await app.inject({ method: "POST", url: "/api/v1/training/next", payload: { pool: "due" } });
    const exercise = next.json() as { kind: string; attemptId: null; candidateMoveUci: string };
    expect(exercise).toMatchObject({ kind: "exercise", candidateMoveUci: "g2g4" });
    expect(exercise.attemptId).toBeNull();
    const answer = await app.inject({
      method: "POST",
      url: `/api/v1/training/attempts/${selectedExercise.attemptId}/answer`,
      payload: { category: "check", moveUci: "d8h4" },
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ outcome: "excellent", categoryCorrect: true, moveCorrect: true });

    const punish = await app.inject({ method: "POST", url: "/api/v1/training/punish/next", payload: { pool: "due" } });
    expect(punish.statusCode).toBe(200);
    const punishExercise = punish.json() as { kind: string; attemptId: null; itemId: string; badMoveSan: string };
    expect(punishExercise).toMatchObject({ kind: "exercise", badMoveSan: "g4" });
    const punishStarted = await app.inject({
      method: "POST", url: `/api/v1/training/items/${punishExercise.itemId}/start`, payload: {},
    });
    const punishAttemptId = (punishStarted.json() as { attemptId: string }).attemptId;
    const punishment = await app.inject({
      method: "POST",
      url: `/api/v1/training/punish/attempts/${punishAttemptId}/answer`,
      payload: { moveUci: "d8h4" },
    });
    expect(punishment.json()).toMatchObject({ outcome: "excellent", moveCorrect: true });

    const concepts = await app.inject({ method: "GET", url: "/api/v1/concepts" });
    expect(concepts.json()).toMatchObject({ concepts: expect.arrayContaining([
      expect.objectContaining({ id: "process.blunder_check" }),
      expect.objectContaining({ id: "tactic.allowed_mate" }),
    ]) });
    const classified = await app.inject({
      method: "PATCH",
      url: `/api/v1/training/items/${g4Item}/classification`,
      payload: { conceptIds: ["process.calculation_failure", "tactic.allowed_mate"] },
    });
    expect(classified.statusCode).toBe(200);
    expect(classified.json()).toMatchObject({ concepts: expect.arrayContaining([
      expect.objectContaining({ id: "process.calculation_failure" }),
    ]) });

    const dashboard = await app.inject({ method: "GET", url: "/api/v1/dashboard" });
    expect(dashboard.json()).toMatchObject({
      totals: { games: 1 },
      skills: expect.arrayContaining([expect.objectContaining({ conceptId: "tactic.allowed_mate" })]),
    });
    const session = await app.inject({ method: "POST", url: "/api/v1/training/session", payload: { size: 15 } });
    // The two successful answers above are scheduled for later, not reused to fill the session.
    expect(session.json()).toMatchObject({ items: [expect.objectContaining({ mode: "candidate_generation" })] });
    const active = await app.inject({ method: "GET", url: "/api/v1/training/session/active" });
    expect(active.json()).toMatchObject({ status: "active", completedCount: 0, currentItem: expect.any(Object) });
    const activeSession = active.json() as {
      id: string; currentItem: { itemId: string; mode: string };
    };
    expect(activeSession.currentItem.mode).toBe("candidate_generation");
    const sessionStart = await app.inject({
      method: "POST",
      url: `/api/v1/training/items/${activeSession.currentItem.itemId}/start`,
      payload: { sessionId: activeSession.id },
    });
    const sessionAttempt = (sessionStart.json() as { attemptId: string }).attemptId;
    await app.inject({ method: "POST", url: `/api/v1/training/candidates/attempts/${sessionAttempt}/reveal` });
    const progressed = await app.inject({ method: "GET", url: `/api/v1/training/sessions/${activeSession.id}` });
    expect(progressed.json()).toMatchObject({ status: "completed", completedCount: 1, remainingCount: 0 });
  });
  it("persists practice switches without changing pasted-game repertoire matching and validates batch boundaries", async () => {
    const appConfig = config(false, false);
    const app = await buildApp(appConfig); apps.push(app);
    await app.inject({ method: "POST", url: "/api/v1/imports/pgn", payload: {
      pgn: '[Event "Paused branch game"]\n[White "Alice"]\n[Black "Bob"]\n[Result "*"]\n\n1. e4 c5 2. Nf3 d6 3. d4 *', playerName: "Alice",
    } });
    const imported = await app.inject({ method: "POST", url: "/api/v1/openings/imports/pgn", payload: {
      pgn: '[Event "Selection API"]\n[Result "*"]\n\n1. e4 e5 (1... c5 2. Nf3 d6 3. d4) 2. Nf3 Nc6 3. Bc4 *',
      learnerColor: "white", ownershipConfirmed: true,
    } });
    expect(imported.statusCode).toBe(200);
    const repertoireId = imported.json().repertoireIds[0];
    const path = `/api/v1/openings/repertoires/${repertoireId}/practice-selection`;
    const detail = (await app.inject({ method: "GET", url: `/api/v1/openings/repertoires/${repertoireId}` })).json();
    const lines = detail.chapters[0].lines;
    const gameId = (await app.inject({ method: "GET", url: "/api/v1/games" })).json().games[0].id;
    const before = (await app.inject({ method: "GET", url: `/api/v1/games/${gameId}/review` })).json().opening;
    expect(before.status).toBe("in_repertoire");
    const paused = await app.inject({ method: "PATCH", url: path, payload: { lineIds: [lines[1].id], enabled: false } });
    expect(paused.statusCode).toBe(200);
    expect(paused.json().enabledCount).toBe(1);
    const after = (await app.inject({ method: "GET", url: `/api/v1/games/${gameId}/review` })).json().opening;
    expect(after).toEqual(before);
    for (const payload of [{ lineIds: [lines[0].id, "missing"], enabled: false },
      { lineIds: [lines[0].id, lines[0].id], enabled: false }, { lineIds: [lines[0].id], enabled: "false" }]) {
      expect((await app.inject({ method: "PATCH", url: path, payload })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: "GET", url: path })).json().enabledCount).toBe(1);
    expect((await app.inject({ method: "POST", url: `${path}/frequencies` })).statusCode).toBe(400);
    const db = new BetterSqlite3(appConfig.databasePath);
    expect(db.prepare("SELECT COUNT(*) FROM opening_line_practice_preferences WHERE enabled = 0").pluck().get()).toBe(1);
    expect(db.pragma("foreign_key_check")).toEqual([]); db.close();
  });
  it("analyses only selected games on request and serves complete reports and comparable progress", async () => {
    const app=await buildApp(config(true,false));apps.push(app);
    await app.inject({method:"POST",url:"/api/v1/imports/pgn",payload:{pgn:FOOLS_MATE.replace('[Date "2026.08.14"]','[Date "2026.08.14"]\n[TimeControl "600+0"]'),playerName:"Alice"}});
    expect((await app.inject({method:"GET",url:"/api/v1/jobs/active"})).json()).toBeNull();
    const gameId=(await app.inject({method:"GET",url:"/api/v1/games"})).json().games[0].id;
    expect((await app.inject({method:"GET",url:`/api/v1/games/${gameId}/quality`})).json()).toBeNull();
    expect((await app.inject({method:"POST",url:"/api/v1/games/analysis",payload:{gameIds:[]}})).statusCode).toBe(400);
    const requested=await app.inject({method:"POST",url:"/api/v1/games/analysis",payload:{gameIds:[gameId,gameId]}});
    expect(requested.json()).toMatchObject({queued:1,alreadyQueued:0});
    const repeat=await app.inject({method:"POST",url:"/api/v1/games/analysis",payload:{all:true}});
    expect(repeat.json()).toMatchObject({queued:0,alreadyQueued:1});
    await waitForCompleted(app,requested.json().id);
    const latest=(await app.inject({method:"GET",url:"/api/v1/jobs/latest"})).json();
    expect(latest).toMatchObject({id:requested.json().id,status:"completed",timing:{active:[],workers:1,remainingMs:null}});
    expect(latest.timing.elapsedMs).toBeGreaterThan(0);
    const library=(await app.inject({method:"GET",url:"/api/v1/games"})).json();
    expect(library.games[0].analysis.durationMs).toBeGreaterThan(0);
    expect(latest.timing.averageMs).toBe(library.games[0].analysis.durationMs);
    const report=(await app.inject({method:"GET",url:`/api/v1/games/${gameId}/quality`})).json();
    expect(report).toMatchObject({gameId,ruleVersion:"chances-v3",playerColor:"white",white:{moves:2},black:{moves:2}});
    expect(report.moves).toHaveLength(4);expect(report.white.counts.blunder).toBeGreaterThan(0);
    expect(report.moves.find((move:{san:string})=>move.san==="g4").verification).toMatchObject({reason:"mate",initialGrade:"blunder"});
    expect((await app.inject({method:"POST",url:"/api/v1/games/analysis",payload:{all:true}})).json()).toMatchObject({queued:0,alreadyAnalyzed:1});
    const trends=(await app.inject({method:"GET",url:"/api/v1/game-quality/progress"})).json();
    expect(trends).toMatchObject({totalGames:1,analyzedGames:1,timeControl:"rapid",recent:{games:1},previous:{games:0}});
    const again=(await app.inject({method:"POST",url:`/api/v1/games/${gameId}/analyze`})).json();
    await waitForCompleted(app,again.id);
    expect((await app.inject({method:"GET",url:"/api/v1/game-quality/progress"})).json()).toMatchObject({analyzedGames:1,recent:{games:1}});
  });

  it("stops queued batches without losing games and prevents access across player profiles",async()=>{
    const app=await buildApp(config(false,false));apps.push(app);
    await app.inject({method:"POST",url:"/api/v1/imports/pgn",payload:{pgn:FOOLS_MATE,playerName:"Alice"}});
    const requested=await app.inject({method:"POST",url:"/api/v1/games/analysis",payload:{all:true}});
    const jobId=requested.json().id;
    await app.inject({method:"POST",url:"/api/v1/imports/pgn",payload:{pgn:'[White "Carol"]\n[Black "Other"]\n\n1. d4 d5 *',playerName:"Carol"}});
    const profiles=(await app.inject({method:"GET",url:"/api/v1/profiles"})).json();
    const carol=profiles.profiles.find((p:{displayName:string})=>p.displayName==="Carol");
    await app.inject({method:"POST",url:`/api/v1/profiles/${carol.id}/activate`});
    expect((await app.inject({method:"GET",url:`/api/v1/jobs/${jobId}`})).statusCode).toBe(404);
    expect((await app.inject({method:"POST",url:`/api/v1/jobs/${jobId}/stop`})).statusCode).toBe(404);
    expect((await app.inject({method:"GET",url:"/api/v1/jobs/active"})).json()).toBeNull();
    expect((await app.inject({method:"GET",url:"/api/v1/jobs/latest"})).json()).toBeNull();
    const alice=profiles.profiles.find((p:{displayName:string})=>p.displayName==="Alice");
    await app.inject({method:"POST",url:`/api/v1/profiles/${alice.id}/activate`});
    expect((await app.inject({method:"POST",url:`/api/v1/jobs/${jobId}/stop`})).statusCode).toBe(200);
    expect((await app.inject({method:"GET",url:`/api/v1/jobs/${jobId}`})).json()).toMatchObject({status:"completed",progressCurrent:0,result:{stopped:true}});
    expect((await app.inject({method:"GET",url:"/api/v1/games"})).json().games).toHaveLength(1);
  });

  it("keeps a successful report and existing training intact when reanalysis fails during publication",async()=>{
    const settings=config(true,false),app=await buildApp(settings);apps.push(app);
    await app.inject({method:"POST",url:"/api/v1/imports/pgn",payload:{pgn:FOOLS_MATE,playerName:"Alice"}});
    const firstJob=await requestAllAnalysis(app);await waitForCompleted(app,firstJob);
    const game=(await app.inject({method:"GET",url:"/api/v1/games"})).json().games[0];
    const original=(await app.inject({method:"GET",url:`/api/v1/games/${game.id}/quality`})).json();
    const db=new BetterSqlite3(settings.databasePath);
    // Compare the published card identities and activation, not timestamps from failed work.
    const before=db.prepare("SELECT id,active FROM training_items ORDER BY id").all();
    const failure=vi.spyOn(V1Generator.prototype,"generateForGame").mockImplementationOnce(()=>{throw new Error("Publication fixture failure");});
    try {
      const next=(await app.inject({method:"POST",url:`/api/v1/games/${game.id}/analyze`})).json();
      await vi.waitFor(async()=>expect((await app.inject({method:"GET",url:`/api/v1/jobs/${next.id}`})).json().status).toBe("failed"),{timeout:4000});
      expect((await app.inject({method:"GET",url:`/api/v1/games/${game.id}/quality`})).json()).toEqual(original);
      expect(db.prepare("SELECT id,active FROM training_items ORDER BY id").all()).toEqual(before);
    } finally {failure.mockRestore();db.close();}
  });

  it("updates a provisional blunder after verification and retains that report if the next verification fails",async()=>{
    const settings=config(true,false),app=await buildApp(settings);apps.push(app);
    await app.inject({method:"POST",url:"/api/v1/imports/pgn",payload:{pgn:FOOLS_MATE,playerName:"Alice"}});
    const originalAnalyze=UciEngine.prototype.analyze;
    const search=vi.spyOn(UciEngine.prototype,"analyze").mockImplementation(async function(this:UciEngine,...args){
      const result=await originalAnalyze.apply(this,args);
      // Deliberately contradictory engine fixture: the second pass rescinds the
      // shallow mate claim. This tests publication, not the chess of Fool's Mate.
      if(args[5]&&args[0].includes("5P2")&&args[0].includes("4p3"))return {...result,lines:result.lines.map(line=>line.moveUci==="g2g4"?{...line,centipawnsWhite:0,mateInWhite:null}:line)};
      return result;
    });
    try {
      const job=await requestAllAnalysis(app);await waitForCompleted(app,job);
      const game=(await app.inject({method:"GET",url:"/api/v1/games"})).json().games[0];
      const url=`/api/v1/games/${game.id}/quality`;
      const report=(await app.inject({method:"GET",url})).json();
      expect(report.moves.find((move:{san:string})=>move.san==="g4")).toMatchObject({grade:"good",verification:{initialGrade:"blunder"}});
      search.mockImplementation(async function(this:UciEngine,...args){
        if(args[5])throw new Error("Verification fixture failure");
        return originalAnalyze.apply(this,args);
      });
      const next=(await app.inject({method:"POST",url:`/api/v1/games/${game.id}/analyze`})).json();
      await vi.waitFor(async()=>expect((await app.inject({method:"GET",url:`/api/v1/jobs/${next.id}`})).json().status).toBe("failed"),{timeout:4000});
      expect((await app.inject({method:"GET",url})).json()).toEqual(report);
    }finally{search.mockRestore();}
  });

  it("analyses a requested batch in fresh engines and skips completed reports",async()=>{
    const settings={...config(true,false),stockfishGameWorkers:2};
    const app=await buildApp(settings);apps.push(app);
    const pgn=[FOOLS_MATE,FOOLS_MATE.replace("Bob","Carol").replace("f3","f4"),
      FOOLS_MATE.replace("Bob","Dan").replace("e5","e6")].join("\n\n");
    const imported=await app.inject({method:"POST",url:"/api/v1/imports/pgn",payload:{pgn,playerName:"Alice"}});
    expect(imported.json().imported).toBe(3);
    const engines=new Set<UciEngine>();
    const original=UciEngine.prototype.analyze;
    const spy=vi.spyOn(UciEngine.prototype,"analyze").mockImplementation(async function(this:UciEngine,...args){
      engines.add(this);
      return original.apply(this,args);
    });
    try{
      const job=await requestAllAnalysis(app);
      await waitForCompleted(app,job);
      expect(engines.size).toBe(3);
      const response=await app.inject({method:"GET",url:"/api/v1/jobs/"+job});
      expect(response.json()).toMatchObject({progressCurrent:3,progressTotal:3});
      const repeat=await app.inject({method:"POST",url:"/api/v1/games/analysis",payload:{all:true}});
      expect(repeat.json()).toMatchObject({queued:0,alreadyAnalyzed:3});
    }finally{spy.mockRestore();}
  });

  it("finishes later games after shallow verification and retries only the unfinished game",async()=>{
    const settings=config(true,false),app=await buildApp(settings);apps.push(app);
    const pgn=[FOOLS_MATE,FOOLS_MATE.replace("Bob","Carol").replace("f3","f4")].join("\n\n");
    await app.inject({method:"POST",url:"/api/v1/imports/pgn",payload:{pgn,playerName:"Alice"}});
    const db=new BetterSqlite3(settings.databasePath);
    const ids=db.prepare("SELECT id FROM games ORDER BY black_name").pluck().all() as string[];
    expect(ids).toHaveLength(2);
    const original=UciEngine.prototype.analyze;
    let shallow=0;
    const search=vi.spyOn(UciEngine.prototype,"analyze").mockImplementation(async function(this:UciEngine,...args){
      const result=await original.apply(this,args);
      if(args[5]&&shallow<2){
        shallow++;
        return {...result,lines:result.lines.map(line=>({...line,depth:1}))};
      }
      return result;
    });
    try{
      const job=(await app.inject({method:"POST",url:"/api/v1/games/analysis",payload:{gameIds:ids}})).json().id;
      const url="/api/v1/jobs/"+job;
      await vi.waitFor(async()=>expect((await app.inject({method:"GET",url})).json()).toMatchObject({
        status:"failed",progressCurrent:1,progressTotal:2,error:expect.stringContaining("1 of 2 games completed")
      }),{timeout:5000});
      const report=async(id:string)=> (await app.inject({method:"GET",url:"/api/v1/games/"+id+"/quality"})).json();
      expect(await report(ids[0]!)).toBeNull();
      const saved=await report(ids[1]!);expect(saved).toBeTruthy();
      expect((await app.inject({method:"POST",url:url+"/retry"})).statusCode).toBe(202);
      await waitForCompleted(app,job);
      expect(await report(ids[0]!)).toBeTruthy();
      expect(await report(ids[1]!)).toEqual(saved);
      expect(db.prepare("SELECT COUNT(*) FROM analysis_runs WHERE game_id=?").pluck().get(ids[1])).toBe(1);
    }finally{search.mockRestore();db.close();}
  });

  it("includes matching game history in baseline, played-move and verification searches",async()=>{
    const calls:Parameters<UciEngine["analyze"]>[]=[];
    const original=UciEngine.prototype.analyze;
    const spy=vi.spyOn(UciEngine.prototype,"analyze").mockImplementation(async function(this:UciEngine,...args){calls.push(args);return original.apply(this,args);});
    try{
      const app=await buildApp(config(true,false));apps.push(app);
      await app.inject({method:"POST",url:"/api/v1/imports/pgn",payload:{pgn:FOOLS_MATE,playerName:"Alice"}});
      const job=await requestAllAnalysis(app);await waitForCompleted(app,job);
      expect(calls.filter(args=>args[3]?.length)).not.toHaveLength(0);
      expect(calls.filter(args=>args[5])).not.toHaveLength(0);
      for(const [fen,,,,,,history] of calls){
        expect(history).toBeDefined();const board=new Chess(history!.initialFen);
        for(const uci of history!.moves)board.move({from:uci.slice(0,2),to:uci.slice(2,4),...(uci.length===5?{promotion:uci[4]}:{})});
        expect(board.fen()).toBe(new Chess(fen).fen());
      }
      expect([...new Set(calls.map(args=>args[6]!.moves.length))].sort()).toEqual([0,1,2,3,4]);
    }finally{spy.mockRestore();}
  });

});

it('checks the saved local time once across a repeated DST hour and feeds scheduled reports to Progress',async()=>{
  const settings=config(true,false);
  const app=await buildApp(settings);apps.push(app);
  const {profileId}=(await app.inject({method:'POST',url:'/api/v1/imports/pgn',payload:{pgn:FOOLS_MATE,playerName:'Alice'}})).json();
  await app.inject({method:'POST',url:'/api/v1/profiles/'+profileId+'/activate'});
  const url='/api/v1/analysis-schedule';
  const save=(time:string|null,zone='Europe/London')=>app.inject({method:'POST',url,payload:{profileId,time,zone}});
  expect((await app.inject({method:'GET',url})).json().schedule).toBeNull();
  expect((await save('25:00')).statusCode).toBe(400);
  expect((await save('01:30','Invalid/Zone')).statusCode).toBe(400);
  expect((await save('01:30')).statusCode).toBe(200);
  const db=new BetterSqlite3(settings.databasePath);
  try{
    const schedule=new AnalysisSchedule(db,new GameQualityService(db,settings,new OpeningGameService(db)));
    schedule.configure(profileId,'01:30','Europe/London',new Date('2025-10-25T19:00Z'));
    await schedule.tick(new Date('2025-10-25T20:00Z'));
    await schedule.tick(new Date('2025-10-26T00:29Z'));
    expect(schedule.status(profileId).job).toBeNull();
    await schedule.tick(new Date('2025-10-26T00:30Z'));
    const status=schedule.status(profileId);
    expect(status.schedule?.queued).toBe(1);
    expect(status.nextDay).toBeDefined();
    await waitForCompleted(app,(status.job as {id:string}).id);
    expect((await app.inject({method:'GET',url:'/api/v1/game-quality/progress'})).json()).toMatchObject({analyzedGames:1,recent:{games:1}});
    expect(schedule.status(profileId).batch).toMatchObject({status:'completed',done:1,total:1});
    await schedule.tick(new Date('2025-10-26T01:30Z'));
    expect(schedule.status(profileId).schedule?.queued).toBe(1);
    schedule.configure(profileId,'02:00','Europe/London',new Date('2025-10-26T01:31Z'));
    await schedule.tick(new Date('2025-10-26T02:05Z'));
    expect(schedule.status(profileId).schedule?.jobId).toBe(status.schedule?.jobId);
    await schedule.tick(new Date('2025-10-27T02:30Z'));
    expect(schedule.status(profileId).schedule?.queued).toBe(0);
    const calls:string[]=[];
    const synced=new AnalysisSchedule(db,new GameQualityService(db,settings,new OpeningGameService(db)),async(source,id,name)=>{
      calls.push([source,id,name].join('/'));
      if(source==='lichess')throw new Error('Offline');
      return {imported:2,rejected:0};
    });
    synced.configure(profileId,'01:00','UTC',new Date('2025-10-27T23:00Z'),{lichess:'Alice',chesscom:'AliceChess'});
    const check=()=>synced.tick(new Date('2025-10-28T01:00Z'));
    await Promise.all([check(),check()]);
    await check();
    expect(calls).toEqual(['lichess/'+profileId+'/Alice','chesscom/'+profileId+'/AliceChess']);
    expect(synced.status(profileId).schedule).toMatchObject({syncResults:{lichess:'failed',chesscom:2},queued:0,skipped:1});
    const cancel= synced.tick(new Date('2025-10-29T01:00Z'));
    synced.configure(profileId,null,'UTC');
    await cancel;
    expect(calls).toHaveLength(3);
    expect((await save(null)).json().schedule).toBeNull();
  }finally{db.close();}
});

it('runs only the opted-in library on restart even when a namesake is active',async()=>{
  const settings=config(true,false);
  const original=await buildApp(settings);
  const {profileId}= (await original.inject({method:'POST',url:'/api/v1/imports/pgn',payload:{pgn:FOOLS_MATE,playerName:'Alice'}})).json();
  await original.inject({method:'POST',url:'/api/v1/profiles/'+profileId+'/activate'});
  await original.close();
  const db=new BetterSqlite3(settings.databasePath);
  try{
    db.prepare("INSERT INTO player_profiles VALUES ('namesake','Alice','2020-01-01')").run();
    db.prepare("UPDATE app_state SET value='namesake' WHERE key='active_profile_id'").run();
    const schedule=new AnalysisSchedule(db,new GameQualityService(db,settings,new OpeningGameService(db)));
    schedule.configure(profileId,'00:00','UTC',new Date('2000-01-01T01:00Z'));
  }finally{db.close();}
  const app=await buildApp(settings);apps.push(app);
  const profiles=(await app.inject({method:'GET',url:'/api/v1/profiles'})).json();
  expect(profiles.activeProfileId).toBe('namesake');
  expect(profiles.profiles.map((p:{gameCount:number})=>p.gameCount).sort()).toEqual([0,1]);
  const url='/api/v1/analysis-schedule';
  expect((await app.inject({method:'GET',url})).json()).toMatchObject({schedule:null,job:null});
  expect((await app.inject({method:'POST',url,payload:{profileId,time:null,zone:'UTC'}})).statusCode).toBe(409);
  await app.inject({method:'POST',url:'/api/v1/profiles/'+profileId+'/activate'});
  const status=(await app.inject({method:'GET',url})).json();
  expect(status.schedule.queued).toBe(1);
  await waitForCompleted(app,status.schedule.jobId);
  expect((await app.inject({method:'GET',url})).json().batch).toMatchObject({status:'completed',done:1});
});
