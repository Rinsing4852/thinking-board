import {useEffect,useRef,useState} from 'react';
import {post} from '../api';
import type {Advice} from '../../../../packages/contracts/src/coach';

function Comparison({advice}:{advice:Advice}){
  const [status,setStatus]=useState('');
  const same=advice.baseline===advice.facts[0];
  return <details><summary>Compare with standard advice</summary>
    <p>{same?'Both chose the same first clue.':'Standard · '+advice.baseline}</p>
    {!same&&<p>{advice.model} · {advice.facts[0]}</p>}
    <form className="coach-rating" onSubmit={async e=>{
      e.preventDefault();
      const fields=new FormData(e.currentTarget);
      const baseline=Number(fields.get('baseline'));
      setStatus('Saving…');
      try{
        await post('/api/v1/coach/rate',{ticket:advice.ticket,baseline,score:same?baseline:Number(fields.get('score')),critical:fields.has('critical')});
        setStatus('Comparison saved.');
      }catch{setStatus('Could not save. Check the active player.');}
    }}>
      <label>{same?'Both':'Standard'} usefulness / 10<input type="number" name="baseline" min="0" max="10" required/></label>
      {!same&&<label>AI usefulness / 10<input type="number" name="score" min="0" max="10" required/></label>}
      <label><input type="checkbox" name="critical"/> Critical chess error in AI choice</label>
      <button className="secondary" type="submit" disabled={status==='Saving…'}>Save comparison</button>
      <small role="status">{status}</small>
    </form>
  </details>;
}

export function MoveCoach({fen,uci,san,opening=false,played,previous}:{fen:string;uci:string;san:string;opening?:boolean;played?:string;previous?:{fen:string;uci:string}|undefined}){
  return <CoachChoices title={`What changes after ${san}?`} endpoint="move" input={{fen,uci,played,previous,area:opening?'opening':'review'}}/>;
}
export function CoachChoices({title,endpoint,input}:{title:string;endpoint:'move'|'lesson';input:object}){
  const [advice,setAdvice]=useState<Advice>();
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  async function explain(ask=false){
    if(request.current)return;
    const controller=new AbortController();
    request.current=controller;
    setBusy(true);setNotice('');
    try{
      const result=await post<Advice>('/api/v1/coach/'+endpoint,{...input,ask},controller.signal);
      if(controller.signal.aborted)return;
      setAdvice(result);
      if(ask&&!result.selected)setNotice('AI unavailable. Showing standard advice.');
    }catch{if(!controller.signal.aborted)setNotice('Could not load advice. Refresh and try again.');}
    finally{request.current=null;setBusy(false);}
  }
  return <details onToggle={e=>{if(e.currentTarget.open&&!advice)void explain();}}>
    <summary>{title}</summary>
    {advice&&<>
      {advice.selected&&<small>{advice.model} picked the first suggestion</small>}
      <ul>{advice.facts.map((fact,i)=><li key={i}>{fact}</li>)}</ul>
      {advice.enabled&&!advice.selected&&<button type="button" className="secondary" disabled={busy} onClick={()=>void explain(true)}>Ask local AI to prioritise</button>}
      {advice.ticket&&<Comparison advice={advice}/>}
    </>}
    <small role="status">{busy?'Checking…':notice}</small>
  </details>;
}
