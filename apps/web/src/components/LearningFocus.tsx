import {CoachChoices} from './MoveCoach';
import {RecognitionCheck} from './RecognitionCheck';
import {PersonalPlanDetails} from './PersonalPlanDetails';
import {FocusTransfer} from './FocusTransfer';
import {useEffect,useRef,useState} from 'react';
import type {LearningFocusPlan,TrainingSessionResponse} from '../../../../packages/contracts/src/api';
import {get,post} from '../api';

function sourceLink(source:NonNullable<LearningFocusPlan['focus']>['sources'][number]):string {
 const params=new URLSearchParams({game:source.gameId,ply:String(source.ply)});
 if(source.checkpointId)params.set('checkpoint',source.checkpointId);
 return `#games?${params}`;
}

export function LearningFocus({completed,initialPlan,refreshToken,gameDays,onStart,recognitionAvailable}:{completed:boolean;initialPlan:LearningFocusPlan|undefined;refreshToken:number;gameDays:number|null;recognitionAvailable:boolean;onStart:(session:TrainingSessionResponse)=>void}){
 const generation=useRef(0),pending=useRef<AbortController|null>(null);
 const [plan,setPlan]=useState<LearningFocusPlan|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0),[control,setControl]=useState('');
 useEffect(()=>{const abort=new AbortController();pending.current=abort;generation.current++;setPlan(null);setError('');setBusy(false);
  if(initialPlan&&!control&&!retry){
   setPlan(initialPlan);
   return()=>{abort.abort();generation.current++;};
  }
  const url=`/api/v1/practice/focus?${new URLSearchParams({...gameDays?{gameDays:String(gameDays)}:{},...control?{timeControl:control}:{}})}`;
  void get<LearningFocusPlan>(url,abort.signal).then(data=>{if(!abort.signal.aborted)setPlan(data);}).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
  return()=>{abort.abort();generation.current++;};
 },[initialPlan,refreshToken,gameDays,control,retry]);
 const savePlan=(action:'choose'|'keep',suggested=false)=>{
  if(!plan?.focus)return;const request=generation.current;setBusy(true);setError('');
  const choice=suggested||action==='keep'?plan.suggestion:null;
  void post<LearningFocusPlan>('/api/v1/practice/focus/plan',{action,profileId:plan.profileId,planId:plan.personalPlan?.id??null,
   focusId:choice?.id??plan.focus.id,gameDays:choice?choice.gameDays:plan.gameDays,timeControl:choice?choice.timeControl:plan.timeControl,
   ...(plan.personalPlan?.evidenceStatus==='superseded'&&!suggested?{}:{cohort:choice?.cohort??plan.cohort})},pending.current?.signal)
   .then(result=>{if(request===generation.current){setPlan(result);window.dispatchEvent(new Event('learning-plan-changed'));}}).catch(e=>{if(request===generation.current)setError(e.message);})
   .finally(()=>{if(request===generation.current)setBusy(false);});
 };
 return <section className="learning-focus" aria-label="Learning focus from your games"><h2>{completed?'Next focus from your games':'What to practise in your games'}</h2>
 {error&&<p role="alert">{error} <button onClick={()=>{setControl('');setRetry(value=>value+1);}}>Retry learning focus</button></p>}
 {!plan&&!error&&<p role="status">Checking recurring patterns…</p>}
 {plan&&<>{plan.focus?<>{plan.personalPlan&&<p>Saved focus · {new Date(plan.personalPlan.chosenAt).toLocaleDateString()}</p>}<h3>{plan.focus.title}{plan.focus.provisional?' · provisional':''}</h3><p>{plan.focus.reason}</p>
 {!plan.personalPlan&&<button className="secondary" disabled={busy} onClick={()=>savePlan('choose')}>Save this focus</button>}
 {plan.personalPlan?.evidenceStatus==='superseded'&&<p role="status">Evidence changed after analysis. <button disabled={busy} onClick={()=>savePlan('choose')}>Refresh plan evidence</button></p>}
 {plan.suggestion&&(plan.suggestion.kept?<details><summary>Other recommended focus</summary><p>{plan.suggestion.title} · {plan.suggestion.timeControl}</p><button disabled={busy} onClick={()=>savePlan('choose',true)}>Change focus</button></details>:<p>Suggested next focus: {plan.suggestion.title} · {plan.suggestion.timeControl}. <button disabled={busy} onClick={()=>savePlan('keep')}>Keep this focus</button> <button disabled={busy} onClick={()=>savePlan('choose',true)}>Change focus</button></p>)}
 {plan.focus.lesson&&<p className="focus-checking-habit"><strong>Habit to practise:</strong> {plan.focus.lesson.habit}</p>}
 {plan.focus.lesson&&<p><strong>What to look for:</strong> {plan.focus.lesson.warning}</p>}
 <div className="workflow-actions">
 {plan.focus.sources[0]&&<a href={sourceLink(plan.focus.sources[0])}>Study an example</a>}
  {recognitionAvailable&&!!plan.focus.dueCount&&<details className="focus-only">
    <summary>{completed?'Optional extra practice':'Practise only this focus'}</summary>
    <p>{completed?'Your daily plan stays complete.':'This counts towards your daily game practice.'}</p>
    <button className="secondary" disabled={busy||!plan.focus.dueCount} onClick={()=>{const request=generation.current;setBusy(true);void post<TrainingSessionResponse>('/api/v1/practice/focus/start',{profileId:plan.profileId,focusId:plan.focus!.id,gameDays:plan.gameDays,...plan.timeControl?{timeControl:plan.timeControl}:{}},pending.current?.signal).then(result=>{if(request===generation.current)onStart(result);}).catch(e=>{if(request===generation.current)setError(e.message);}).finally(()=>{if(request===generation.current)setBusy(false);});}}>{busy?'Starting…':'Practise this focus'}</button></details>}
 </div>
 {!plan.focus.dueCount&&plan.focus.nextDueAt&&<p>Next review: {new Date(plan.focus.nextDueAt).toLocaleString()}.</p>}
 {recognitionAvailable&&plan.personalPlan?.evidenceStatus==='current'&&<RecognitionCheck key={plan.personalPlan.id} planId={plan.personalPlan.id}
   onRecorded={recognition=>setPlan(current=>current?.personalPlan?.id===plan.personalPlan?.id&&current?.personalPlan?{...current,personalPlan:{...current.personalPlan,recognition}}:current)}/>}
 {plan.personalPlan?<PersonalPlanDetails plan={plan.personalPlan} transfer={plan.focus.transfer}/>
  :<FocusTransfer data={plan.focus.transfer}/>}
 <details><summary>Supporting games and evidence</summary>
<p>{plan.message}</p><p>The daily plan uses this focus when positions are due. Saved sessions keep their original selection.</p><p>{plan.gameDays===null?'All dates':`Last ${plan.gameDays} days`} · {plan.timeControl} · {plan.eligibleGames} comparable games. Different engine settings and time controls stay separate; platform ratings are not compared.</p>
 <label>Focus time control<select value={control||plan.timeControl||''} onChange={e=>setControl(e.target.value)}>{plan.timeControls.map(value=><option key={value}>{value}</option>)}</select></label>
 {plan.personalPlan?.evidenceStatus!=='superseded'&&<CoachChoices title="Which checking habit should I practise?" endpoint="lesson"
   key={JSON.stringify([plan.focus.id,plan.focus.itemIds,plan.gameDays,plan.timeControl])}
   input={{area:'plan',topic:plan.focus.id,days:plan.gameDays??undefined,control:plan.timeControl??undefined}}/>}
 <ul>{plan.focus.sources.map(source=><li key={source.gameId}><a href={sourceLink(source)}>{source.white} – {source.black}</a> · {new Date(source.playedAt).toLocaleDateString()}</li>)}</ul>


 <p>Check later games for recurrence; practice success alone does not show improvement.</p></details></>:<p>{plan.message}</p>}</>}
 </section>;
}
