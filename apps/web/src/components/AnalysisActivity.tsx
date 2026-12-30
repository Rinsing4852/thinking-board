import {useEffect,useState} from 'react';
import type {JobResponse} from '../../../../packages/contracts/src/api';
import {get} from '../api';

export function duration(ms:number){
  const seconds=Math.floor(ms/1000);
  if(seconds<60)return seconds+'s';
  const minutes=Math.floor(seconds/60);
  return minutes>=60?Math.floor(minutes/60)+'h '+minutes%60+'m':minutes+'m '+seconds%60+'s';
}

export function SearchDetails({job}:{job:JobResponse}){
  const t=job.timing;
  if(!t||job.status!=='running')return null;
  return <>
    <span>{t.elapsedMs!==null&&duration(t.elapsedMs)+' elapsed · '}{t.active.length}/{t.workers} workers active
      {t.averageMs!==null&&' · '+duration(t.averageMs)+' per game'}
      {t.remainingMs!==null&&' · about '+duration(t.remainingMs)+' left'}</span>
    {t.active.map((search,i)=><span key={search.gameId}>
      {t.active.length>1?'Game '+(i+1)+' · ':''}
      {search.stage==='positions'?'Evaluating positions':'Checking moves'} · {search.done}/{search.total}
    </span>)}
  </>;
}

export function LatestAnalysis({job}:{job:JobResponse}){
  const key='thinking-board-dismissed-analysis';
  const [hidden,setHidden]=useState(()=>{try{return localStorage.getItem(key);}catch{return null;}});
  const timing=job.timing;
  const revision=job.id+'/'+timing?.finishedAt;
  if(hidden===revision||!timing)return null;
  const stopped=(job.result as {stopped?:boolean}|null)?.stopped;
  return <div className="analysis-receipt">
    <span><strong>{stopped?'Stopped':'Last analysis'}</strong> · {job.progressTotal===1&&job.progressCurrent===1?'1 game':job.progressCurrent+'/'+job.progressTotal+' games'}
      {timing.elapsedMs!==null&&' · '+duration(timing.elapsedMs)}
      {job.progressCurrent>1&&timing.averageMs!==null&&' · '+duration(timing.averageMs)+' per game'}
      {timing.finishedAt&&' · '+new Date(timing.finishedAt).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'})}</span>
    <button className="text-button" onClick={()=>{setHidden(revision);try{localStorage.setItem(key,revision);}catch{ /* Session only. */ }}}>Dismiss</button>
  </div>;
}

// Keep navigation lightweight. The games page owns the detailed status and controls.
export function BackgroundAnalysis(){
  const [job,setJob]=useState<JobResponse|null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:number;
    async function poll(){
      let delay=15000;
      try{
        const next=await get<JobResponse|null>('/api/v1/jobs/active',controller.signal);
        if(next?.status==='running'||next?.status==='queued'){setJob(next);delay=3000;}
        else setJob(null);
      }catch{ /* Retry without interrupting practice. */ }
      if(!controller.signal.aborted)timer=window.setTimeout(poll,delay);
    }
    void poll();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[]);
  if(!job)return null;
  return <a className="analysis-link" href="#games">Analysis {job.status} · {job.progressCurrent}/{job.progressTotal} games
    {job.timing?.elapsedMs!=null&&' · '+duration(job.timing.elapsedMs)} · View</a>;
}
