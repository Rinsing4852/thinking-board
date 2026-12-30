import {useEffect,useRef,useState} from 'react';
import type {DefenceRound,GameReplayCheckpoint,GameReplayResponse} from '../../../../packages/contracts/src/api';
import {post} from '../api';
import {ChessBoard} from './ChessBoard';

export function DefenceBoard({game,point,close}:{game:GameReplayResponse;point:GameReplayCheckpoint;close:()=>void}){
  const [historical,setHistorical]=useState(false);
  const [round,setRound]=useState<DefenceRound|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  async function act(action:'open'|'move'|'restart',move?:string){
    if(request.current)return;
    const controller=new AbortController();request.current=controller;
    setBusy(true);setError('');
    try{
      const next=await post<DefenceRound>('/api/v1/games/'+encodeURIComponent(game.gameId)+'/defence',
        {action,historical,snapshotId:game.snapshotId,checkpointId:point.id,revision:round?.revision,move},controller.signal);
      if(!controller.signal.aborted)setRound(next);
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not reach Stockfish.');}
    finally{if(request.current===controller){request.current=null;setBusy(false);}}
  }
  useEffect(()=>{
    heading.current?.scrollIntoView({block:'start'});
    void act('open');
    return ()=>{request.current?.abort();request.current=null;};
  },[]);
  return <section className="panel game-replay" aria-label="Defensive sparring">
    <h2 ref={heading} style={{scrollMarginTop:'100px'}}>{(round?.decisions?round.historical:historical)?'Defend against past replies':'Defend against Stockfish'}</h2>
    {round?.decisions===0&&<label><input type="checkbox" disabled={busy} checked={historical} onChange={e=>setHistorical(e.target.checked)}/> Use frequent opponent replies from my games when available</label>}
    <p>Avoid checkmate and major losses for three moves. Check what changed, compare candidates and test the reply.</p>
    {round&&<div className="game-replay-layout">
      <div>
        <ChessBoard key={round.revision+error} fen={round.fen} lastMove={round.moves.at(-1)??null}
          orientation={game.playerColor} interactive={!busy&&!round.finished} ariaLabel="Defence board" onMove={uci=>void act('move',uci)}/>
        <p role="status">{busy?'Stockfish is checking your move…':`${round.decisions} of 3 decisions · ${round.notation.join(' ')}`}</p>
      </div>
      <div aria-live="polite">
        {round.finished&&<h3>{round.verdict==='holding'?'Defence held':round.verdict==='missed'?'Defence breached':'Result uncertain'}</h3>}
        {round.replySource&&<p>{round.replySource}</p>}
        <p>{round.feedback||'Your move. Look for checks, captures and threats.'}</p>
        {round.finished&&round.firstMiss&&<p>First turning point · {round.firstMiss}</p>}
        <small>Practice only. Your original game, review and recall score stay unchanged.</small>
      </div>
    </div>}
    {error&&<p role="alert">{error}</p>}
    <div className="workflow-actions">
      <button disabled={busy} onClick={close}>{round&&!round.finished?'Pause and return to review':'Back to review'}</button>
      {round&&round.decisions>0&&<button className="secondary" disabled={busy} onClick={()=>void act('restart')}>Restart defence</button>}
      {error&&<button onClick={()=>void act('open')}>Reload round</button>}
    </div>
  </section>;
}
