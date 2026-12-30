import {gameExercises,practiceToday} from './training/practice-progress.js';
import {advise,moveClues,reviewClues} from './move-coach.js';
import {CoachSettings} from './coach-settings.js';
import {areas,type Area,type Rating,type Revision} from '../../../packages/contracts/src/coach.js';
import { DefencePractice } from './games/defence-round.js';
import { AnalysisSchedule, type Sources } from './jobs/analysis-schedule.js';
import {mateLimit,saveMateLimit} from './training/mate-preference.js';
import {FocusRecognitionService,recognitionSummary} from "./training/focus-recognition.js";
import type { RecognitionAnswer } from "../../../packages/contracts/src/api.js";
import {LearningFocusService} from "./training/learning-focus-service.js";
import { DailyPracticeService } from "./training/daily-practice-service.js";
import { GameQualityService } from "./analysis/game-quality-service.js";
import { GameReplayService } from "./games/game-replay-service.js";
import {gameSource} from './games/game-source.js';
import { openingQualityMetrics } from "./openings/opening-quality-metrics.js";
import fs from "node:fs";
import path from "node:path";

import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";

import type { ResponseCategory, WhatChangedCategory } from "../../../packages/contracts/src/api.js";
import type { CandidateSubmission } from "../../../packages/contracts/src/api.js";
import { APP_VERSION } from "../../../packages/contracts/src/version.js";
import { AnalysisService } from "./analysis/analysis-service.js";
import type { AppConfig } from "./config.js";
import { Database } from "./db/database.js";
import { ImportService } from "./imports/import-service.js";
import { LichessSyncService } from "./imports/lichess-sync-service.js";
import { ChessComImportService } from "./imports/chesscom-import-service.js";
import { JobWorker } from "./jobs/job-worker.js";
import { id, now } from "./lib/ids.js";
import { OpeningContentService } from "./openings/opening-content-service.js";
import { OpeningStudyDiscoveryService } from "./openings/opening-study-discovery.js";
import { OpeningStudyService } from "./openings/opening-study-service.js";
import { registerOpeningStudyRoutes } from "./openings/opening-study-routes.js";
import { OpeningGameService } from "./openings/opening-game-service.js";
import { OpeningPgnImportService } from "./openings/opening-pgn-import.js";
import { OpeningLichessImportService } from "./openings/opening-lichess-import.js";
import { OpeningUpdateService } from "./openings/opening-update-service.js";
import { registerOpeningUpdateRoutes } from "./openings/opening-update-routes.js";
import { OpeningReviewService } from "./openings/opening-review-service.js";
import { registerOpeningReviewRoutes } from "./openings/opening-review-routes.js";
import { OpeningTrainingService } from "./openings/opening-training-service.js";
import { OpeningWorkspaceService } from "./openings/opening-workspace-service.js";
import { OpeningCoverageService } from "./openings/opening-coverage-service.js";
import { OpeningAnalysisService } from "./openings/opening-analysis-service.js";
import { OpeningGapDraftService } from "./openings/opening-gap-draft-service.js";
import { registerOpeningGapDraftRoutes } from "./openings/opening-gap-draft-routes.js";
import { OpeningMasterService } from "./openings/opening-master-service.js";
import { OpeningExplorerService } from "./openings/opening-explorer-service.js";
import { OpeningActivityService } from "./openings/opening-activity-service.js";
import { OpeningPreferencesService } from "./openings/opening-preferences-service.js";
import { OpeningPracticeSelectionService } from "./openings/opening-practice-selection-service.js";
import { registerOpeningPracticeSelectionRoutes } from "./openings/opening-practice-selection-routes.js";
import { OpeningPreparationService } from "./openings/opening-preparation-service.js";
import { preparationTarget, registerOpeningPreparationRoutes } from "./openings/opening-preparation-routes.js";
import { TrainingService } from "./training/training-service.js";
import { CandidateTrainingService } from "./training/candidate-training-service.js";
import { V1TrainingService } from "./training/v1-training-service.js";
import { parseGameDays } from "./training/practice-scope.js";
import { AttemptLifecycle } from "./training/attempt-lifecycle.js";
import { activeProfileId, ensureActiveProfile, setActiveProfile } from "./training/profile.js";

import {analysisTiming} from './jobs/analysis-timing.js';
interface JobRow {
  started_at:string|null;
  completed_at:string|null;
  id: string;
  kind: string;
  status: "queued" | "running" | "completed" | "failed";
  progress_current: number;
  progress_total: number;
  payload_json: string;
  result_json: string | null;
  error_message: string | null;
}

