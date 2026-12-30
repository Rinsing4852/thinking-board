import {TodaySummary} from './TodaySummary';
import {LearningFocus} from './LearningFocus';
import { useEffect, useRef, useState } from "react";
import type { DailyPracticePlan as Plan, TrainingSessionResponse } from "../../../../packages/contracts/src/api";
import {get,post} from "../api";

export function DailyPracticePlan({session,refreshToken,gameDays,onOpening,onThinking,onGames,onImport,onProfile,onStateChange,recognitionAvailable}:{
  session:TrainingSessionResponse|null;refreshToken:number;gameDays:number|null;recognitionAvailable:boolean;onOpening:()=>void;onThinking:(session:TrainingSessionResponse)=>void;
  onGames:()=>void;onImport:()=>void;onProfile:()=>void;onStateChange:(active:boolean)=>void;
}){
  const [plan,setPlan]=useState<Plan|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const request=useRef<AbortController|null>(null),version=useRef(0);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController(),generation=++version.current;request.current=controller;
    setPlan(null);setError('');setBusy(false);
    const load=()=>void get<Plan>(`/api/v1/practice/daily${gameDays===null?'':`?gameDays=${gameDays}`}`,controller.signal)
      .then(result=>{if(generation===version.current&&!controller.signal.aborted){setPlan(result);onStateChange(result.status==='active');}})
      .catch(problem=>{if(!controller.signal.aborted)setError(problem.message);});
    load();window.addEventListener('training-completed',load);window.addEventListener('learning-plan-changed',load);
    return()=>{controller.abort();version.current++;window.removeEventListener('training-completed',load);window.removeEventListener('learning-plan-changed',load);};
  },[refreshToken,gameDays,retry]);
  const changeDuration=async(minutes:number)=>{
    if(!plan||busy)return;
    const generation=version.current;
    setBusy(true);setError('');
    try{
      const result=await post<Plan>('/api/v1/practice/daily/duration',{profileId:plan.profileId,minutes,gameDays:plan.gameDays},request.current?.signal);
      if(generation===version.current)setPlan(result);
    }catch(problem){if(generation===version.current)setError(problem instanceof Error?problem.message:'Could not update duration');}
    finally{if(generation===version.current)setBusy(false);}
  };
  const start=async()=>{
    if(!plan||busy)return;
    if(plan.status==='empty'){if(plan.next==='games')onGames();else onImport();return;}
    const generation=version.current;setBusy(true);setError('');
    try{
      const result=await post<Plan>('/api/v1/practice/daily/start',{profileId:plan.profileId,gameDays:plan.gameDays},request.current?.signal);
      if(generation!==version.current)return;
      setPlan(result);onStateChange(result.status==='active');
      if(result.next==='opening')onOpening();
      else if(result.next==='thinking'&&result.thinkingSession)onThinking(result.thinkingSession);
    }catch(problem){if(generation===version.current)setError(problem instanceof Error?problem.message:'Could not start your plan');}
    finally{if(generation===version.current)setBusy(false);}
  };
  const extra=plan?.status==='completed'&&session?.status==='active';
  const firstGame=plan?.status==='empty'&&plan.next==='build';
  return <section aria-label="Your daily practice plan" className="daily-layout">
    <div className="daily-overview">
    <h1>Your daily practice</h1>
    {!plan&&!error&&<p role="status">Loading practice…</p>}
    {plan&&<>
      {!firstGame&&plan.today&&<TodaySummary counts={plan.today}/>}
      {plan.status==='ready'&&!plan.fixedSession&&<label>Time available
        <select value={plan.minutes??0} disabled={busy} onChange={event=>void changeDuration(Number(event.target.value))}>
          <option value={0}>Short plan · up to 10 decisions + 5 openings</option>
          {[15,30,45,60].map(n=><option key={n} value={n}>{n} minutes</option>)}
        </select>
      </label>}
      {!!plan.estimatedMinutes&&<small>About {plan.estimatedMinutes} min of due practice · no timer</small>}
      {plan.status==='active'&&!!plan.minutes&&<small>{plan.minutes} min plan · resume at your pace</small>}
      <p>{firstGame?'Bring in a game from Chess.com, Lichess or a PGN. You decide which games to analyse.':plan.status==='completed'?'Your short plan is complete. Anything else today is optional.':plan.message}</p>
      {(plan.openingCount>0||plan.thinkingCount>0)&&<ol className="daily-practice-steps">
        {(plan.minutes?['games','opening']:['opening','games']).map(part=>part==='games'
          ?plan.thinkingCount>0&&<li key={part}>Game decisions · {plan.status==="ready"&&!plan.fixedSession?"up to ":""}{plan.thinkingSession?.remainingCount??plan.thinkingCount} {(plan.thinkingSession?.remainingCount??plan.thinkingCount)===1?'exercise':'exercises'}{plan.thinkingDone?' · finished':plan.thinkingSession?' remaining':''}</li>
          :plan.openingCount>0&&<li key={part}>{plan.openingKind==='lesson'?'Guided opening lesson':'Opening recall'} · {plan.openingCount} {plan.openingCount===1?'position':'positions'}{plan.openingDone?' · finished':''}</li>)}
      </ol>}
      {plan.status!=='completed'&&<button disabled={busy} onClick={()=>void start()}>{busy?'Starting…':plan.status==='ready'?'Start daily practice':plan.status==='empty'?plan.next==='games'?'Review a game':'Add your first game':plan.next==='opening'?'Resume opening practice':'Continue game practice'}</button>}
      {extra&&<button onClick={()=>onThinking(session)}>Resume extra practice · {session.remainingCount} remaining</button>}
      {plan.gameDays!==null&&plan.thinkingCount>0&&<small>Games played in the last {plan.gameDays} days.</small>}
      <div className="workflow-actions">
        {firstGame?<button className="secondary" onClick={onProfile}>Set up player accounts</button>
          :plan.next!=='games'&&<button className="secondary" onClick={onGames}>Review a game</button>}
        <button className="secondary" onClick={onOpening}>Practise openings</button>
      </div>
      {!firstGame&&<a className="mate-practice-link" href="#games?practice=mates">Practise checkmate · attack or defence</a>}
    </>}
    {error&&<p role="alert">{error} <button className="secondary" onClick={()=>setRetry(value=>value+1)}>Retry plan</button></p>}
    </div>
    {plan&&!firstGame&&<LearningFocus completed={plan.status==='completed'} initialPlan={plan.learningFocus} refreshToken={refreshToken} gameDays={plan.gameDays} onStart={round=>{
      onThinking(round);
      setRetry(value=>value+1);
    }} recognitionAvailable={recognitionAvailable}/>}
  </section>;
}
