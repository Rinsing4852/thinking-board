import {useState} from 'react';
import type {GameDevelopment,DevelopmentPoint} from '../../../../packages/contracts/src/api';
import type {WeeklyRound} from './WeeklyCoach';

const date=(s:string)=>new Date(s).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
const rate=(n:number|null)=>n===null?'—':n.toFixed(1);
const metrics={errors:'Mistakes + blunders / 100 moves',blunders:'Blunders / 100 moves',rating:'My average rating',opponent:'Average opponent rating'};

function History({points,total}:{points:DevelopmentPoint[];total:number}){
  const [metric,setMetric]=useState<keyof typeof metrics>('errors');
  const [index,setIndex]=useState<number|null>(null);
  const active=index??points.length-1;
  const point=points[active]??points.at(-1);
  if(!point)return null;
  const high=Math.max(1,...points.map(p=>p[metric]??0));
  const describe=(p:DevelopmentPoint)=>date(p.from)+' – '+date(p.to)+' · '+p.games+' games · '+p.moves+' moves';
  return <details className="development-history">
    <summary>Lifetime trends · {total} comparable games</summary>
    <label>Measure<select value={metric} onChange={e=>setMetric(e.target.value as keyof typeof metrics)}>
      {Object.entries(metrics).map(([key,label])=><option key={key} value={key}>{label}</option>)}
    </select></label>
    <div className="history-bars" role="group" aria-label="Game groups from oldest to newest">
      {points.map((p,i)=><button key={i} aria-pressed={active===i} onClick={()=>setIndex(i)}
        aria-label={describe(p)+' · '+rate(p[metric])} title={describe(p)+' · '+rate(p[metric])}>
        <span style={{height:p[metric]===null?0:Math.max(2,100*p[metric]!/high)+'%'}}/>
      </button>)}
    </div>
    <div className="history-axis"><span>{date(points[0]!.from)}</span><span>{date(points.at(-1)!.to)}</span></div>
    <p aria-live="polite"><strong>{metrics[metric]} · {rate(point[metric])}</strong><br/>{describe(point)}</p>
    <small>Average rating {point.rating??'unknown'} ({point.rated}/{point.games} recorded) · opponents {point.opponent??'unknown'}. Select a bar to inspect that group.</small>
  </details>;
}

export function Development({data,topic,select,start,open}:{
 data:GameDevelopment;topic:string;select:(id:string)=>void;start:(round:WeeklyRound)=>void;open:(game:string,ply:number)=>void
}){
 const skill=data.skills.find(s=>s.lesson.id===topic)??data.skills[0];
 const lesson=skill?.lesson;
 const now=Date.now();
 const available=lesson?.examples.filter(e=>!e.lastAt||e.dueAt&&Date.parse(e.dueAt)<=now)??[];
 const later=lesson?.later;
 return <>
  {data.missing>0&&<p>{data.missing} matching games still need analysis.</p>}
  {skill&&lesson&&<section className="weekly-focus" aria-label="Ongoing coaching">
    <span className="eyebrow">{skill.stage} · {skill.color} · {skill.lifetime===1?'one example':'seen in '+skill.lifetime+' games'}</span>
    <h2>{lesson.title}</h2>
    <p>{skill.games?lesson.games+' of '+skill.games+' recent games as '+skill.color:'No recent games as '+skill.color}
      {skill.previous>0?' · previously '+lesson.previousGames+' of '+skill.previous:''}</p>
    <p>{lesson.habit}</p>
    <strong>{skill.advice}</strong>
    {lesson.examples.length>0&&<div className="workflow-actions">
      <button className={available.length?'':'secondary'} onClick={()=>{
        select(lesson.id);start({lesson,items:available.length?available:lesson.examples,ongoing:true});
      }}>{available.length?'Practise now · '+available.length:'Practise again'}</button>
      <button className="text-button" onClick={()=>open(lesson.examples[0]!.gameId,lesson.examples[0]!.ply-1)}>See latest example</button>
    </div>}
    {later&&<p>{later.games?'After practice · '+later.matches+' of '+later.games+' games flagged':'Waiting for comparable games after practice'}
      {skill.beforeGames?' · before '+skill.beforeMatches+' of '+skill.beforeGames:''}</p>}
    <details><summary>Practice and game evidence</summary>
      <p>{skill.since} comparable games since the first example, including that game. {skill.studiedAt?'First recorded practice on '+date(skill.studiedAt)+'.':'No recorded practice yet.'}</p>
      <p>First attempts · {skill.solved}/{skill.attempted} solved · {skill.shown} answers shown.
        {' '}Recall after 24 hours · {skill.delayed?skill.recalled+'/'+skill.delayed+' moves found':'waiting for delayed attempts'}.</p>
      {later&&<p>All mistakes and blunders per 100 moves · {rate(later.before)} before ({later.beforeMoves} moves) · {rate(later.errors)} after ({later.moves} moves).
        {Math.min(later.games,skill.beforeGames)<10?' Small sample.':''}</p>}
      <p>Up to 20 games before and after practice with the same colour, platform, speed and analysis settings. A flag counts once per game. Opportunities vary, and only analysed games with verified exercises can produce a flag.</p>
      <p>Coaching guide · 10 consecutive games without a new flag suggests control, 20 clear games suggest maintenance. A return after 10 brings it back into focus. These are provisional thresholds.</p>
      {lesson.examples.map(e=><button key={e.gameId} className="text-button" onClick={()=>open(e.gameId,e.ply-1)}>Move {e.moveNumber} vs {e.opponent}</button>)}
    </details>
    {data.skills.length>1&&<label>Tracked skills<select value={lesson.id} onChange={e=>select(e.target.value)}>
      {data.skills.map(s=><option key={s.lesson.id} value={s.lesson.id}>{s.lesson.title} · {s.color} · {s.stage}</option>)}
    </select></label>}
    {data.limited&&<p>Some evidence could not be verified. The figures are incomplete.</p>}
  </section>}
  <History points={data.history} total={data.total}/>
 </>;
}