function jobResponse(row: JobRow) {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    progressCurrent: row.progress_current,
    progressTotal: row.progress_total,
    result: row.result_json ? JSON.parse(row.result_json) : null,
    error: row.error_message,
  };
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required`);
  return value;
}

export async function buildApp(config: AppConfig): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: 5 * 1024 * 1024,
    logger: process.env.NODE_ENV !== "test",
  });
  const database = new Database(config.databasePath, config.migrationsDir);
  const imports = new ImportService(database.connection);
  const lichessSync = new LichessSyncService(database.connection, imports, config.lichessApiToken);
  const chessCom = new ChessComImportService(database.connection, imports);
  const reviewedInTraining=(attemptId:string)=>gameReplay.recordTrainingReview(attemptId);
  const training = new TrainingService(database.connection,reviewedInTraining);
  const candidateTraining = new CandidateTrainingService(database.connection, config,reviewedInTraining);
  const v1Training = new V1TrainingService(database.connection, config,reviewedInTraining);
  const learningFocus=new LearningFocusService(database.connection,v1Training);
  const recognition=new FocusRecognitionService(database.connection,()=>learningFocus.get());
  app.get('/api/v1/practice/focus',async(request,reply)=>{try{const query=request.query as {gameDays?:unknown;timeControl?:string};return learningFocus.get(parseGameDays(query.gameDays),query.timeControl);}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'Could not load learning focus'});}});
  app.post('/api/v1/practice/focus/start',async(request,reply)=>{try{const body=request.body as {profileId?:unknown;focusId?:unknown;gameDays?:unknown;timeControl?:string};return learningFocus.start(requiredString(body.profileId,'Player'),requiredString(body.focusId,'Focus'),parseGameDays(body.gameDays),body.timeControl);}catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'Could not start focused practice'});}});
  const attempts = new AttemptLifecycle(database.connection);
  app.get<{Params:{planId:string}}>('/api/v1/practice/focus/:planId/recognition',async(request,reply)=>{
    try{return {round:recognition.get(request.params.planId)};}
    catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'Could not load the recognition check'});}
  });
  app.post<{Params:{planId:string}}>('/api/v1/practice/focus/:planId/recognition',async(request,reply)=>{
    try{
      const body=(request.body??{}) as Record<string,unknown>;
      if(body.action==='start')return {round:recognition.start(request.params.planId,typeof body.afterRoundId==='string'?body.afterRoundId:null)};
      if(body.action==='answer') {
        const answer=body.answer as RecognitionAnswer;
        const round=recognition.answer(request.params.planId,requiredString(body.roundId,'Round'),typeof body.index==='number'?body.index:-1,answer);
        return {round,...(round&&!round.position?{summary:recognitionSummary(database.connection,request.params.planId)}:{})};
      }
      throw new Error('Choose a recognition check action.');
    }catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'Could not save the recognition check'});}
  });
  app.post('/api/v1/practice/focus/plan',async(request,reply)=>{
    try{
      const body=(request.body??{}) as Record<string,unknown>;
      const profile=requiredString(body.profileId,'Player');
      const days=parseGameDays(body.gameDays),control=body.timeControl===undefined?undefined:requiredString(body.timeControl,'Time control');
      if(body.action==='keep')return learningFocus.keep(profile,requiredString(body.planId,'Plan'),days,control);
      const fromGame=body.action==='choose_coached';
      if(body.action!=='choose'&&!fromGame)throw new Error('Choose a valid plan action');
      const previous=body.planId===null||body.planId===undefined?null:requiredString(body.planId,'Plan');
      const cohort=fromGame||body.cohort!==undefined?requiredString(body.cohort,'Analysis group'):undefined;
      return learningFocus.choose(profile,requiredString(body.focusId,'Focus'),days,control,previous,cohort,fromGame);
    }catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'Could not save your learning plan'});}
  });
  const openingContent = new OpeningContentService(database.connection);
  const openingStudy=new OpeningStudyService(database.connection);
  const openingImports = new OpeningPgnImportService(database.connection, openingContent);
  const openingLichessImports = new OpeningLichessImportService(openingImports, config.lichessApiToken);
  registerOpeningUpdateRoutes(app, new OpeningUpdateService(database.connection, openingLichessImports));
  const openingTraining = new OpeningTrainingService(database.connection);
  const openingReviews = new OpeningReviewService(database.connection);
  const dailyPractice = new DailyPracticeService(database.connection,openingReviews,v1Training);
  app.get("/api/v1/practice/daily",async(request,reply)=>{
    try{return {...dailyPractice.get(parseGameDays((request.query as {gameDays?:unknown}).gameDays)),today:practiceToday(database.connection)};}
    catch(error){return reply.code(400).send({error:error instanceof Error?error.message:"Could not load your plan"});}
  });
  app.post('/api/v1/practice/daily/duration',async(request,reply)=>{
    const body=request.body as {profileId:string;minutes:number;gameDays?:unknown};
    try{return {...dailyPractice.setMinutes(body.profileId,body.minutes,parseGameDays(body.gameDays)),today:practiceToday(database.connection)};}
    catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'Could not change duration'});}
  });
  app.post("/api/v1/practice/daily/start",async(request,reply)=>{
    try{const body=request.body as {profileId?:unknown;gameDays?:unknown};
      return {...dailyPractice.start(requiredString(body?.profileId,"Player"),parseGameDays(body?.gameDays)),today:practiceToday(database.connection)};}
    catch(error){return reply.code(400).send({error:error instanceof Error?error.message:"Could not start your plan"});}
  });
  const openingWorkspace = new OpeningWorkspaceService(database.connection);
  const openingAnalysis = new OpeningAnalysisService(config, database.connection);
  registerOpeningStudyRoutes(app, openingStudy, new OpeningStudyDiscoveryService(database.connection,openingStudy,config.lichessApiToken),openingAnalysis);
  const openingExplorer = new OpeningExplorerService(database.connection, config.lichessApiToken);
  const openingPreferences = new OpeningPreferencesService(database.connection, Boolean(config.lichessApiToken));
  registerOpeningPracticeSelectionRoutes(app, new OpeningPracticeSelectionService(database.connection,
    openingWorkspace, openingContent, openingPreferences, openingExplorer));
  const openingPreparation = new OpeningPreparationService(database.connection, openingPreferences, openingExplorer,
    openingAnalysis, config.acceptableToleranceCp);
  const openingGames = new OpeningGameService(database.connection, openingPreparation);
  const gameReplay=new GameReplayService(database.connection,openingGames,openingReviews,config.acceptableToleranceCp);
  const defence=new DefencePractice(database.connection,gameReplay,openingAnalysis,config.meaningfulLossCp);
  app.post('/api/v1/games/:gameId/defence',{schema:{body:{type:'object',additionalProperties:false,
    required:['action','snapshotId','checkpointId'],properties:{
      historical:{type:'boolean'},action:{enum:['open','move','restart']},snapshotId:{type:'string',maxLength:100},checkpointId:{type:'string',maxLength:150},
      revision:{type:'string',maxLength:100},move:{type:'string',pattern:'^[a-h][1-8][a-h][1-8][qrbn]?$'}
    }}}},async(request,reply)=>{
      try{return await defence.act((request.params as {gameId:string}).gameId,request.body as Parameters<DefencePractice['act']>[1]);}
      catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'Could not play this defence.'});}
    });
  app.post('/api/v1/games/practice/selection',{schema:{body:{type:'object',additionalProperties:false,required:['type'],properties:{
    type:{enum:['all','blunder','mistake','inaccuracy','attacking','defending','fork','capture','mates','prevent_mate','opening']},source:{enum:['all','lichess','chesscom','pgn']},
    exclude:{type:'array',maxItems:5000,items:{type:'string',maxLength:256}},includeReviewed:{type:'boolean'},maxMateIn:{type:'integer',minimum:1,maximum:4}}}}},async(request,reply)=>{
    try{const body=request.body as {type:import('../../../packages/contracts/src/api.js').GameErrorType;source?:import('../../../packages/contracts/src/api.js').GameSource|'all';includeReviewed?:boolean;maxMateIn?:number;exclude?:string[]};
      return gameReplay.selectAcrossGames(body.type,body.source,body.includeReviewed,body.maxMateIn,body.exclude);
    }catch(error){return reply.code(400).send({error:error instanceof Error?error.message:'Could not select practice positions.'});}
  });
  app.get("/api/v1/games/:gameId/replay",async(request,reply)=>{
    try {return gameReplay.get((request.params as {gameId:string}).gameId);}
    catch(error) {return reply.code(400).send({error:error instanceof Error?error.message:"Could not load saved game review."});}
  });
  app.post("/api/v1/games/:gameId/replay",{schema:{body:{type:"object",additionalProperties:false,
    required:["snapshotId","version","action"],properties:{snapshotId:{type:"string",minLength:1,maxLength:100},version:{type:"integer",minimum:0},
      action:{enum:["latest","next","previous","jump","retry","answer","reveal","refresh","schedule","skip","key_study","next_key","practice_start","practice_next","practice_skip","practice_exit","review_point","review_status"]},ply:{type:"integer",minimum:0,maximum:10000},
      reviewed:{type:"boolean"},preferEngine:{type:"boolean"},reviewStatus:{enum:["not_started","in_progress","complete"]},
      maxMateIn:{type:"integer",minimum:1,maximum:4},
      filters:{type:"array",minItems:1,maxItems:7,uniqueItems:true,items:{enum:["recommended","mistakes","opening","attacking","defending","mates","prevent_mate"]}},
      checkpointId:{type:"string",minLength:1,maxLength:200},moveUci:{type:"string",pattern:"^[a-h][1-8][a-h][1-8][qrbn]?$"}}}}},async(request,reply)=>{
    try {return gameReplay.act((request.params as {gameId:string}).gameId,request.body as import("../../../packages/contracts/src/api.js").GameReplayAction);}
    catch(error) {return reply.code(400).send({error:error instanceof Error?error.message:"Could not save game review."});}
  });
  const openingCoverage = new OpeningCoverageService(database.connection, config.lichessApiToken, openingExplorer, openingPreparation, openingGames);
  registerOpeningPreparationRoutes(app, database.connection, openingGames, openingPreparation);
  const gameQuality = new GameQualityService(database.connection,config,openingGames);
  app.post("/api/v1/games/analysis",{schema:{body:{type:"object",additionalProperties:false,properties:{all:{type:"boolean"},gameIds:{type:"array",maxItems:10000,items:{type:"string",minLength:1,maxLength:100}},reanalyse:{type:"boolean"},missingOnly:{type:"boolean"}},oneOf:[{required:["all"],properties:{all:{const:true}},not:{required:["gameIds"]}},{required:["gameIds"],not:{required:["all"]}}]}}},async(request,reply)=>{
    const profileId=activeProfileId(database.connection);if(!profileId)return reply.code(400).send({error:"Choose a player first"});
    try{return reply.code(202).send(gameQuality.enqueue(profileId,request.body as {all?:boolean;gameIds?:string[];reanalyse?:boolean},(request.body as {missingOnly?:boolean}).missingOnly===true));}
    catch(error){return reply.code(400).send({error:error instanceof Error?error.message:"Could not request analysis"});}
  });
  app.get("/api/v1/games/:gameId/quality",async(request,reply)=>{
    try{return gameQuality.report((request.params as {gameId:string}).gameId,activeProfileId(database.connection)??"");}
    catch{return reply.code(404).send({error:"Game not found"});}
  });
  app.get("/api/v1/game-quality/progress",async(request,reply)=>{
    const query=request.query as {cohort?:string;timeControl?:string;platform?:string;period?:string;size?:string;color?:string};
    try{return gameQuality.trends(activeProfileId(database.connection)??"",query.cohort,query.timeControl,query.platform,query.period==='week'?Date.now():undefined,Number(query.size??20),query.color);}
    catch(error){return reply.code(400).send({error:error instanceof Error?error.message:"Could not load progress"});}
  });
  const analysis = new AnalysisService(database.connection, config);
  analysis.backfillBlunderChecks();
  analysis.backfillWhatChanged();
  analysis.backfillCandidates();
  analysis.backfillV1();
  const worker = new JobWorker(database.connection, analysis, config.stockfishGameWorkers);
  const schedule=new AnalysisSchedule(database.connection,gameQuality,(source,profileId,username)=>
    source==='lichess'?lichessSync.sync(50,{profileId,username}):chessCom.sync({profileId,username},false,profileId));
  let checking:Promise<void>|undefined;
  const checkSchedule=()=>{
    checking??=schedule.tick().catch(error=>app.log.error(error,'Scheduled analysis check failed')).finally(()=>{checking=undefined;});
  };
  const timer=config.runWorker?setInterval(checkSchedule,30000):null;
  if(config.runWorker){checkSchedule();worker.start();}
  app.get('/api/v1/analysis-schedule',async()=>{
    const profile=activeProfileId(database.connection);
    return profile?{...schedule.status(profile),available:config.runWorker}:null;
  });
  app.post('/api/v1/analysis-schedule',{schema:{body:{type:'object',additionalProperties:false,
    required:['profileId','time','zone'],properties:{sources:{type:'object',additionalProperties:false,properties:{
      lichess:{type:'string',minLength:1,maxLength:30},chesscom:{type:'string',minLength:1,maxLength:50}}},
      profileId:{type:'string'},time:{type:['string','null'],maxLength:5},zone:{type:'string',minLength:1,maxLength:80}}}}},
    async(request,reply)=>{
      const {profileId,time,zone,sources={}}=request.body as {profileId:string;time:string|null;zone:string;sources?:Sources};
      if(profileId!==activeProfileId(database.connection))return reply.code(409).send({error:'Player changed. Reload Profile.'});
      if(time!==null&&!config.runWorker)return reply.code(409).send({error:'The analysis worker is disabled.'});
      if(time!==null&&((sources.lichess&&sources.lichess!==lichessSync.connection().username)||
        (sources.chesscom&&sources.chesscom!==chessCom.connection().username)))return reply.code(409).send({error:'Account changed. Reload Profile.'});
      try{schedule.configure(profileId,time,zone,new Date(),sources);}
      catch{return reply.code(400).send({error:'Choose a valid time and time zone.'});}
      return {...schedule.status(profileId),available:config.runWorker};
    });


  const player=()=>activeProfileId(database.connection);
  app.get('/api/v1/coach/settings',async(_,reply)=>{
    const id=player();
    if(!id)return reply.code(400).send({error:'Select a player.'});
    return new CoachSettings(database.connection,id).settings();
  });
  app.post<{Body:Revision & {area:Area;profileId:string}}>('/api/v1/coach/settings',{schema:{body:{
    type:'object',additionalProperties:false,required:['profileId','area','version','model','prompt'],
    properties:{profileId:{type:'string'},area:{enum:areas},version:{type:'integer',minimum:0},model:{type:'string',maxLength:100},prompt:{type:'string',maxLength:800}}
  }}},async({body},reply)=>{
    if(body.profileId!==player())return reply.code(409).send({error:'Player changed. Reload Profile.'});
    const {area,profileId,prompt,version,model}=body;
    try{return new CoachSettings(database.connection,profileId).save(area,{prompt,version,model});}
    catch(e){return reply.code(409).send({error:e instanceof Error?e.message:'Could not save prompt.'});}
  });
  const grade={type:'integer',minimum:0,maximum:10};
  app.post<{Body:Rating & {ticket:string}}>('/api/v1/coach/rate',{schema:{body:{
    type:'object',additionalProperties:false,required:['ticket','baseline','score','critical'],
    properties:{ticket:{type:'string',pattern:'^[a-f0-9]{64}:[a-f0-9]{64}$'},baseline:grade,score:grade,critical:{type:'boolean'}}
  }}},async({body},reply)=>{
    const id=player();
    if(!id)return reply.code(409).send({error:'Player changed.'});
    const {ticket,baseline,score,critical}=body;
    try{new CoachSettings(database.connection,id).rate(ticket,{baseline,score,critical});return {saved:true};}
    catch{return reply.code(409).send({error:'Comparison unavailable for this player.'});}
  });
  app.post<{Body:{fen:string;uci:string;played?:string;previous?:{fen:string;uci:string};confirmation?:string;ask?:boolean;area?:'opening'|'review'}}>('/api/v1/coach/move',{schema:{body:{
    type:'object',additionalProperties:false,required:['fen','uci'],properties:{
    played:{type:'string',pattern:'^[a-h][1-8][a-h][1-8][qrbn]?$'},
    previous:{type:'object',additionalProperties:false,required:['fen','uci'],properties:{
      fen:{type:'string',maxLength:120},uci:{type:'string',pattern:'^[a-h][1-8][a-h][1-8][qrbn]?$'}}},
    area:{enum:['review','opening']},fen:{type:'string',maxLength:120},uci:{type:'string',pattern:'^[a-h][1-8][a-h][1-8][qrbn]?$'},confirmation:{type:'string',pattern:'^[a-f0-9]{64}$'},ask:{type:'boolean'}
  }}}},async({body},reply)=>{
    const {fen,uci,ask,area='review'}=body;
    try{
      const {san,facts}=area==='review'&&body.played
        ?reviewClues(fen,uci,body.played,body.previous):moveClues(fen,uci);
      const id=player();
      if(!id)return {san,facts,enabled:false,selected:false};
      return await advise(new CoachSettings(database.connection,id),area,fen.split(' ').slice(0,4).join(' ')+uci,san,facts,ask===true,fetch,body.confirmation);
    }catch{return reply.code(400).send({error:'This move is unavailable in this position.'});}
  });
  type LessonRequest={area:'weekly'|'plan';topic:string;control?:string;cohort?:string;platform?:string;color?:string;days?:number;confirmation?:string;ask?:boolean};
  const filter={type:'string',maxLength:500};
  app.post<{Body:LessonRequest}>('/api/v1/coach/lesson',{schema:{body:{
    type:'object',additionalProperties:false,required:['area','topic'],properties:{
      area:{enum:['weekly','plan']},topic:filter,control:filter,cohort:filter,platform:filter,color:filter,days:{enum:[1,2,7,30,90]},confirmation:{type:'string',pattern:'^[a-f0-9]{64}$'},ask:{type:'boolean'}
    }
  }}},async({body},reply)=>{
    const id=player();
    if(!id)return reply.code(409).send({error:'Select a player.'});
    const {area,topic,control,platform,cohort,color,days,ask}=body;
    const store=new CoachSettings(database.connection,id);
    if(area==='plan'){
      const plan=learningFocus.get(days??null,control);
      const focus=plan.focus;
      if(!focus||topic!==focus.id||plan.personalPlan?.evidenceStatus==='superseded')return reply.code(409).send({error:'Refresh your focus first.'});
      const facts=[focus.nextStep,focus.lesson?.warning,focus.lesson?.habit].filter((s):s is string=>!!s);
      return advise(store,area,JSON.stringify([topic,focus.itemIds]),focus.title,facts,ask===true,fetch,body.confirmation);
    }
    const trends=gameQuality.trends(id,cohort,control,platform,Date.now(),20,color);
    const lesson=trends.weekly?.lessons.find(l=>l.id===topic);
    if(!lesson)return reply.code(409).send({error:'Refresh your weekly lesson first.'});
    const facts=[lesson.habit];
    if(lesson.games)facts.push(`Review this pattern in ${lesson.games} of ${trends.recent.games} comparable games this week.`);
    if(lesson.later?.games)facts.push(`Check why this pattern appeared in ${lesson.later.matches} of ${lesson.later.games} later games.`);
    if(lesson.examples.some(e=>e.itemId&&!e.lastAt))facts.push('Try an unpractised decision from this lesson before viewing the answer.');
    return advise(store,area,JSON.stringify([topic,trends.sources.recent.map(g=>g.gameId)]),lesson.title,facts,ask===true,fetch,body.confirmation);
  });

  app.get("/api/v1/health", async () => {
    database.connection.prepare("SELECT 1").get();
    return { status: "ok", version: APP_VERSION,build:process.env.APP_BUILD_SHA??null };
  });

  app.get("/api/v1/system/engine", async () => ({
    binary: config.stockfishBinary,
    depth: config.stockfishDepth,
    multiPv: config.stockfishMultiPv,
    workerEnabled: config.runWorker,
  }));

  app.get("/api/v1/openings/catalog", async () => openingContent.catalog());

  app.get("/api/v1/openings/progress", async () => openingContent.progress());

  app.get("/api/v1/openings/coverage/recommended", async (request, reply) => {
    try {
      const { rating, local, preferred } = request.query as { rating?: string; local?: string; preferred?: string };
      return await openingCoverage.recommended(rating === undefined ? openingPreferences.get().ratingGroup : Number(rating),
        local === "true" || !openingPreferences.get().useExplorer, preferred);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not recommend opening preparation" });
    }
  });

  app.get("/api/v1/openings/activity", async () => new OpeningActivityService(database.connection).get());

  app.get("/api/v1/openings/quality/metrics", async () => openingQualityMetrics(database.connection));

  app.get("/api/v1/openings/preferences", async () => openingPreferences.get());

  app.patch("/api/v1/openings/preferences", { schema: { body: {
    type: "object", additionalProperties: false, required: ["ratingGroup", "platform", "useExplorer"],
    properties: {
      coverageGoalGames: { type: "integer", minimum: 10, maximum: 10000 },
      explorerSpeeds: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: ["blitz", "rapid", "classical"] } },
      ratingGroup: { type: "integer", enum: [1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500] },
      platform: { type: "string", enum: ["lichess", "chess_com", "fide", "not_sure"] },
      useExplorer: { type: "boolean" }, newMovesPerSession: { type: "integer", minimum: 1, maximum: 10 },
      dailyPracticeGoal: { type: "integer", minimum: 1, maximum: 50 },
      practiceTimeZone: { type: "string", minLength: 1, maxLength: 100 },
      practiceDepth: { type: "integer", minimum: 2, maximum: 20 }, boardSounds: { type: "boolean" },
      practicePace: { type: "string", enum: ["normal", "relaxed"] },
      pauseAfterMove: { type: "string", enum: ["never", "mistakes", "notes", "always"] },
    },
  } } }, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      return openingPreferences.update({
        ...(body.coverageGoalGames === undefined ? {} : { coverageGoalGames: Number(body.coverageGoalGames) }),
        ...(body.explorerSpeeds === undefined ? {} : { explorerSpeeds: body.explorerSpeeds as string[] }),
        ratingGroup: Number(body.ratingGroup),
        platform: body.platform as "lichess" | "chess_com" | "fide" | "not_sure",
        useExplorer: body.useExplorer as boolean,
        ...(body.newMovesPerSession === undefined ? {} : { newMovesPerSession: Number(body.newMovesPerSession) }),
        ...(body.dailyPracticeGoal === undefined ? {} : { dailyPracticeGoal: Number(body.dailyPracticeGoal) }),
        ...(body.practiceTimeZone === undefined ? {} : { practiceTimeZone: body.practiceTimeZone as string }),
        ...(body.practiceDepth === undefined ? {} : { practiceDepth: Number(body.practiceDepth) }),
        ...(body.boardSounds === undefined ? {} : { boardSounds: body.boardSounds as boolean }),
        ...(body.practicePace === undefined ? {} : { practicePace: body.practicePace as "normal" | "relaxed" }),
        ...(body.pauseAfterMove === undefined ? {} : { pauseAfterMove: body.pauseAfterMove as "never" | "mistakes" | "notes" | "always" }),
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not save opening preferences" });
    }
  });

  app.get("/api/v1/openings/repertoires/:repertoireId", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      return openingWorkspace.repertoire(repertoireId);
    } catch (error) {
      return reply.code(404).send({ error: error instanceof Error ? error.message : "Opening repertoire not found" });
    }
  });

  app.delete("/api/v1/openings/repertoires/:repertoireId", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      return openingWorkspace.deleteRepertoire(repertoireId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not delete opening repertoire" });
    }
  });

  app.post("/api/v1/openings/library/delete", { schema: { body: {
    type: "object", required: ["confirmed", "repertoireIds"], additionalProperties: false,
    properties: { confirmed: { type: "boolean" }, repertoireIds: {
      type: "array", uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 200 },
    } },
  } } }, async (request, reply) => {
    try {
      const body = request.body as { confirmed: boolean; repertoireIds: string[] };
      return openingWorkspace.deleteLibrary(body.repertoireIds, body.confirmed);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not delete opening library" });
    }
  });

  app.delete("/api/v1/openings/repertoires/:repertoireId/lines/:lineId", async (request, reply) => {
    try {
      const { repertoireId, lineId } = request.params as { repertoireId: string; lineId: string };
      return openingWorkspace.deleteLine(repertoireId, lineId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not delete opening line" });
    }
  });

  app.patch("/api/v1/openings/repertoires/:repertoireId/archive", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (typeof body.archived !== "boolean") throw new Error("Archive state is required");
      return openingWorkspace.setRepertoireArchived(repertoireId, body.archived);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not update repertoire archive" });
    }
  });

  app.patch("/api/v1/openings/repertoires/:repertoireId/lines/:lineId/archive", async (request, reply) => {
    try {
      const { repertoireId, lineId } = request.params as { repertoireId: string; lineId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (typeof body.archived !== "boolean") throw new Error("Archive state is required");
      return openingWorkspace.setLineArchived(repertoireId, lineId, body.archived);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not update line archive" });
    }
  });

  app.patch("/api/v1/openings/repertoires/:repertoireId", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      return openingWorkspace.renameRepertoire(repertoireId, requiredString(body.name, "Repertoire name"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not rename repertoire" });
    }
  });

  app.patch("/api/v1/openings/repertoires/:repertoireId/lines/:lineId", async (request, reply) => {
    try {
      const { repertoireId, lineId } = request.params as { repertoireId: string; lineId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      const direction = body.direction === "earlier" || body.direction === "later" ? body.direction : undefined;
      const title = typeof body.title === "string" ? body.title : undefined;
      if (title === undefined && direction === undefined) throw new Error("Choose a line change");
      return openingWorkspace.updateLineMetadata(repertoireId, lineId, {
        ...(title !== undefined ? { title } : {}),
        ...(direction !== undefined ? { direction } : {}),
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not update opening line" });
    }
  });

  app.get("/api/v1/openings/repertoires/:repertoireId/export.pgn", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      const exported = openingWorkspace.exportPgn(repertoireId);
      return reply
        .type("application/x-chess-pgn; charset=utf-8")
        .header("Content-Disposition", `attachment; filename="${exported.filename}"`)
        .send(exported.pgn);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not export repertoire" });
    }
  });

  app.post("/api/v1/openings/repertoires/:repertoireId/lines/:lineId/moves", async (request, reply) => {
    try {
      const { repertoireId, lineId } = request.params as { repertoireId: string; lineId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      return openingWorkspace.addMove({
        repertoireId,
        lineId,
        afterPly: Number(body.afterPly),
        moveUci: requiredString(body.moveUci, "Move"),
        branchTitle: typeof body.branchTitle === "string" ? body.branchTitle : undefined,
        summary: typeof body.summary === "string" ? body.summary : undefined,
        requestId: body.requestId === undefined ? undefined : requiredString(body.requestId, "Builder request"),
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not save opening move" });
    }
  });

  app.post("/api/v1/openings/repertoires/:repertoireId/lines/:lineId/moves/undo", async (request, reply) => {
    try {
      const { repertoireId, lineId } = request.params as { repertoireId: string; lineId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      return openingWorkspace.undoLastMove(repertoireId, lineId, requiredString(body.moveId, "Move"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not undo opening move" });
    }
  });

  app.post("/api/v1/openings/repertoires/:repertoireId/lines/:lineId/sequence", async (request, reply) => {
    try {
      const { repertoireId, lineId } = request.params as { repertoireId: string; lineId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      return openingWorkspace.addSequence(repertoireId, lineId, Number(body.afterPly), body.moveUcis as string[], requiredString(body.requestId, "Analysis request"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not add analysis sequence" });
    }
  });

  app.patch("/api/v1/openings/repertoires/:repertoireId/moves/:moveId/explanation", async (request, reply) => {
    try {
      const { repertoireId, moveId } = request.params as { repertoireId: string; moveId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      return openingWorkspace.updateExplanation(
        repertoireId,
        moveId,
        requiredString(body.summary, "Explanation"),
      );
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not save explanation" });
    }
  });

  app.patch("/api/v1/openings/repertoires/:repertoireId/moves/:moveId/comment", async (request, reply) => {
    try {
      const { repertoireId, moveId } = request.params as { repertoireId: string; moveId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (typeof body.comment !== "string") throw new Error("Learning comment must be text");
      if (body.ideaHint !== undefined && typeof body.ideaHint !== "string") throw new Error("Idea hint must be text");
      return openingWorkspace.updateLearningComment(repertoireId, moveId, body.comment, body.ideaHint as string | undefined);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not save learning comment" });
    }
  });

  app.get("/api/v1/openings/repertoires/:repertoireId/coverage/repertoire", async (request,reply) => {
    try {
      const {repertoireId}=request.params as {repertoireId:string};
      const {rating,offset,refresh,local,maxPlies,planOffset,snapshot}=request.query as {rating?:string;offset?:string;refresh?:string;local?:string;maxPlies?:string;planOffset?:string;snapshot?:string};
      return await openingCoverage.wholeRepertoire(repertoireId,rating?Number(rating):1600,{
        ...(offset===undefined?{}:{offset:Number(offset)}),...(maxPlies===undefined?{}:{maxPlies:Number(maxPlies)}),
        ...(planOffset===undefined?{}:{planOffset:Number(planOffset)}),...(snapshot===undefined?{}:{snapshot}),refresh:refresh==="true",local:local==="true"});
    } catch(error) {return reply.code(400).send({error:error instanceof Error?error.message:"Could not check the repertoire"});}
  });

  app.get("/api/v1/openings/repertoires/:repertoireId/coverage", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      const { rating, offset, throughMove, lineId, refresh, local } = request.query as {
        rating?: string; offset?: string; throughMove?: string; lineId?: string; refresh?: string; local?: string;
      };
      return await openingCoverage.coverage(repertoireId, rating ? Number(rating) : 1600, {
        ...(offset === undefined ? {} : { offset: Number(offset) }),
        ...(throughMove === undefined ? {} : { throughMove: Number(throughMove) }),
        ...(lineId === undefined ? {} : { lineId }), refresh: refresh === "true", local: local === "true",
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not check opening coverage" });
    }
  });

  app.patch("/api/v1/openings/repertoires/:repertoireId/coverage/task", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      const body = (request.body ?? {}) as { taskId: string; action: "later" | "skip" | "restore" };
      return await openingCoverage.chooseTask(repertoireId, requiredString(body.taskId, "Task"), body.action);
    } catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not update this suggestion" }); }
  });

  app.patch("/api/v1/openings/repertoires/:repertoireId/coverage/boundary", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (typeof body.preparedEnough !== "boolean") throw new Error("Choose whether preparation stops here");
      return openingCoverage.boundary(repertoireId, requiredString(body.positionId, "Position"), body.preparedEnough);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not update preparation boundary" });
    }
  });

  app.post("/api/v1/openings/analysis", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const controller = new AbortController();
      reply.raw.once("close", () => { if (!reply.raw.writableEnded) controller.abort(); });
      return await openingAnalysis.analyze(requiredString(body.fen, "Position"), body.moveUcis as string[] | undefined, controller.signal);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not analyse opening position" });
    }
  });

  registerOpeningGapDraftRoutes(app,new OpeningGapDraftService(database.connection,openingAnalysis));
  const masterEvidence = new OpeningMasterService(database.connection, config.lichessApiToken);
  app.get("/api/v1/openings/masters", async (request, reply) => {
    try { return await masterEvidence.position(requiredString((request.query as {fen?:string}).fen,"Position")); }
    catch(error) { return reply.code(400).send({error:error instanceof Error?error.message:"Master data unavailable"}); }
  });

  app.get("/api/v1/openings/explorer", async (request, reply) => {
    try {
      const { fen, rating, speeds } = request.query as { fen?: string; rating?: string; speeds?: string };
      return await openingExplorer.position(requiredString(fen, "Position"), rating ? Number(rating) : 1600, false, speeds ?? openingPreferences.get().explorerSpeeds?.join(","));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not load practical move frequencies" });
    }
  });

  app.post("/api/v1/openings/imports/pgn/preview", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      return openingImports.preview({
        pgn: requiredString(body.pgn, "PGN"),
        learnerColor: body.learnerColor as "white" | "black" | "both",
        name: typeof body.name === "string" ? body.name : undefined,
        sourceType: body.sourceType as "self_authored" | "book_notes" | "lichess_study" | "licensed_pgn" | undefined,
        sourceTitle: typeof body.sourceTitle === "string" ? body.sourceTitle : undefined,
        sourceAuthor: typeof body.sourceAuthor === "string" ? body.sourceAuthor : undefined,
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not preview opening PGN" });
    }
  });

  app.post("/api/v1/openings/imports/pgn", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      return openingImports.import({
        pgn: requiredString(body.pgn, "PGN"),
        learnerColor: body.learnerColor as "white" | "black" | "both",
        name: typeof body.name === "string" ? body.name : undefined,
        sourceType: body.sourceType as "self_authored" | "book_notes" | "lichess_study" | "licensed_pgn" | undefined,
        sourceTitle: typeof body.sourceTitle === "string" ? body.sourceTitle : undefined,
        sourceAuthor: typeof body.sourceAuthor === "string" ? body.sourceAuthor : undefined,
        ownershipConfirmed: body.ownershipConfirmed === true,
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not import opening PGN" });
    }
  });

  app.post("/api/v1/openings/imports/lichess/preview", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      return await openingLichessImports.preview({
        studyUrl: requiredString(body.studyUrl, "Lichess Study URL"),
        learnerColor: body.learnerColor as "white" | "black" | "both",
        name: typeof body.name === "string" ? body.name : undefined,
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not preview Lichess Study" });
    }
  });

  app.post("/api/v1/openings/imports/lichess", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      return await openingLichessImports.import({
        studyUrl: requiredString(body.studyUrl, "Lichess Study URL"),
        learnerColor: body.learnerColor as "white" | "black" | "both",
        name: typeof body.name === "string" ? body.name : undefined,
        selectedChapterIndexes: Array.isArray(body.selectedChapterIndexes)
          ? body.selectedChapterIndexes.map(Number)
          : undefined,
        ownershipConfirmed: body.ownershipConfirmed === true,
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not import Lichess Study" });
    }
  });

  app.get("/api/v1/openings/lessons/active", async () => openingTraining.active());

  app.post("/api/v1/openings/repertoires/:repertoireId/lessons/start", async (request, reply) => {
    try {
      const { repertoireId } = request.params as { repertoireId: string };
      return openingTraining.start(repertoireId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not start opening lesson" });
    }
  });

  app.post("/api/v1/openings/repertoires/:repertoireId/lines/:lineId/lessons/start", async (request, reply) => {
    try {
      const { repertoireId, lineId } = request.params as { repertoireId: string; lineId: string };
      return openingTraining.start(repertoireId, lineId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not start opening line" });
    }
  });

  app.post("/api/v1/openings/lessons/:attemptId/move", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      const body = request.body as { moveUci?: unknown };
      return openingTraining.answerMove(attemptId, requiredString(body?.moveUci, "Move"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not check opening move" });
    }
  });

  app.post("/api/v1/openings/lessons/:attemptId/why", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      const body = (request.body ?? {}) as { concept?: unknown; reveal?: unknown };
      if (body.reveal === true) return openingTraining.answerWhy(attemptId, null);
      return openingTraining.answerWhy(attemptId, requiredString(body.concept, "Reason"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not check explanation" });
    }
  });

  app.post("/api/v1/openings/lessons/:attemptId/continue", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      return openingTraining.continue(attemptId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not continue opening lesson" });
    }
  });

  registerOpeningReviewRoutes(app, database.connection, openingReviews, openingGames, openingAnalysis);

  app.post("/api/v1/imports/pgn/preview", async (request, reply) => {
    try {
      const body = request.body as { pgn?: unknown };
      return imports.preview(requiredString(body?.pgn, "PGN"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid request" });
    }
  });

  app.post("/api/v1/imports/pgn", async (request, reply) => {
    try {
      const body = request.body as { pgn?: unknown; playerName?: unknown };
      return reply.code(202).send(imports.import(
        requiredString(body?.pgn, "PGN"),
        requiredString(body?.playerName, "Player name"),
      ));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid request" });
    }
  });

  app.get("/api/v1/lichess/connection", async () => lichessSync.connection());

  app.get("/api/v1/chesscom/connection", async () => chessCom.connection());
  app.post("/api/v1/chesscom/connect", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      if(body.profileId!==undefined&&body.profileId!==activeProfileId(database.connection))throw new Error("Your player changed. Reload Profile before saving a username.");
      return await chessCom.connect(requiredString(body.username, "Chess.com username"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not connect Chess.com" });
    }
  });
  app.post("/api/v1/chesscom/import", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      return await chessCom.importMonth(requiredString(body.month, "Month"), {
        ...(body.profileId === undefined ? {} : {profileId: requiredString(body.profileId, 'Player')}),
        ...(body.username === undefined ? {} : {username: requiredString(body.username, 'Chess.com username')}),
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not import Chess.com games" });
    }
  });

  app.post('/api/v1/chesscom/sync', async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (body.automatic !== undefined && typeof body.automatic !== 'boolean') throw new Error('Invalid automatic-sync choice');
      return await chessCom.sync({
        ...(body.profileId === undefined ? {} : {profileId: requiredString(body.profileId, 'Player')}),
        ...(body.username === undefined ? {} : {username: requiredString(body.username, 'Chess.com username')}),
      }, body.automatic === true);
    } catch (error) {
      return reply.code(400).send({error: error instanceof Error ? error.message : 'Could not sync Chess.com games'});
    }
  });

  app.post("/api/v1/lichess/connect", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      if(body.profileId!==undefined&&body.profileId!==activeProfileId(database.connection))throw new Error("Your player changed. Reload Profile before saving a username.");
      return await lichessSync.connect(requiredString(body.username, "Lichess username"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not connect Lichess" });
    }
  });

  app.post("/api/v1/lichess/sync", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await lichessSync.sync(body.maxGames === undefined ? 50 : Number(body.maxGames));
      return reply.code(result.jobId ? 202 : 200).send(result);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not sync Lichess games" });
    }
  });

  app.get("/api/v1/imports/:batchId", async (request, reply) => {
    const { batchId } = request.params as { batchId: string };
    const row = database.connection.prepare(`
      SELECT id, status, imported_count, duplicate_count, rejected_count,
             errors_json, created_at, completed_at
      FROM import_batches WHERE id = ?
    `).get(batchId) as Record<string, unknown> | undefined;
    if (!row) return reply.code(404).send({ error: "Import batch not found" });
    return { ...row, errors: JSON.parse(String(row.errors_json)), errors_json: undefined };
  });

  const timedJob=(row:JobRow)=>({
    ...jobResponse(row),
    timing:analysisTiming(database.connection,row,config.stockfishGameWorkers??1,analysis.currentSearches())
  });
  const latestJob=()=>{
    const profile=activeProfileId(database.connection);
    if(!profile)return null;
    return database.connection.prepare(`SELECT * FROM jobs WHERE kind='analyze_games'
      AND json_extract(payload_json,'$.profileId')=? AND json_extract(payload_json,'$.requestedByUser')=1
      ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,rowid DESC LIMIT 1`).get(profile) as JobRow|undefined;
  };
  app.get("/api/v1/jobs/latest", async () => {
    const row=latestJob();
    return row?timedJob(row):null;
  });
  app.get("/api/v1/jobs/active", async () => {
    const row=latestJob();
    return row&&row.status!=="completed"?timedJob(row):null;
  });

  app.get("/api/v1/jobs/:jobId", async (request, reply) => {
    const { jobId } = request.params as { jobId: string };
    const row = database.connection.prepare(`
      SELECT id, kind, status, started_at, completed_at, progress_current, progress_total, payload_json,
             result_json, error_message
      FROM jobs WHERE id = ?
    `).get(jobId) as JobRow | undefined;
    if (!row || JSON.parse(row.payload_json).profileId!==activeProfileId(database.connection)) return reply.code(404).send({ error: "Job not found" });
    return timedJob(row);
  });

  app.post("/api/v1/jobs/:jobId/stop",async(request,reply)=>{
    const jobId=(request.params as {jobId:string}).jobId;
    const row=database.connection.prepare("SELECT payload_json,status FROM jobs WHERE id=?").get(jobId) as {payload_json:string;status:string}|undefined;
    if(!row||JSON.parse(row.payload_json).profileId!==activeProfileId(database.connection))return reply.code(404).send({error:"Job not found"});
    if(!["queued","running"].includes(row.status))return reply.code(409).send({error:"This analysis is no longer running"});
    const payload={...JSON.parse(row.payload_json),stopRequested:true};
    database.connection.prepare("UPDATE jobs SET payload_json=? WHERE id=?").run(JSON.stringify(payload),jobId);
    if(row.status==="queued")database.connection.prepare("UPDATE jobs SET status='completed',result_json=?,completed_at=? WHERE id=?").run(JSON.stringify({stopped:true,analyzed:0,items:0}),now(),jobId);
    return {message:"Analysis will stop when games in progress finish. Completed reports are kept."};
  });

  app.post("/api/v1/jobs/:jobId/retry", async (request, reply) => {
    const { jobId } = request.params as { jobId: string };
    const owner=database.connection.prepare("SELECT payload_json FROM jobs WHERE id=?").get(jobId) as {payload_json:string}|undefined;
    if(!owner||JSON.parse(owner.payload_json).profileId!==activeProfileId(database.connection)||!JSON.parse(owner.payload_json).requestedByUser)return reply.code(404).send({error:"Job not found"});
    const result = database.connection.prepare(`
      UPDATE jobs SET status = 'queued', error_message = NULL,
        started_at = NULL, completed_at = NULL WHERE id = ? AND status = 'failed'
    `).run(jobId);
    if (result.changes === 0) return reply.code(409).send({ error: "Only failed jobs can be retried" });
    database.connection.prepare("UPDATE jobs SET payload_json=? WHERE id=?").run(JSON.stringify({...JSON.parse(owner.payload_json),stopRequested:false}),jobId);
    return reply.code(202).send({ id: jobId, status: "queued" });
  });

  app.get("/api/v1/openings/game-inbox", async () => {
    const profileId = activeProfileId(database.connection);
    return profileId
      ? openingGames.inbox(profileId)
      : { groups: [], totalGroups: 0, unreviewedGroups: 0, repeatedGroups: 0 };
  });

  app.patch("/api/v1/openings/game-inbox/:groupKey/reviewed", async (request, reply) => {
    try {
      const { groupKey } = request.params as { groupKey: string };
      const profileId = activeProfileId(database.connection);
      if (!profileId) throw new Error("Opening inbox item not found");
      return openingGames.markInboxGroupReviewed(profileId, requiredString(groupKey, "Inbox item"));
    } catch (error) {
      return reply.code(404).send({ error: error instanceof Error ? error.message : "Opening inbox item not found" });
    }
  });

  app.post("/api/v1/openings/game-inbox/:groupKey/prepare", async (request, reply) => {
    try {
      const { groupKey } = request.params as { groupKey: string };
      const profileId = activeProfileId(database.connection);
      if (!profileId) throw new Error("Opening inbox item not found");
      const inbox = openingGames.inbox(profileId);
      const group = inbox.groups.find((candidate) => candidate.key === requiredString(groupKey, "Inbox item"));
      const departure = group?.opening.departure;
      if (!group || !departure) throw new Error("Opening inbox item not found");
      if (!["opponent_deviation", "repertoire_ended"].includes(group.opening.status)
        || departure.moverColor === group.opening.repertoire.learnerColor) {
        throw new Error("This item is not an opponent reply to prepare");
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const prepared = database.connection.transaction(() => {
        const result = openingWorkspace.prepareOpponentSurprise({
          repertoireId: group.opening.repertoire.id,
          fenBefore: departure.fenBefore,
          opponentMoveUci: departure.moveUci,
          replyMoveUci: requiredString(body.replyMoveUci, "Your reply"),
          opponentSummary: typeof body.opponentSummary === "string" ? body.opponentSummary : undefined,
          replySummary: typeof body.replySummary === "string" ? body.replySummary : undefined,
        });
        openingPreparation.save({ ...preparationTarget(group), repertoireId: result.repertoire.id }, "line",
          typeof body.replySummary === "string" && body.replySummary.trim()
            ? body.replySummary : group.preparation?.decision?.note ?? "");
        return result;
      })();
      return { ...prepared, inbox: openingGames.inbox(profileId) };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not prepare this opponent reply" });
    }
  });

  // Reuse a list only while both this connection and other SQLite writers
  // have made no changes. Keep one profile at most, entirely in memory.
  let libraryCache:{revision:string;body:string}|undefined;
  const libraryRevision=database.connection.prepare('SELECT total_changes() changes');
  app.get("/api/v1/games", async (_,reply) => {
    const owner=activeProfileId(database.connection)??'';
    const revision=JSON.stringify([owner,libraryRevision.get(),database.connection.pragma('data_version',{simple:true})]);
    reply.type('application/json');
    if(libraryCache?.revision===revision)return libraryCache.body;
    const summaries=gameReplay.summaries();
    const pending=gameReplay.pendingReviews();
    const analyses=gameReplay.libraryAnalysis();
    const reports=gameQuality.reportedGames(owner);
    const exercises=gameExercises(database.connection,owner);
    const result={games: database.connection.prepare(`
      SELECT id, white_name AS white, black_name AS black, player_color AS playerColor,
             result, played_at AS playedAt, analyzed_at AS analyzedAt,identity_key,headers_json,
             EXISTS(SELECT 1 FROM game_review_replays r WHERE r.game_id=games.id) AS hasSavedReview,
             (SELECT json_array_length(s.content_json,'$.points') FROM game_review_replays r
               JOIN game_review_snapshots s ON s.id=r.snapshot_id WHERE r.game_id=games.id) AS reviewDecisions
      FROM games WHERE profile_id = ? ORDER BY julianday(played_at) DESC, created_at DESC, id
    `).all(activeProfileId(database.connection)).map(row=>{const {identity_key,headers_json,...game}=row as Record<string,unknown>&{id:string;identity_key:string|null;headers_json:string};return {...game,hasReport:reports.has(game.id),exercises:exercises.get(game.id),source:gameSource(identity_key,headers_json),analysis:analyses.get(game.id)??null,pendingReview:pending.has(game.id),reviewProgress:pending.get(game.id)??summaries.get(game.id)??{status:"not_started",reviewedCount:0,totalCount:0}};})};
    libraryCache={revision,body:JSON.stringify(result)};
    return libraryCache.body;
  });

  app.get("/api/v1/games/:gameId/review", async (request, reply) => {
    const { gameId } = request.params as { gameId: string };
    const profileId = activeProfileId(database.connection);
    if (!profileId) return reply.code(404).send({ error: "Game not found" });
    const game = database.connection.prepare(`
      SELECT id, white_name AS white, black_name AS black, player_color AS playerColor,
             result, played_at AS playedAt, analyzed_at AS analyzedAt
      FROM games WHERE id = ? AND profile_id = ?
    `).get(gameId, profileId);
    if (!game) return reply.code(404).send({ error: "Game not found" });
    const mistakeRows = database.connection.prepare(`
      SELECT m.ply, m.move_number AS moveNumber, m.san AS playedMove, m.uci AS playedMoveUci,
             ma.centipawn_loss AS centipawnLoss, ma.comparison_loss AS comparisonLoss,
             ma.classification,
             ma.eval_before_cp_white AS evaluationBefore,
             ma.eval_after_cp_white AS evaluationAfter,
             ma.eval_before_mate_white AS evaluationBeforeMate,
             ma.eval_after_mate_white AS evaluationAfterMate,
             m.from_position_id AS beforePositionId,
             ti.id AS trainingItemId,
             COALESCE(ti.id, (
               SELECT diagnosis.id FROM training_items diagnosis
               WHERE diagnosis.source_move_id = m.id AND diagnosis.active = 1
               ORDER BY CASE diagnosis.mode WHEN 'candidate_generation' THEN 0 ELSE 1 END
               LIMIT 1
             )) AS diagnosisItemId,
             bci.explanation
      FROM moves m
      JOIN analysis_runs ar ON ar.game_id = m.game_id AND ar.status = 'completed'
      JOIN move_assessments ma ON ma.run_id = ar.id AND ma.move_id = m.id
      LEFT JOIN training_items ti ON ti.source_move_id = m.id AND ti.mode = 'blunder_check' AND ti.active = 1
      LEFT JOIN blunder_check_items bci ON bci.item_id = ti.id
      WHERE m.game_id = ? AND (ma.meaningful = 1 OR ma.classification = 'inaccuracy')
        AND m.mover_color = (SELECT player_color FROM games WHERE id = ?)
        AND ar.id = (SELECT id FROM analysis_runs WHERE game_id = ? AND status = 'completed' ORDER BY completed_at DESC,rowid DESC LIMIT 1)
      ORDER BY ma.comparison_loss DESC
    `).all(gameId, gameId, gameId) as Array<Record<string, unknown>>;
    const mistakes = mistakeRows.map((mistake) => {
      const diagnosisItemId = typeof mistake.diagnosisItemId === "string" ? mistake.diagnosisItemId : null;
      const concepts = diagnosisItemId ? database.connection.prepare(`
        SELECT c.id, c.family, c.label, tic.source
        FROM training_item_concepts tic JOIN concepts c ON c.id = tic.concept_id
        WHERE tic.item_id = ? AND tic.active = 1
        ORDER BY tic.is_primary DESC, c.family
      `).all(diagnosisItemId) : [];
      const betterCandidates = database.connection.prepare(`
        SELECT el.move_san AS moveSan, el.rank
        FROM position_analyses pa
        JOIN engine_lines el ON el.position_analysis_id = pa.id
        JOIN analysis_runs ar ON ar.id = pa.run_id
        WHERE pa.position_id = ? AND ar.status = 'completed'
          AND ar.id = (SELECT id FROM analysis_runs WHERE game_id = ? AND status = 'completed' ORDER BY completed_at DESC,rowid DESC LIMIT 1)
          AND el.move_uci != '(none)' AND el.move_uci != ?
        ORDER BY el.rank LIMIT 3
      `).all(mistake.beforePositionId, gameId, mistake.playedMoveUci);
      return {
        ...mistake, concepts, betterCandidates,
        beforePositionId: undefined, playedMoveUci: undefined,
      };
    });
    const opening = openingGames.matchGame(gameId, profileId);
    return { game, opening, mistakes };
  });

  app.post("/api/v1/games/:gameId/opening/practice", async (request, reply) => {
    try {
      const { gameId } = request.params as { gameId: string };
      const profileId = activeProfileId(database.connection);
      if (!profileId) throw new Error("Game not found");
      const target = openingGames.practiceTarget(gameId, profileId);
      return openingReviews.startPosition(target.repertoireId, target.positionId, gameId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not start opening practice" });
    }
  });

  app.get("/api/v1/dashboard", async (request, reply) => {
    try {
      const dashboard=v1Training.dashboard(parseGameDays((request.query as { gameDays?: unknown }).gameDays));
      if(!dashboard.profile)return dashboard;
      const practised=[...gameExercises(database.connection,dashboard.profile.id).values()].reduce((sum,row)=>sum+row.practised,0);
      return {...dashboard,practised,today:practiceToday(database.connection)};
    }
    catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid game filter" }); }
  });

  app.get('/api/v1/practice/mate-limit', async () => {
    const profileId=activeProfileId(database.connection);
    return {profileId,maxMateIn:profileId?mateLimit(database.connection,profileId):2};
  });
  app.post('/api/v1/practice/mate-limit',{schema:{body:{type:'object',additionalProperties:false,
    required:['profileId','maxMateIn'],properties:{profileId:{type:'string'},maxMateIn:{type:'integer',minimum:1,maximum:4}}}}},
    async(request,reply)=>{
      const {profileId,maxMateIn}=request.body as {profileId:string;maxMateIn:number};
      if(profileId!==activeProfileId(database.connection))return reply.code(409).send({error:'Player changed. Reload Profile.'});
      saveMateLimit(database.connection,profileId,maxMateIn);
      return {profileId,maxMateIn};
    });

  app.get("/api/v1/profiles", async () => ({
    activeProfileId: activeProfileId(database.connection),
    maxMateIn: mateLimit(database.connection,activeProfileId(database.connection)??''),
    profiles: database.connection.prepare(`
      SELECT p.id, p.display_name AS displayName,
        (SELECT COUNT(*) FROM games g WHERE g.profile_id=p.id) AS gameCount,
        EXISTS(SELECT 1 FROM lichess_connections l WHERE l.profile_id=p.id) AS lichess,
        EXISTS(SELECT 1 FROM chesscom_connections c WHERE c.profile_id=p.id) AS chesscom
      FROM player_profiles p ORDER BY p.created_at,p.rowid
    `).all(),
  }));

  app.post("/api/v1/profiles/:profileId/activate", async (request, reply) => {
    try {
      const { profileId } = request.params as { profileId: string };
      setActiveProfile(database.connection, profileId);
      return reply.code(204).send();
    } catch (error) {
      return reply.code(404).send({ error: error instanceof Error ? error.message : "Player profile not found" });
    }
  });

  app.get("/api/v1/concepts", async () => ({ concepts: v1Training.concepts() }));

  app.patch("/api/v1/training/items/:itemId/classification", async (request, reply) => {
    try {
      const { itemId } = request.params as { itemId: string };
      const body = request.body as { conceptIds?: unknown };
      if (!Array.isArray(body?.conceptIds) || body.conceptIds.some((value) => typeof value !== "string")) {
        throw new Error("Choose one or more diagnoses");
      }
      return { concepts: v1Training.classify(itemId, body.conceptIds as string[]) };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid diagnosis" });
    }
  });

  app.post("/api/v1/training/session", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as { size?: unknown; gameDays?: unknown; category?:unknown };
      return v1Training.createSession(typeof body.size === "number" ? body.size : 10, parseGameDays(body.gameDays),undefined,body.category);
    } catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid practice settings" }); }
  });

  app.get("/api/v1/training/session/active", async () => v1Training.activeSession());

  app.get("/api/v1/training/sessions/:sessionId", async (request, reply) => {
    try {
      const { sessionId } = request.params as { sessionId: string };
      return v1Training.session(sessionId);
    } catch (error) {
      return reply.code(404).send({ error: error instanceof Error ? error.message : "Session not found" });
    }
  });

  app.post("/api/v1/games/:gameId/analyze", async (request, reply) => {
    const { gameId } = request.params as { gameId: string };
    const game = database.connection.prepare("SELECT id FROM games WHERE id = ?").get(gameId);
    if (!game) return reply.code(404).send({ error: "Game not found" });
    try{return reply.code(202).send(gameQuality.enqueue(activeProfileId(database.connection)??"",{gameIds:[gameId],reanalyse:true}));}
    catch{return reply.code(404).send({error:"Game not found"});}
  });

  app.post("/api/v1/training/next", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as { pool?: unknown; itemId?: unknown; gameDays?: unknown };
      return training.next(typeof body.pool === "string" ? body.pool : "due", typeof body.itemId === "string" ? body.itemId : undefined, parseGameDays(body.gameDays));
    } catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid game filter" }); }
  });

  app.post("/api/v1/training/what-changed/next", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as { pool?: unknown; itemId?: unknown; gameDays?: unknown };
      return training.nextWhatChanged(typeof body.pool === "string" ? body.pool : "due", typeof body.itemId === "string" ? body.itemId : undefined, parseGameDays(body.gameDays));
    } catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid game filter" }); }
  });

  app.post("/api/v1/training/candidates/next", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as { pool?: unknown; itemId?: unknown; gameDays?: unknown };
      return candidateTraining.next(typeof body.pool === "string" ? body.pool : "due", typeof body.itemId === "string" ? body.itemId : undefined, parseGameDays(body.gameDays));
    } catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid game filter" }); }
  });

  app.post("/api/v1/training/punish/next", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as { pool?: unknown; itemId?: unknown; gameDays?: unknown };
      return v1Training.nextPunish(typeof body.pool === "string" ? body.pool : "due", typeof body.itemId === "string" ? body.itemId : undefined, parseGameDays(body.gameDays));
    } catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid game filter" }); }
  });

  app.post("/api/v1/training/quiet/next", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as { pool?: unknown; itemId?: unknown; gameDays?: unknown };
      return v1Training.nextQuiet(typeof body.pool === "string" ? body.pool : "due", typeof body.itemId === "string" ? body.itemId : undefined, parseGameDays(body.gameDays));
    } catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid game filter" }); }
  });

  app.post("/api/v1/training/items/:itemId/start", async (request, reply) => {
    try {
      const { itemId } = request.params as { itemId: string };
      const body = (request.body ?? {}) as { sessionId?: unknown };
      return attempts.start(itemId, typeof body.sessionId === "string" ? body.sessionId : undefined);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not start exercise" });
    }
  });

  app.post("/api/v1/training/attempts/:attemptId/answer", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      const body = request.body as { category?: unknown; moveUci?: unknown };
      return training.answer(
        attemptId,
        requiredString(body?.category, "Category") as ResponseCategory,
        requiredString(body?.moveUci, "Move"),
      );
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid answer" });
    }
  });

  app.post("/api/v1/training/attempts/:attemptId/reveal", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      return training.reveal(attemptId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Cannot reveal answer" });
    }
  });

  app.post("/api/v1/training/what-changed/attempts/:attemptId/answer", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      const body = request.body as { category?: unknown; square?: unknown };
      return training.answerWhatChanged(
        attemptId,
        requiredString(body?.category, "Category") as WhatChangedCategory,
        typeof body?.square === "string" ? body.square : "",
      );
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid answer" });
    }
  });

  app.post("/api/v1/training/what-changed/attempts/:attemptId/reveal", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      return training.revealWhatChanged(attemptId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Cannot reveal answer" });
    }
  });

  app.post("/api/v1/training/candidates/attempts/:attemptId/answer", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      const body = request.body as { candidates?: unknown };
      if (!Array.isArray(body?.candidates)) throw new Error("Candidates are required");
      return await candidateTraining.answer(attemptId, body.candidates as CandidateSubmission[]);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid candidates" });
    }
  });

  app.post("/api/v1/training/candidates/attempts/:attemptId/reveal", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      return candidateTraining.reveal(attemptId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Cannot reveal candidates" });
    }
  });

  app.post("/api/v1/training/punish/attempts/:attemptId/answer", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      const body = request.body as { moveUci?: unknown };
      return v1Training.answerPunish(attemptId, requiredString(body?.moveUci, "Move"));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid punishment" });
    }
  });

  app.post("/api/v1/training/punish/attempts/:attemptId/reveal", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      return v1Training.revealPunish(attemptId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Cannot reveal punishment" });
    }
  });

  app.post("/api/v1/training/quiet/attempts/:attemptId/answer", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      const body = request.body as { square?: unknown; moveUci?: unknown; verifyEngine?: unknown };
      if (body?.verifyEngine !== undefined && typeof body.verifyEngine !== "boolean") throw new Error("Choose whether to check the move with Stockfish");
      const answer = body?.verifyEngine === true ? v1Training.answerQuietChecked.bind(v1Training) : v1Training.answerQuiet.bind(v1Training);
      return await answer(
        attemptId,
        requiredString(body?.square, "Piece"),
        requiredString(body?.moveUci, "Move"),
      );
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Invalid quiet-position answer" });
    }
  });

  app.post("/api/v1/training/quiet/attempts/:attemptId/reveal", async (request, reply) => {
    try {
      const { attemptId } = request.params as { attemptId: string };
      return v1Training.revealQuiet(attemptId);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Cannot reveal quiet-position answer" });
    }
  });

  if (fs.existsSync(config.webDistDir)) {
    await app.register(fastifyStatic, { root: path.resolve(config.webDistDir) });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "Not found" });
      return reply.sendFile("index.html");
    });
  }

  app.addHook("onClose", async () => {
    if(timer)clearInterval(timer);
    await checking;
    if (config.runWorker) await worker.close();
    else await analysis.close();
    await candidateTraining.close();
    await v1Training.close();
    await openingAnalysis.close();
    database.close();
  });
  return app;
}
