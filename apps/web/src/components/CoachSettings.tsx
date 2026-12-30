import {useState} from 'react';
import {areas,areaNames,defaults,type Area,type Settings} from '../../../../packages/contracts/src/coach';
import {get,post} from '../api';

export function CoachSettings({profileId}:{profileId:string}){
  const [data,setData]=useState<Settings>();
  const [area,setArea]=useState<Area>('review');
  const [prompt,setPrompt]=useState(''),[model,setModel]=useState('');
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const saved=data?.areas[area];
  const dirty=saved&&(prompt!==saved.prompt||model!==saved.model);
  function select(next:Area,value:Settings){
    setArea(next);setPrompt(value.areas[next].prompt);setModel(value.areas[next].model);setNotice('');
  }
  async function load(save=false){
    if(busy)return;
    setBusy(true);setNotice('');
    try{
      const url='/api/v1/coach/settings';
      const value=save?await post<Settings>(url,{profileId,area,prompt,model,version:saved?.version}):await get<Settings>(url);
      if(value.profileId!==profileId)throw new Error('Player changed. Reload Profile.');
      setData(value);select(area,value);
      if(save)setNotice('Saved for this player.');
    }catch(e){setNotice(e instanceof Error?e.message:'Could not load coaching settings.');}
    finally{setBusy(false);}
  }
  return <details className="panel coach-settings" onToggle={e=>{if(e.currentTarget.open&&!data)void load();}}>
    <summary>Optional AI coaching · models and prompts</summary>
    {saved&&data&&<>
      {data.openai?<div>
        <p>{data.openai.issue??`OpenAI · ${data.openai.model.slice(7)} · paid requests only when you ask`}</p>
        <small>{data.openai.used} of {data.openai.limit} requests used across all players in {data.openai.period} UTC. Failed attempts count. Cached choices are free.</small>
      </div>:<p>{data.models.length?'Local only · runs when you ask.':'AI is off. You can edit prompts without connecting a model.'}</p>}
      <label>Coaching area
        <select aria-label="Coaching area" value={area} disabled={busy||!!dirty} onChange={e=>select(e.target.value as Area,data)}>
          {areas.map(a=><option key={a} value={a}>{areaNames[a]}</option>)}
        </select>
      </label>
      <label>Prompt · revision {saved.version}
        <textarea aria-label="Coach prompt" rows={5} disabled={busy} maxLength={800} value={prompt} onChange={e=>{setPrompt(e.target.value);setNotice('');}}/>
      </label>
      <small>Describe which clue or action to put first. Only existing choices can be selected. Keep personal details out of prompts.</small>
      {!!(data.models.length||model)&&<label>Coaching model
        <select aria-label="Coaching model" disabled={busy} value={model} onChange={e=>{setModel(e.target.value);setNotice('');}}>
          <option value="">Off for this area</option>
          {model&&!data.models.includes(model)&&<option disabled value={model}>{model} · unavailable</option>}
          {data.models.map(m=><option key={m}>{m}</option>)}
        </select>
      </label>}
      <div className="workflow-actions">
        <button disabled={busy||!dirty||!prompt.trim()} onClick={()=>void load(true)}>Save coaching settings</button>
        <button className="secondary" disabled={busy} onClick={()=>{setPrompt(defaults[area]);setNotice('Save to restore this prompt.');}}>Use default</button>
        {dirty&&<button className="secondary" disabled={busy} onClick={()=>select(area,data)}>Discard edits</button>}
      </div>
      {!!saved.history.length&&<details><summary>Previous versions</summary>
        {saved.history.map(r=><div key={r.version}><p>Revision {r.version} · {r.model||'Off'}</p><p>{r.prompt}</p>
          <button className="secondary" disabled={busy} onClick={()=>{setPrompt(r.prompt);setModel(data.models.includes(r.model)?r.model:'');setNotice('Save to restore this version.');}}>Restore revision {r.version}</button>
        </div>)}
      </details>}
      <details><summary>Model recommendation</summary>
        <p>{saved.recommendation?'Best rated for this saved prompt · '+saved.recommendation:'Keep the standard advice. No model has qualified for this saved prompt.'}</p>
        {saved.reports.map(r=><p key={r.model}>{r.model} · {r.count} comparisons{r.count>0&&` · ${r.mean.toFixed(1)}/10 · difference ${r.gain.toFixed(1)} · ${r.critical} critical errors`}</p>)}
        {!data.openai&&<p>Use a new model tag when testing a local upgrade.</p>}
        <small>Recommendations require 50 rated cases, at least 8/10, a one-point average gain over standard advice and no critical errors. Models never switch automatically.</small>
      </details>
    </>}
    {notice&&<p role="status">{notice}</p>}
    {!busy&&notice&&!data&&<button onClick={()=>void load()}>Retry</button>}
    {busy&&<p role="status">Updating settings…</p>}
  </details>;
}
