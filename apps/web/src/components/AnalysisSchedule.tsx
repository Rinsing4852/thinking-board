import {useEffect,useState} from 'react';
import {get,post} from '../api';

const providers={lichess:'Lichess',chesscom:'Chess.com'};
type Provider=keyof typeof providers;
type Sources=Partial<Record<Provider,string>>;
const keys=Object.keys(providers) as Provider[];
type Status={
  profileId:string;available:boolean;
  schedule:null|{sources?:Sources;syncResults?:Partial<Record<Provider,number|"partial"|"failed">>;time:string;zone:string;checkedAt?:string;queued?:number;skipped?:number};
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
    {keys.map(key=>{
      const result=schedule.syncResults?.[key];
      return result===undefined?null:<p key={key}>{providers[key]} · {typeof result==='number'?result+' imported':result==='partial'?'Some games skipped. Check My games.':'Sync failed. Check the username and retry in My games.'}</p>;
    })}
  </>;
}
export function AnalysisSettings({profileId,library,accounts}:{profileId:string;library:number;accounts:Record<Provider,string|null>}){
  const [sources,setSources]=useState<Sources>({});
  const [enabled,setEnabled]=useState(false);
  const [saved,setSaved]=useState<Status|null>(null);
  const [time,setTime]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const zone=saved?.schedule?.zone??Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(()=>{
    const controller=new AbortController();
    void get<Status|null>(url,controller.signal).then(result=>{
      if(result?.profileId!==profileId)throw new Error('Player changed. Reload Profile.');
      setSources(result.schedule?.sources??{});setSaved(result);setEnabled(!!result.schedule);setTime(result.schedule?.time??'02:00');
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
      const data=await post<Status>(url,{profileId,time:value,zone,sources});
      setSources(data.schedule?.sources??{});setSaved(data);setEnabled(!!data.schedule);setTime(data.schedule?.time??'02:00');
      setMessage(value?'Daily analysis saved.':'Schedule off. Existing jobs can finish.');
    }catch(error){setMessage(error instanceof Error?error.message:'Could not save schedule.');}
    finally{setBusy(false);}
  }
  const changed=time!==saved?.schedule?.time||keys.some(key=>sources[key]!==saved?.schedule?.sources?.[key]);
  return <section className="panel mate-default">
    <h2>Daily game analysis</h2>
    <p>Library {library} · Check all imported games without a report and update Progress. Keep the server running.</p>
    {saved&&<>
      <label className="schedule-switch"><input type="checkbox" role="switch" checked={enabled} disabled={busy||(!saved.available&&!saved.schedule)}
        onChange={event=>{setEnabled(event.target.checked);setMessage('');}}/> Enable daily analysis</label>
      {!saved.available&&!saved.schedule&&<p>Analysis worker disabled</p>}
      {enabled&&<label>Analysis time ({zone})<input type="time" required disabled={busy||!saved.available} value={time} onChange={e=>{setTime(e.target.value);setMessage('');}}/></label>}
      {enabled&&keys.map(key=>{
        const username=accounts[key];
        if(!username&&!sources[key])return null;
        const stale=sources[key]&&sources[key]!==username;
        return <label key={key} className="schedule-switch"><input type="checkbox" disabled={busy||!saved.available}
          checked={!!sources[key]} onChange={event=>{
            const next={...sources};
            if(event.target.checked&&username)next[key]=username;else delete next[key];
            setSources(next);setMessage('');
          }}/> Sync {providers[key]} ({username??'disconnected'}) before analysis{stale?' · paused, untick to remove or reselect to resume':''}</label>;
      })}
      {enabled&&!time&&<p>Choose an hour and minute.</p>}
      {(enabled||saved.schedule)&&<button disabled={busy||(enabled&&(!saved.available||!time||!changed))}
        onClick={()=>void save(enabled?time:null)}>{busy?'Saving…':enabled?'Save daily analysis':'Turn off daily analysis'}</button>}
      <div aria-live="polite">{enabled!==!!saved.schedule||enabled&&changed?'Unsaved changes · ':''}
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
    {job?.status==='failed'&&<p>{job.done} of {job.total} games completed. Open My games to retry unfinished analysis.</p>}
    {data&&schedule&&<ScheduleSummary data={data}/>}
    <a href="#profile">{schedule?'Change analysis schedule':'Schedule daily analysis'}</a>
  </div>;
}
