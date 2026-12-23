import {useEffect,useState} from 'react';
import type {LearningFocusPlan} from '../../../../packages/contracts/src/api';
import {get} from '../api';
import {PersonalPlanDetails} from './PersonalPlanDetails';

export function FocusProgress({refreshToken}:{refreshToken:number}) {
  const [plan,setPlan]=useState<LearningFocusPlan|null>(null);
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setFailed(false);
    setPlan(null);
    void get<LearningFocusPlan>('/api/v1/practice/focus',controller.signal)
      .then(result=>{if(!controller.signal.aborted)setPlan(result);})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[refreshToken,retry]);
  if(failed)return <p role="alert">Could not load your saved focus. <button className="secondary" onClick={()=>setRetry(n=>n+1)}>Retry focus</button></p>;
  if(!plan?.personalPlan||!plan.focus)return null;
  const transfer=plan.personalPlan.evidenceStatus==='current'?plan.focus.transfer:null;
  return <section className="panel focus-progress" aria-label="Saved focus in later games">
    <span className="eyebrow">Saved focus · {plan.timeControl}</span>
    <h2>{plan.focus.title}</h2>
    {transfer?<p>{transfer.source==='chesscom'?'Chess.com':transfer.source==='lichess'?'Lichess':'PGN'} · {transfer.playerColor}.
      {' '}Flagged in {transfer.before.flaggedGames} of {transfer.before.games} games before study.
      {' '}{transfer.after.games?`Flagged in ${transfer.after.flaggedGames} of ${transfer.after.games} later games.`:'No comparable later games yet.'}
      {Math.min(transfer.before.games,transfer.after.games)<10&&' Too early to judge a trend.'}</p>
     :<p>{plan.personalPlan.evidenceStatus==='superseded'?'Refresh the evidence in Today after reanalysis.':'Study this focus in Today and analyse later games to check for repeats.'}</p>}
    <PersonalPlanDetails plan={plan.personalPlan} transfer={transfer}/>
  </section>;
}
