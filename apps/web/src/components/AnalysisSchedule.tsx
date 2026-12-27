import {useEffect,useState} from 'react';
import {get,post} from '../api';

type Status={
  profileId:string;available:boolean;
  schedule:null|{time:string;zone:string;checkedAt?:string;queued?:number;skipped?:number};
  nextDay:string|null;
  batch?:null|{status:string;done:number;total:number;stopped?:number};
  job:null|{id:string;status:string;done:number;total:number};
};
const url='/api/v1/analysis-schedule';
function ScheduleSummary({data}:{data:Status}){
  const {schedule,batch}=data;
  if(!schedule)return <strong>Off</strong>;
  return <>
    <strong>{data.available?'Next check · '+data.nextDay+' at '+schedule.time+' · '+schedule.zone:'Analysis worker disabled'}</strong>
    {schedule.checkedAt&&<p>Last scheduled check · {new Date(schedule.checkedAt).toLocaleString(undefined,{timeZone:schedule.zone})}
      {' · '}{schedule.queued} queued{schedule.skipped!=null&&` · ${schedule.skipped} already analysed or queued`}
      {batch&&` · ${batch.done}/${batch.total} finished · ${batch.stopped?'stopped':batch.status}`}</p>}
  </>;
}
export function AnalysisSettings({profileId,library}:{profileId:string;library:number}){
  const [enabled,setEnabled]=useState(false);
  const [saved,setSaved]=useState<Status|null>(null);
  const [time,setTime]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const zone=saved?.schedule?.zone??Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(()=>{
    const controller=new AbortController();
    void get<Status|null>(url,controller.signal).then(result=>{
      if(result?.profileId!==profileId)throw new Error('Player changed. Reload Profile.');
      setSaved(result);setEnabled(!!result.schedule);setTime(result.schedule?.time??'02:00');
    }).catch(e=>{if(!controller.signal.aborted)setMessage(e.message);});
    return ()=>controller.abort();
  },[profileId]);
  useEffect(()=>{
    if(!saved?.schedule||busy)return;
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{
      void get<Status|null>(url,controller.signal).then(result=>{
        if(!controller.signal.aborted&&result?.profileId===profileId)setSaved(result);
      }).catch(()=>{if(!controller.signal.aborted)setMessage('Reload Profile to check the latest run.');});
    },15000);
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[saved,busy,profileId]);
  async function save(value:string|null){
    setBusy(true);setMessage('');
    try{
      const data=await post<Status>(url,{profileId,time:value,zone});
      setSaved(data);setEnabled(!!data.schedule);setTime(data.schedule?.time??'02:00');
      setMessage(value?'Daily analysis saved.':'Schedule off. Existing jobs can finish.');
    }catch(error){setMessage(error instanceof Error?error.message:'Could not save schedule.');}
    finally{setBusy(false);}
  }
  return <section className="panel mate-default">
    <h2>Daily game analysis</h2>
    <p>Library {library} · Check all imported games without a report and update Progress. Keep the server running.</p>
    {saved&&<>
      <label className="schedule-switch"><input type="checkbox" role="switch" checked={enabled} disabled={busy||(!saved.available&&!saved.schedule)}
        onChange={event=>{setEnabled(event.target.checked);setMessage('');}}/> Enable daily analysis</label>
      {!saved.available&&!saved.schedule&&<p>Analysis worker disabled</p>}
      {enabled&&<label>Analysis time ({zone})<input type="time" required disabled={busy||!saved.available} value={time} onChange={e=>{setTime(e.target.value);setMessage('');}}/></label>}
      {enabled&&!time&&<p>Choose an hour and minute.</p>}
      {(enabled||saved.schedule)&&<button disabled={busy||(enabled&&(!saved.available||!time||time===saved.schedule?.time))}
        onClick={()=>void save(enabled?time:null)}>{busy?'Saving…':enabled?'Save daily analysis':'Turn off daily analysis'}</button>}
      <div aria-live="polite">{enabled!==!!saved.schedule||enabled&&time!==saved.schedule?.time?'Unsaved changes · ':''}
        {saved.schedule?<ScheduleSummary data={saved}/>:enabled?'Save to start daily checks.':'Off'}</div>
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
        const revision=JSON.stringify([result?.profileId,result?.job,result?.batch,result?.schedule?.checkedAt]);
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
    {data&&schedule&&<ScheduleSummary data={data}/>}
    <a href="#profile">{schedule?'Change analysis schedule':'Schedule daily analysis'}</a>
  </div>;
}
