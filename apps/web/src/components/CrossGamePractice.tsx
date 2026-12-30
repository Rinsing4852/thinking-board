import {useEffect,useState} from 'react';
import type {CrossGameSelection,GameErrorType,GameSource} from '../../../../packages/contracts/src/api';
import {get,post} from '../api';
import {GameReplay} from './GameReplay';

export const sourceLabels:Record<GameSource,string>={lichess:'Lichess',chesscom:'Chess.com',pgn:'PGN'};
const types:Record<GameErrorType,string>={all:'All move improvements',blunder:'Blunders',mistake:'Mistakes',inaccuracy:'Inaccuracies',attacking:'Missed attacking opportunities',defending:'Missed defences',fork:'Missed forks',capture:'Missed captures',mates:'Find mate · attack',prevent_mate:'Prevent mate · defence',opening:'Opening recall'};

export function CrossGamePractice({source,onOpenGame,refreshToken=0}:{source:GameSource|'all';onOpenGame:(id:string)=>void;refreshToken?:number}){
 const [type,setType]=useState<GameErrorType>(()=>window.location.hash==='#games?practice=mates'?'mates':'blunder'),[includeReviewed,setIncludeReviewed]=useState(false),[maxMateIn,setMaxMateIn]=useState(2);
 const [selection,setSelection]=useState<CrossGameSelection|null>(null),[index,setIndex]=useState(0),[completed,setCompleted]=useState(0),[skipped,setSkipped]=useState(0);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [ready,setReady]=useState(false),[retry,setRetry]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  void get<{maxMateIn:number}>('/api/v1/practice/mate-limit',controller.signal)
   .then(value=>{if(!controller.signal.aborted){setMaxMateIn(value.maxMateIn);setReady(true);setError('');}})
   .catch(()=>{if(!controller.signal.aborted)setError('Could not load mate preference.');});
  return ()=>controller.abort();
 },[retry]);
 useEffect(()=>{
   if(window.location.hash==='#games?practice=mates')document.querySelector('.cross-game-practice')?.scrollIntoView({block:'center'});
 },[]);
 const entry=selection?.positions[index];
 const [previous,setPrevious]=useState<string[]>([]);
 const find=async(more=false)=>{
  const exclude=more&&selection?[...previous,...selection.positions.map(p=>p.gameId+"/"+p.checkpointId)]:[];
  if(busy)return;setBusy(true);setError('');
  try{const result=await post<CrossGameSelection>('/api/v1/games/practice/selection',{type,source,includeReviewed,maxMateIn,exclude});
   setPrevious(exclude);setSelection(result);setIndex(0);setCompleted(0);setSkipped(0);window.dispatchEvent(new Event('game-review-updated'));
  }catch(e){setError(e instanceof Error?e.message:'Could not find practice positions.');}finally{setBusy(false);}
 };
 const advance=(skip=false)=>{setIndex(i=>i+1);if(skip)setSkipped(n=>n+1);else setCompleted(n=>n+1);};
 return <section className="cross-game-practice" aria-label="Practice across games">
  <h3>Practise across your games</h3>
  {!entry&&selection&&selection.totalMatches>selection.positions.length&&<button disabled={busy} onClick={()=>void find(true)}>Next set · up to 10</button>}
  {!entry&&<><p>From {source==='all'?'all game sources':sourceLabels[source]} · saved analysis only.</p>
   <div className="game-library-filters"><label>Practice type<select aria-label="Practice type" value={type} disabled={busy} onChange={e=>{setSelection(null);setType(e.target.value as GameErrorType)}}>{Object.entries(types).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
   <label>Maximum mate length<select aria-label="Maximum mate length" disabled={!ready||busy} value={maxMateIn} onChange={e=>{setSelection(null);setMaxMateIn(Number(e.target.value))}}>{[1,2,3,4].map(n=><option key={n} value={n}>Mate in {n}</option>)}</select></label></div>
   {type==='prevent_mate'&&<p>Play a safer move before your mistake. The limit counts the opponent’s moves to mate after that mistake.</p>}
   {type==='mates'&&<p>Find the first move of a forced mate for your side. Shorter mates are included.</p>}
   <label><input type="checkbox" checked={includeReviewed} disabled={busy} onChange={e=>{setSelection(null);setIncludeReviewed(e.target.checked)}}/> Include decisions already reviewed</label>
   <p className="opening-coverage-note">All games from this source. Mate length applies to this round. Answers update each game’s review.</p>
   {!ready&&error&&<button onClick={()=>setRetry(n=>n+1)}>Retry preference</button>}
   <button disabled={busy||!ready} onClick={()=>void find()}>{busy?'Finding positions…':'Find practice positions'}</button></>}
  {error&&<p role="alert">{error}</p>}
  {selection&&<p role="status">{completed} reviewed · {skipped} skipped · {selection.totalMatches} matching positions.{selection.unanalysedGames>0?` ${selection.unanalysedGames} games have no completed analysis; analyse them to find engine errors.`:''}</p>}
  {selection&&!entry&&<p role="status">{selection.positions.length?'Round finished. Progress is saved in each source game.':'No eligible positions match this selection. Try another type, include reviewed decisions, or analyse more games.'}</p>}
  {entry&&<>
   <strong>Position {index+1} of {selection!.positions.length} · vs {entry.opponent} · {sourceLabels[entry.source]} · {entry.label}</strong>
   <GameReplay key={`${entry.snapshotId}:${entry.checkpointId}`} refreshToken={refreshToken} gameId={entry.gameId} focusedPractice practiceType={type} maxMateIn={maxMateIn} lastPosition={index+1===selection!.positions.length}
    requestedPosition={{ply:entry.ply,checkpointId:entry.checkpointId,requestId:index}}
    onAdvance={advance} onOpenFullGame={()=>onOpenGame(entry.gameId)} onEndRound={()=>{setSelection(null);window.dispatchEvent(new Event('game-review-updated'));}}/>
  </>}
 </section>;
}
