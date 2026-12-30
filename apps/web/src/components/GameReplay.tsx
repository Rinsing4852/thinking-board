import {MoveCoach} from "./MoveCoach";
import {conciseExplanation,tacticalExample,tacticalLesson,opponentContinuationLabel,betterContinuationLabel} from '../../../../packages/contracts/src/tactical-lessons';
import { useEffect,useRef,useState } from "react";
import type { GameReplayAction,GameReplayResponse } from "../../../../packages/contracts/src/api";
import { get,post } from "../api";
import {DefenceBoard} from "./DefenceBoard";
import { ChessBoard } from "./ChessBoard";
import { GamePracticeControls } from "./GamePracticeControls";
import { GameMoveReport,useGameReport } from "./GameMoveReport";

export function GameReplay({gameId,onRefreshed,requestedPosition,refreshToken=0,focusedPractice,practiceType,maxMateIn=2,lastPosition,onAdvance,onOpenFullGame,onEndRound,onTrain}:{gameId:string;refreshToken?:number;onRefreshed?:()=>void;requestedPosition?:{ply:number;requestId:number;checkpointId?:string}|null;focusedPractice?:boolean;practiceType?:string;maxMateIn?:number;lastPosition?:boolean;onAdvance?:(skipped:boolean)=>void;onOpenFullGame?:()=>void;onEndRound?:()=>void;onTrain?:(itemId:string)=>void}) {
  const [data,setData]=useState<GameReplayResponse|null>(null),[busy,setBusy]=useState(false);
  const [error,setError]=useState(""),[needsReload,setNeedsReload]=useState(false);
  const [sparring,setSparring]=useState<string|null>(null);
  const [walkthrough,setWalkthrough]=useState<{line:number;step:number}|null>(null);
  const pendingRefresh=useRef(false),refreshVersion=useRef(refreshToken);
  const lock=useRef(false),request=useRef<AbortController|null>(null),board=useRef<HTMLDivElement|null>(null);
  const focusBoard=()=>requestAnimationFrame(()=>{
    const target=board.current;if(!target)return;
    target.focus({preventScroll:true});
    const header=document.querySelector('.site-header')?.getBoundingClientRect();
    window.scrollTo({top:window.scrollY+(target.parentElement??target).getBoundingClientRect().top-(header?.bottom??0)-12,behavior:'instant'});
  });
  const showWalkthrough=(value:{line:number;step:number}|null)=>{setWalkthrough(value);focusBoard();};
  const endpoint=`/api/v1/games/${encodeURIComponent(gameId)}/replay`;
  const run=async(action:(signal:AbortSignal)=>Promise<void>,saving=false)=>{
    if(lock.current)return;lock.current=true;setBusy(true);setError("");
    const controller=new AbortController();request.current=controller;
    try {await action(controller.signal);} catch(problem) {
      if(!controller.signal.aborted){setError(problem instanceof Error?problem.message:"Could not load this saved review.");if(saving)setNeedsReload(true);}
    } finally {if(request.current!==controller)return;lock.current=false;if(!controller.signal.aborted){setBusy(false);if(pendingRefresh.current){pendingRefresh.current=false;load();}}}
  };
  const load=()=>void run(async signal=>{const response=await get<GameReplayResponse>(endpoint,signal);if(!signal.aborted){setData(response);setNeedsReload(false);window.dispatchEvent(new Event("game-review-updated"));}});
  useEffect(()=>{
    setData(null);
    load();
    return ()=>{
      request.current?.abort();
      request.current=null;
      lock.current=false;
      pendingRefresh.current=false;
    };
  },[endpoint]);
  useEffect(()=>{
    if(refreshVersion.current===refreshToken)return;refreshVersion.current=refreshToken;
    if(lock.current)pendingRefresh.current=true;else load();
  },[refreshToken]);
  const act=(action:GameReplayAction["action"],details:Partial<Pick<GameReplayAction,"ply"|"checkpointId"|"moveUci"|"filters"|"maxMateIn"|"reviewed"|"reviewStatus"|"preferEngine">>={},focus=false,after?:()=>void)=>{
    if(!data||needsReload)return;
    void run(async signal=>{
      const response=await post<GameReplayResponse>(endpoint,{snapshotId:data.snapshotId,version:data.version,action,...details},signal);
      if(signal.aborted)return;setData(response);
      if(["answer","reveal","review_point","review_status","refresh","latest"].includes(action))window.dispatchEvent(new Event("game-review-updated"));
      if(action==="refresh")onRefreshed?.();
      if(focusedPractice&&['practice_next','practice_skip'].includes(action))onAdvance?.(action==='practice_skip');
      if(focus)focusBoard();
      after?.();
    },true);
  };
  const consumedPosition=useRef<number|null>(null);
  useEffect(()=>{
    if(!requestedPosition||!data||busy||needsReload||consumedPosition.current===requestedPosition.requestId)return;
    if(focusedPractice&&data.updatesAvailable){
      if(data.practice?.status==='active')act('practice_exit');else act('latest',{ply:requestedPosition.ply,...(requestedPosition.checkpointId?{checkpointId:requestedPosition.checkpointId}:{})});
      return;
    }
    consumedPosition.current=requestedPosition.requestId;
    if(focusedPractice){
      const target=data.checkpoints.find(point=>point.id===requestedPosition.checkpointId);
      act('practice_start',{filters:[target?.kind==='opening'?'opening':practiceType==='prevent_mate'?'prevent_mate':practiceType==='mates'?'mates':'mistakes'],maxMateIn,...(requestedPosition.checkpointId?{checkpointId:requestedPosition.checkpointId}:{})},true);return;
    }
    act("latest",{ply:requestedPosition.ply,...(requestedPosition.checkpointId?{checkpointId:requestedPosition.checkpointId}:{})},true);
  },[requestedPosition,data,busy,needsReload]);
  useEffect(()=>setWalkthrough(null),[data?.snapshotId,data?.version]);
  const point=data?.checkpoints.find(point=>point.id===data.activeCheckpointId);
  const defending=Boolean(point?.categories?.includes('defending')&&!point.categories.includes('attacking'));
  const lesson=point?.kind==='engine'?tacticalLesson(point.pattern??'',defending):null;
  const blocked=busy||needsReload||Boolean(focusedPractice&&data?.activeCheckpointId!==requestedPosition?.checkpointId);
  const practiceActive=data?.practice?.status==='active';
  const quality=useGameReport(gameId,refreshToken,!!data&&!focusedPractice&&!practiceActive);
  const keyPly=quality.report?.coach?.decisions[0]?.ply;
  const navigateSection=(selector:string)=>{
    const target=board.current?.closest('.game-replay')?.querySelector<HTMLElement>(selector);
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'start'});
  };
  const markedPoints=data?.checkpoints.filter(point=>!practiceActive||data.practice!.checkpointIds.includes(point.id))??[];
  const teaching=data?.feedback?.teachingLines??[];
  const preceding=point&&data?.moves[point.ply-1];
  const exampleFen=point&&data?.moves[point.ply]?.fenBefore;
  const example=lesson&&exampleFen&&data?.phase==='feedback'?tacticalExample(exampleFen,defending,teaching):null;
  const activeLine=walkthrough?teaching[walkthrough.line]:undefined;
  const frame=walkthrough?activeLine?.steps[walkthrough.step]:null;
  const lineName=(label:string)=>label===opponentContinuationLabel?'After your move':label===betterContinuationLabel?'Alternative':label;
  const frameMove=frame&&exampleFen?Number(exampleFen.split(' ')[5])+Math.floor(((exampleFen.split(' ')[1]==='b'?1:0)+(walkthrough?.step??0))/2):0;
  const nextPoint=data?.checkpoints.find((point,index)=>point.ply>data.currentPly||(point.ply===data.currentPly&&index>data.checkpoints.findIndex(p=>p.id===data.activeCheckpointId)));
  const practiceControls=data&&!focusedPractice&&<GamePracticeControls key={`${data.snapshotId}-${practiceActive}`} data={data} blocked={blocked}
    onAction={(action,details)=>act(action,details??{},action==='practice_start')}/>;
  const canDefend=!practiceActive&&!focusedPractice&&point?.kind==='engine'&&point.categories?.includes('defending');
  const defenceId=canDefend&&data?data.snapshotId+':'+point.id:null;
  if(defenceId&&sparring===defenceId&&data&&point)return <DefenceBoard key={defenceId} game={data} point={point} close={()=>{setSparring(null);focusBoard();}}/>;
  return <section className="panel game-replay"  aria-label="Saved game replay">
    {focusedPractice&&<div className="game-replay-heading"><div><h3>{focusedPractice?'Practise this decision':'Game review'}</h3></div>
      {data&&<small>Feedback saved {new Date(data.savedAt).toLocaleDateString()}</small>}
    </div>}
    {error&&<div role="alert"><p>{error}</p>{needsReload&&<p>The save could not be confirmed. Reload the saved review before making another move.</p>}<button disabled={busy} onClick={load}>Reload saved review</button></div>}
    {!data&&busy&&<p role="status">Loading saved replay…</p>}
    {data&&<>
      {focusedPractice&&<div className="workflow-actions"><button className="secondary" disabled={blocked} onClick={()=>act('practice_exit',{},false,onOpenFullGame)}>Open full game</button><button className="secondary" disabled={blocked} onClick={()=>act('practice_exit',{},false,onEndRound)}>End round</button></div>}
      {data.updatesAvailable&&data.analysisSummary&&<div className="game-replay-update" role="status"><strong>New review feedback is available</strong><p>Load the latest analysis; previous feedback and attempts are kept.</p><button disabled={blocked||practiceActive} onClick={()=>act('latest',{ply:data.analysisSummary?.firstReviewPly??data.currentPly,preferEngine:true},true)}>Review new analysis</button></div>}
      {data.updatesAvailable&&!data.analysisSummary&&<div className="game-replay-update"><p>Your analysis or repertoire has changed. This replay keeps the feedback you saved.</p>
        <button className="secondary" disabled={blocked} onClick={()=>{if(window.confirm("Save a fresh review using the current analysis and repertoire? Replay restarts; the previous saved feedback and local attempts are retained."))act("refresh");}}>Refresh saved feedback</button></div>}
      {!focusedPractice&&!practiceActive&&<nav className="review-jumps" aria-label="Game sections">
        <button className="secondary" onClick={()=>navigateSection('.game-quality-report')}>{quality.report===null?'Analysis':'Report'}</button>
        <button disabled={blocked} onClick={()=>keyPly?act('latest',{ply:keyPly-1,preferEngine:true},true):focusBoard()}>{keyPly?'Review key decision':'Review board'}</button>
        <button className="secondary" onClick={()=>navigateSection('.game-practice-controls')}>Practice</button>
      </nav>}
      {practiceActive&&practiceControls}
      <div className="game-replay-layout">
        <div ref={board} role="region" aria-label="Game replay board and controls" tabIndex={-1}>
          {point&&data.phase==='question'&&<div className="review-prompt">
            <span className="eyebrow">{point.label}</span>
            <h4>{practiceActive&&point.preventMateIn&&data.practice?.filters.includes('prevent_mate')?'Which move avoids allowing checkmate?':point.question}</h4>
          </div>}
          <ChessBoard fen={frame?.fen??data.displayFen} orientation={data.playerColor} lastMove={frame?.uci??data.displayMove} ariaLabel="Game replay board"
            interactive={data.phase==="question"&&!blocked&&!walkthrough} onMove={uci=>act("answer",{moveUci:uci})}/>
          <p className="board-position" role="status">{frame&&walkthrough&&activeLine?
            <>{lineName(activeLine.label)} · <strong>{frameMove}{frame.fen.split(' ')[1]==='b'?'.':'…'}{frame.san}</strong> · {walkthrough.step+1} of {activeLine.steps.length}</>:
            <>{data.phase==="feedback"?"Showing the recalled or revealed response":"Game as played"} · Position {data.currentPly} of {data.moves.length}</>}</p>
          {data.importedEvaluation&&!focusedPractice&&!walkthrough&&<small>Imported evaluation · {data.importedEvaluation} for White · unverified</small>}
          {walkthrough&&frame&&activeLine&&<div className="decision-comparison">
            <label><span className="sr-only">Compare lines</span><select aria-label="Compare lines" value={walkthrough.line}
              onChange={event=>showWalkthrough({line:Number(event.target.value),step:0})}>
              {teaching.map((line,i)=>line.steps.length>0&&<option key={i} value={i}>{lineName(line.label)} · {line.steps[0]!.san}</option>)}
            </select></label>
            <div className="answer-actions" role="group" aria-label="Engine example controls">
            <button className="secondary" disabled={walkthrough.step===0} onClick={()=>showWalkthrough({...walkthrough,step:walkthrough.step-1})} aria-label="Previous example move">Previous</button>
            <button disabled={walkthrough.step+1>=teaching[walkthrough.line]!.steps.length} onClick={()=>showWalkthrough({...walkthrough,step:walkthrough.step+1})} aria-label="Next example move">Next</button>
            <button className="secondary" onClick={()=>showWalkthrough(null)} aria-label="Back to decision">Back</button>
            </div>
            {activeLine.steps.length>4&&<input type="range" aria-label="Move in comparison" min={0} max={activeLine.steps.length-1}
              value={walkthrough.step} onChange={event=>setWalkthrough({...walkthrough,step:Number(event.target.value)})}/>}
            <div aria-live="polite">
              {activeLine.difference&&(walkthrough.step===activeLine.difference.step?<p>{activeLine.difference.text}</p>:
                <button className="text-button" onClick={()=>showWalkthrough({...walkthrough,step:activeLine.difference!.step})}>Where the game differed</button>)}
              {activeLine.outcome&&(walkthrough.step>=activeLine.outcome.step?<p>{activeLine.outcome.text}</p>:
                <button className="text-button" onClick={()=>showWalkthrough({...walkthrough,step:activeLine.outcome!.step})}>Show consequence</button>)}
            </div>
          </div>}
          {!focusedPractice&&!walkthrough&&!practiceActive&&<><div className="answer-actions" role="group" aria-label="Game replay controls">
            <button className="secondary" disabled={blocked||Boolean(walkthrough)||data.currentPly===0} onClick={()=>act("previous")}>Previous move</button>
            <button disabled={blocked||Boolean(walkthrough)||data.currentPly===data.moves.length||data.phase==="question"} onClick={()=>act("next")}>{data.phase==="feedback"?"Continue game as played":"Next move"}</button>
            <button className="secondary" disabled={blocked||Boolean(walkthrough)||!nextPoint} onClick={()=>nextPoint&&act("jump",{ply:nextPoint.ply,checkpointId:nextPoint.id},true)}>Next decision</button>
          </div>
          <label className="game-replay-position">Game position<select disabled={blocked} value={data.currentPly} onChange={event=>act("jump",{ply:Number(event.target.value)})}>
            <option value={0}>Starting position</option>{data.moves.map(move=><option key={move.ply} value={move.ply}>{move.moveNumber}{move.moverColor==="white"?".":"..."}{move.san}</option>)}
          </select></label></>}
          {data.currentPly===data.moves.length&&<p role="status">End of game. Revisit any marked decision to try it again.</p>}
        </div>
        <div className="game-replay-decision" aria-live="polite">
          <div className="decision-answer">
          {point?<>
            {data.phase!=='question'&&<span className="eyebrow">{point.label}</span>}
            {defenceId&&<button className="secondary" disabled={blocked} onClick={()=>setSparring(defenceId)}>Play on against Stockfish · defend</button>}
            {point.reviewedInTraining&&<p>Reviewed in practice. This does not count as unaided recall.</p>}
            {point.kind==="opening"&&<p className="review-neutral">A different repertoire move is not automatically a chess mistake.</p>}
            {data.phase==="question"&&<>
              <div className="answer-actions"><button disabled={blocked} onClick={()=>act("reveal")}>Show answer</button>
                <button className="secondary" disabled={blocked} onClick={()=>act(practiceActive?"practice_skip":"skip")}>{focusedPractice||practiceActive?"Skip this position":"Continue without trying"}</button></div></>}
            {!focusedPractice&&<button className="secondary" disabled={blocked||practiceActive} onClick={()=>act('review_point',{checkpointId:point.id,reviewed:!point.reviewed})}>
              {point.reviewed?'Reopen this decision':'Mark this decision reviewed'}
            </button>}
            {data.feedback&&<div className="game-replay-feedback"><strong>{data.feedback.message}</strong>
              {data.phase==="feedback"&&<>{lesson&&<section className="game-decision-lesson" aria-label="Lesson from this decision">
                  <h4>What to look for next time</h4>
                  <p><strong>{example?'In this position:':'Warning sign:'}</strong> {example??lesson.warning}</p>
                  <p><strong>Checking habit:</strong> {lesson.habit}</p>
                </section>}<p>Accepted in this saved review: {data.feedback.answers.map(answer=>answer.san).join(", ")}</p><p>{conciseExplanation(data.feedback.explanation)}</p>
                {point&&data.moves[point.ply]&&data.feedback.answers[0]&&<MoveCoach key={point.id+data.feedback.answers[0].uci} fen={data.moves[point.ply]!.fenBefore}
                  played={data.moves[point.ply]!.uci} previous={preceding?{fen:preceding.fenBefore,uci:preceding.uci}:undefined} uci={data.feedback.answers[0].uci} san={data.feedback.answers[0].san}/>}
                {teaching.some(line=>line.steps.length>0)&&<details className="game-teaching-lines"><summary>Understand this decision on the board</summary>
                  <p>Compare the game with possible Stockfish lines. Later decisions can change the outcome.</p>
                  <div className="answer-actions">{teaching.map((line,index)=>line.steps.length>0&&<button className="secondary" key={index} disabled={blocked} onClick={()=>showWalkthrough({line:index,step:0})}>{lineName(line.label)}</button>)}</div>
                </details>}
                <p>{focusedPractice?'Saved to the source game.':practiceActive?"Continue moves to the next selected practice position. Answers and retries stay with this game.":"Continue replays the game move."}</p>
                <div className="answer-actions"><button className="secondary" disabled={blocked} onClick={()=>act("retry",{},true)}>Try again in this game</button>
                  {point.canSchedule&&<button className="secondary" disabled={blocked} onClick={()=>act("schedule")}>{point.kind==='engine'?'Practise tomorrow':'Practise later'}</button>}</div>
                {practiceActive&&<button disabled={blocked} onClick={()=>act("practice_next",{},!focusedPractice)}>{focusedPractice?(lastPosition?'Finish round':'Next position'):data.practice!.reviewedIds.length+data.practice!.skippedIds.length+1>=data.practice!.checkpointIds.length?"Finish practice":"Next practice position"}</button>}
                {point.kind==="engine"&&!point.canSchedule&&<p className="opening-coverage-note">No separate candidate exercise is available for this position. You can retry it here.</p>}
              </>}
            </div>}
          </>:<><h4>Follow the game</h4><p>Next move pauses at marked decisions.</p></>}
          </div>
          {!focusedPractice&&!practiceActive&&<GameMoveReport gameId={gameId} quality={quality} analysisSummary={data.analysisSummary}
        blocked={blocked} onInspect={(ply,preferEngine=true)=>act('latest',{ply,preferEngine},true)} {...(onTrain?{onTrain}:{})}/>}
          {!practiceActive&&practiceControls}
      {!focusedPractice&&data.reviewProgress&&<section className="game-review-progress" aria-label="Game review progress">
        <div><strong>{data.reviewProgress.status==='complete'?'Review complete':data.reviewProgress.status==='in_progress'?'Partially reviewed':'Not reviewed yet'}</strong>
          <p>{data.reviewProgress.reviewedCount} of {data.reviewProgress.totalCount} marked decisions reviewed</p></div>
        <label>Game review status<select aria-label="Game review status" disabled={blocked||practiceActive} value={data.reviewProgress.status} onChange={event=>act('review_status',{reviewStatus:event.target.value as 'not_started'|'in_progress'|'complete'})}>
          <option value="not_started">Not started</option><option value="in_progress">Partially reviewed</option><option value="complete">Complete</option>
        </select></label>
        <small>Review and recall are tracked separately. Refreshing feedback starts a new checklist.</small>
      </section>}
          {!focusedPractice&&<details className="game-replay-markers"  open={!practiceActive}><summary>Marked decisions · {markedPoints.length}</summary>
            {!data.checkpoints.length&&<p>No decisions are marked in this saved review. Check the latest analysis summary above; older saved feedback may need updating. You can still replay every move.</p>}
            {markedPoints.map(point=>{
              const move=data.moves[point.ply];
              return <button key={point.id} aria-current={point.id===data.activeCheckpointId?"step":undefined} className={`secondary${point.reviewed?" reviewed":""}${point.id===data.activeCheckpointId?" active":""}`} disabled={blocked||practiceActive}
                aria-pressed={point.id===data.activeCheckpointId} onClick={()=>act("jump",{ply:point.ply,checkpointId:point.id},true)}>
                {move?`${move.moveNumber}${move.moverColor==="white"?".":"..."}${move.san}`:"Position"} · {point.label}
                {point.reviewed?" · Reviewed":" · To review"}
                {point.recalled?" · recalled here":point.attempts?` · ${point.attempts} local tries`:""}
              </button>;
            })}
          </details>}
          {!focusedPractice&&<small className="review-date">Feedback saved {new Date(data.savedAt).toLocaleDateString()}</small>}
        </div>
      </div>
    </>}
  </section>;
}
