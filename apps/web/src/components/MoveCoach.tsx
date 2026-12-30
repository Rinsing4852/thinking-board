import {useEffect,useRef,useState} from 'react';
import {post} from '../api';

type Advice={facts:string[];san:string;enabled:boolean;selected:boolean};
export function MoveCoach({fen,uci,san}:{fen:string;uci:string;san:string}){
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
      const result=await post<Advice>('/api/v1/coach/move',{fen,uci,ask},controller.signal);
      if(controller.signal.aborted)return;
      setAdvice(result);
      if(ask&&!result.selected)setNotice('AI unavailable. Showing the board clues.');
    }catch{if(!controller.signal.aborted)setNotice('Could not load this move. Try again.');}
    finally{request.current=null;setBusy(false);}
  }
  return <details onToggle={e=>{if(e.currentTarget.open&&!advice)void explain();}}>
    <summary>What changes after {san}?</summary>
    {advice&&<>
      {advice.selected&&<small>Local AI picked the first clue</small>}
      <ul>{advice.facts.map((fact,i)=><li key={i}>{fact}</li>)}</ul>
      {advice.enabled&&!advice.selected&&<button type="button" className="secondary" disabled={busy} onClick={()=>void explain(true)}>Ask local AI to prioritise these clues</button>}
    </>}
    <small role="status">{busy?'Checking…':notice}</small>
  </details>;
}
