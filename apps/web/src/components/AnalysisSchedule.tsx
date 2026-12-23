import {useEffect,useState} from 'react';
import {get,post} from '../api';

type Status={
  profileId:string;available:boolean;
  schedule:null|{time:string;zone:string;checkedAt?:string;queued?:number};
  job:null|{id:string;status:string;done:number;total:number};
};
const url='/api/v1/analysis-schedule';
export function AnalysisSettings({profileId}:{profileId:string}){
  const [saved,setSaved]=useState<Status|null>(null);
  const [time,setTime]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const zone=saved?.schedule?.zone??Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(()=>{
    const controller=new AbortController();
    void get<Status|null>(url,controller.signal).then(result=>{
      if(result?.profileId!==profileId)throw new Error('Player changed. Reload Profile.');
      setSaved(result);setTime(result.schedule?.time??'');
    }).catch(e=>{if(!controller.signal.aborted)setMessage(e.message);});
    return ()=>controller.abort();
  },[profileId]);
  async function save(value:string|null){
    setBusy(true);setMessage('');
    try{
      const data=await post<Status>(url,{profileId,time:value,zone});
      setSaved(data);setTime(data.schedule?.time??'');
      setMessage(value?'Daily analysis saved.':'Schedule off. Existing jobs can finish.');
    }catch(error){setMessage(error instanceof Error?error.message:'Could not save schedule.');}
    finally{setBusy(false);}
  }
  return <section className="panel mate-default">
    <h2>Daily game analysis</h2>
    <p>Analyse imported games without a report and update Progress. The server must be running.</p>
    {saved&&<>
      <strong>{!saved.available?'Analysis worker disabled':saved.schedule?'Daily at '+saved.schedule.time+' · '+zone:'Off'}</strong>
      <label>Analysis time ({zone})<input type="time" disabled={busy||!saved.available} value={time} onChange={e=>setTime(e.target.value)}/></label>
      <div className="workflow-actions">
        <button disabled={busy||!saved.available||!time||time===saved.schedule?.time} onClick={()=>void save(time)}>Save daily analysis</button>
        {saved.schedule&&<button className="secondary" disabled={busy} onClick={()=>void save(null)}>Turn off daily analysis</button>}
      </div>
    </>}
    {message&&<p role="status">{message}</p>}
  </section>;
}

export function AnalysisStatus({refresh}:{refresh:()=>void}){
  const [data,setData]=useState<Status|null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:number,previous:string|undefined;
    async function poll(){
      try{
        const result=await get<Status|null>(url,controller.signal);
        if(controller.signal.aborted)return;
        setData(result);
        const revision=JSON.stringify([result?.profileId,result?.job,result?.schedule?.checkedAt]);
        if(previous!==undefined&&revision!==previous)refresh();
        previous=revision;
      }catch{ /* Retry on the next check without hiding the saved reports. */ }
      if(!controller.signal.aborted)timer=window.setTimeout(poll,10000);
    }
    void poll();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[]);
  const schedule=data?.schedule,job=data?.job;
  const active=job&&(job.status==='queued'||job.status==='running');
  return <div>
    {active&&<p role="status">Analysis {job.status} · {job.done} of {job.total} games</p>}
    {job?.status==='failed'&&<p>Analysis failed. Check My games to retry.</p>}
    {schedule?.checkedAt&&<p>Last scheduled check {new Date(schedule.checkedAt).toLocaleString()} · {schedule.queued} queued</p>}
    <a href="#profile">{schedule?data?.available?'Daily analysis · '+schedule.time+' '+schedule.zone:'Daily analysis paused':'Schedule daily analysis'}</a>
  </div>;
}
