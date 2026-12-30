import {Development} from './Development';
import {WeeklyCoach,WeeklyPractice,type WeeklyRound} from './WeeklyCoach';
import { useEffect,useState } from "react";
import type { GameQualityTrends, GameQualityWindow, GameQualitySource } from "../../../../packages/contracts/src/api";
import { get } from "../api";
const value=(n:number|null,suffix="")=>n==null?"—":`${n.toFixed(1)}${suffix}`;
export function GameQualityProgress({profileEpoch,refreshToken,onOpenGames,onOpenGame,onTrain}:{profileEpoch:number;refreshToken:number;onOpenGames:()=>void;onOpenGame:(gameId:string,ply?:number)=>void;onTrain:(itemId:string)=>void}) {
  const filters=window.history.state?.weeklyFilters;
  const saved=filters?.profileEpoch===profileEpoch?filters:null;
  const [weekly,setWeekly]=useState(Boolean(saved?.weekly));
  const [size,setSize]=useState<number>(saved?.size??20);
  const [color,setColor]=useState<string>(saved?.color??'');
  const [round,setRound]=useState<WeeklyRound|null>(null);
  const [topic,setTopic]=useState<string>(saved?.topic??'');
  const [data,setData]=useState<GameQualityTrends|null>(null),[cohort,setCohort]=useState<string>(saved?.cohort??""),[control,setControl]=useState<string>(saved?.control??""),[platform,setPlatform]=useState<string>(saved?.platform??""),[error,setError]=useState(""),[retry,setRetry]=useState(0),[loading,setLoading]=useState(false);
  useEffect(()=>{
    if(window.location.hash.startsWith('#progress'))window.history.replaceState({...window.history.state,
      weeklyFilters:{profileEpoch,weekly,size,color,cohort,control,platform,topic}},'');
  },[profileEpoch,weekly,size,color,cohort,control,platform,topic]);
  useEffect(()=>{if(round)return;const controller=new AbortController();setLoading(true);setError("");
    const params=new URLSearchParams({size:String(size)});if(color)params.set('color',color);if(weekly)params.set("period","week");if(cohort)params.set("cohort",cohort);if(control)params.set("timeControl",control);if(platform)params.set('platform',platform);
    void get<GameQualityTrends>(`/api/v1/game-quality/progress?${params}`,controller.signal).then(r=>{if(!controller.signal.aborted)setData(r);}).catch(e=>{if(!controller.signal.aborted){setData(null);setError(e.message);}}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[round,weekly,size,color,refreshToken,cohort,control,platform,retry]);
  if(round)return <WeeklyPractice round={round} finish={()=>setRound(null)}/>;
  const recent=data?.recent,previous=data?.previous;
  return <section className="panel game-quality-progress" aria-label="Move quality over time" aria-busy={loading}>
    <div className="workflow-actions weekly-tabs" role="group" aria-label="Comparison">
      {[20,50,100].map(n=><button key={n} className={!weekly&&size===n?'':'secondary'} aria-pressed={!weekly&&size===n}
        onClick={()=>{setWeekly(false);setSize(n);}}>Last {n} games</button>)}
      <button className={weekly?'':'secondary'} aria-pressed={weekly} onClick={()=>setWeekly(true)}>Weekly coaching</button>
    </div>

    {loading&&<p role="status">Loading saved game results…</p>}
    {error&&<p role="alert">{error} <button className="secondary" onClick={()=>{setCohort("");setControl("");setPlatform('');setRetry(r=>r+1);}}>Retry game progress</button></p>}
    {!loading&&data&&<>
      <p>{data.analyzedGames} of {data.totalGames} saved games have a move-quality report.</p>
        <div className="workflow-actions">
          {data.platforms.length>0&&<label>Playing platform<select value={data.platform??''} onChange={e=>{setControl(data.timeControl??"");setPlatform(e.target.value);setTopic("");}}>{data.platforms.map(p=><option key={p} value={p}>{p==='chesscom'?'Chess.com':p==='lichess'?'Lichess':'PGN'}</option>)}</select></label>}
          {data.timeControls.length>0&&<label>Time control<select value={data.timeControl??""} onChange={e=>{setControl(e.target.value);setPlatform('');setTopic('');}}>{data.timeControls.map(t=><option key={t} value={t}>{t==="unknown"?"Time control unknown":t}</option>)}</select></label>}
          <label>Colour<select value={color} onChange={e=>{setColor(e.target.value);setTopic('');}}>
            <option value="">Both colours</option><option value="white">White</option><option value="black">Black</option>
          </select></label>
          {data.cohorts.length>1&&<label>Analysis settings<select value={data.cohort??""} onChange={e=>{setCohort(e.target.value);setControl("");setPlatform('');setTopic('');}}>{data.cohorts.map((c,index)=><option key={c.id} value={c.id}>{c.engine} · depth {c.depth} · {c.ruleVersion==="chances-v1"?"original method":"verified method"} · group {index+1}</option>)}</select></label>}
        </div>
      {data.development&&<Development data={data.development} topic={topic} select={setTopic} open={onOpenGame} start={setRound}/>}
      {data.weekly&&<WeeklyCoach color={color} data={data} open={onOpenGame} start={setRound} topic={topic} select={setTopic}/>}
      {recent?.games?<>
        {!data.weekly&&<p>Your latest {recent.games} eligible games by date played{previous?.games?`, compared with the previous ${previous.games}.`:' · baseline until more games are analysed.'}</p>}
        {data.weekly?<details><summary>Compare all weekly measures</summary><GameMeasures recent={recent} previous={data.previous}/></details>:<GameMeasures recent={recent} previous={data.previous}/>}
        {(recent.games<10||Boolean(previous?.games&&previous.games<10))&&<p>Small sample. Treat these figures as a starting point.</p>}
        <details><summary>Sample dates, ratings and analysis settings</summary>
          <Sample games={data.sources.recent} moves={recent.moves} label="Recent"/>
          {!!previous?.games&&<Sample games={data.sources.previous} moves={previous.moves} label="Earlier"/>}
          {data.cohorts.filter(group=>group.id===data.cohort).map(group=><p key={group.id}>{group.engine} · depth {group.depth} · {group.ruleVersion}</p>)}
          {data.platform==='pgn'&&<p>PGN games have no known playing platform.</p>}
          <p>{color?'You played '+color+'.':'Both colours are eligible.'} Figures do not adjust for rating or opponent strength. Practice answers are tracked separately.</p>
          {data.timeControl==="unknown"&&<p>Time controls are missing for this group. Different playing speeds may affect these comparisons.</p>}
        </details>
        <details className="quality-source-games"><summary>Games behind these figures</summary>
          <p>These games make up the comparison above, newest first. Review opens your first blunder, or your first mistake if there was no blunder. Saved practice may cover another decision in the same game and keeps its own schedule.</p>
          {(['recent','previous'] as const).map(group=><section key={group} aria-label={group==='recent'?'Recent source games':'Earlier source games'}>
            <h3>{group==='recent'?'Recent games':'Earlier games'}</h3>
            {data.sources[group].length===0?<p>No games in this comparison group yet.</p>:<ol>{data.sources[group].map(game=><li key={game.gameId}>
              <strong>{game.white} – {game.black}</strong><p>{new Date(game.playedAt).toLocaleDateString()} · you played {game.playerColor} · {game.result}</p>
              <p>Accuracy {value(game.accuracy,'%')} · {game.blunders} {game.blunders===1?'blunder':'blunders'} · {game.mistakes} {game.mistakes===1?'mistake':'mistakes'}{game.firstError?` · first ${game.firstError.grade} ${game.firstError.moveNumber}${game.playerColor==='white'?'.':'…'}${game.firstError.san}`:''}</p>
              <div className="workflow-actions"><button className="secondary" onClick={()=>onOpenGame(game.gameId,game.firstError?game.firstError.ply-1:undefined)}>{game.firstError?`Review first ${game.firstError.grade}`:'Review game'}</button>
                {game.practiceItemId&&<button className="secondary" onClick={()=>onTrain(game.practiceItemId!)}>Practise a saved decision</button>}</div>
            </li>)}</ol>}
          </section>)}
        </details>
        <details><summary>How far do you get before a blunder?</summary>
          {recent.checkpoints.map(point=><p key={point.move}><strong>Through move {point.move}:</strong> {point.observed?`${point.withoutBlunder}/${point.observed} observed recent games without a blunder`:"Not observed yet"}. {point.endedEarlier} games ended earlier without a blunder and are not counted here.
            {previous?.games?(previous.checkpoints.find(p=>p.move===point.move)?.observed?` Earlier: ${previous.checkpoints.find(p=>p.move===point.move)?.withoutBlunder}/${previous.checkpoints.find(p=>p.move===point.move)?.observed} observed games.`:" Earlier: not observed yet."):""}</p>)}
          <p>Among games with an error, the median first mistake or blunder was {recent.firstMistakeMedian===null?"not recorded":`move ${recent.firstMistakeMedian}`}; the first blunder was {recent.firstBlunderMedian===null?"not recorded":`move ${recent.firstBlunderMedian}`}. Blunder-free games have no artificial first-blunder number.</p>
        </details>
      </>:data.weekly?null:<p>No comparable completed games yet. Analyse dated games from the normal starting position to begin tracking progress.</p>}
      {data.excludedGames>0&&<p>{data.excludedGames} reports in the selected analysis group are excluded from trends because dates, complete results, your played moves or the normal starting position are missing.</p>}
    </>}
    <div className="workflow-actions"><button className="secondary" disabled={loading} onClick={()=>setRetry(r=>r+1)}>Refresh saved results</button>
    <button className="secondary" onClick={onOpenGames}>Choose games to analyse</button></div>
  </section>;
}

function GameMeasures({recent,previous}:{recent:GameQualityWindow;previous:GameQualityWindow}) {
  const row=(label:string,render:(sample:GameQualityWindow)=>string)=><tr>
    <th scope="row">{label}</th><td>{render(recent)}</td>{previous.games>0&&<td>{render(previous)}</td>}
  </tr>;
  return <div className="quality-table-wrap"><table className="quality-trends-table game-measures">
    <thead><tr><th>Measure</th><th>Recent</th>{previous.games>0&&<th>Earlier</th>}</tr></thead>
    <tbody>
      {row('Mistakes + blunders per 100 own moves',s=>value(s.errorsPer100Moves))}
      {row('Blunders per 100 own moves',s=>value(s.blundersPer100Moves))}
      {row('Mistakes per 100 own moves',s=>value(s.mistakesPer100Moves))}
      {row('Median first blunder',s=>s.firstBlunderMedian===null?'—':'Move '+s.firstBlunderMedian)}
      {row('Average game accuracy',s=>value(s.accuracy,'%'))}
      {row('Blunders per game',s=>value(s.blundersPerGame))}
      {row('Mistakes per game',s=>value(s.mistakesPerGame))}
      {row('Inaccuracies per game',s=>value(s.inaccuraciesPerGame))}
      {row('Games without a blunder',s=>s.blunderFreeGames+'/'+s.games)}
      {row('Best or good moves',s=>value(s.goodMovePercent,'%'))}
    </tbody>
  </table></div>;
}

function Sample({games,moves,label}:{games:GameQualitySource[];moves:number;label:string}) {
  if(!games.length)return null;
  const date=(game:GameQualitySource)=>new Date(game.playedAt).toLocaleDateString();
  const range=(key:'learnerRating'|'opponentRating')=>{
    const values=games.flatMap(game=>game[key]?[game[key]]:[]);
    return values.length?`${Math.min(...values)}–${Math.max(...values)} (${values.length}/${games.length} known)`:'unknown';
  };
  const white=games.filter(game=>game.playerColor==='white').length;
  return <p><strong>{label}</strong> · {date(games[games.length-1]!)} – {date(games[0]!)} · {moves} own moves · {white} White / {games.length-white} Black.
    Your rating {range('learnerRating')}, opponents {range('opponentRating')}.</p>;
}
