import {useEffect,useRef,useState} from 'react';
import type {RecognitionAnswer,RecognitionFeedback,RecognitionRound,RecognitionSummary} from '../../../../packages/contracts/src/api';
import {get,post} from '../api';
import {ChessBoard} from './ChessBoard';

type Response = {round:RecognitionRound|null;summary?:RecognitionSummary};
const feedbackText:Record<RecognitionFeedback['result'],string>={
  found:'You found the tactic.',
  detected:'There was a tactic. Compare your move with the saved line.',
  missed:'There was a tactic in this position.',
  quiet:'The saved analysis stayed roughly level.',
  false_alarm:'The saved analysis did not support a winning tactic here.',
  unsure:'Here is what the saved analysis found.',
};

export function RecognitionCheck({planId,onRecorded}:{planId:string;onRecorded:(summary:RecognitionSummary)=>void}) {
  const [round,setRound]=useState<RecognitionRound|null>(null);
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false);
  const [message,setMessage]=useState(''),[error,setError]=useState('');
  const [move,setMove]=useState<{uci:string;san:string}|null>(null);
  const [finding,setFinding]=useState(false);
  const request=useRef<AbortController|null>(null),running=useRef(false);
  const path=`/api/v1/practice/focus/${encodeURIComponent(planId)}/recognition`;
  useEffect(()=>()=>request.current?.abort(),[]);

  async function run(body?:Record<string,unknown>) {
    if(running.current) return;
    running.current=true;
    const abort=new AbortController();
    request.current=abort;
    setBusy(true);setError('');setMessage('');
    try {
      const response=body?await post<Response>(path,body,abort.signal):await get<Response>(path,abort.signal);
      if(abort.signal.aborted) return;
      setRound(response.round);setLoaded(true);setMove(null);setFinding(false);
      if(response.summary)onRecorded(response.summary);
      if(!response.round&&body)setMessage(body.action==='start'
        ? 'There aren’t enough new positions with reliable analysis for a mixed check yet.'
        : 'The saved analysis changed. Start a new check.');
    } catch(problem) {
      if(!abort.signal.aborted)setError(problem instanceof Error?problem.message:'Could not load the check.');
    } finally {
      running.current=false;
      if(!abort.signal.aborted)setBusy(false);
    }
  }
  const answer=(choice:RecognitionAnswer)=>round&&void run({action:'answer',roundId:round.id,index:round.index,answer:choice});

  return <details className="recognition-check" onToggle={event=>{
    setOpen(event.currentTarget.open);
    if(event.currentTarget.open)void run();
  }}>
    <summary>Check recognition on new positions</summary>
    {open&&<>
      {busy&&<p role="status">Loading the check…</p>}
      {error&&<p role="alert">{error} <button className="secondary" disabled={busy} onClick={()=>void run()}>Reload check</button></p>}
      {message&&<p role="status">{message}</p>}
      {loaded&&!round&&<><p>Try two or three boards from your games that are new to recorded practice.</p>
        <button className="secondary" disabled={busy} onClick={()=>void run({action:'start'})}>Start recognition check</button></>}
      {round?.feedback.map((feedback,index)=><div key={index} className="recognition-feedback">
        <h4>Position {index+1}</h4>
        <p><strong>{feedbackText[feedback.result]}</strong> {feedback.kind==='threat'?'This was an opportunity for your opponent.':feedback.kind==='opportunity'?'This was an opportunity for your side.':''}</p>
        <p>Saved Stockfish line · {feedback.line.join(' ')}</p>
        <a href={`#games?game=${encodeURIComponent(feedback.gameId)}&ply=${feedback.ply}`}>Review source game</a>
      </div>)}
      {round&&!round.position&&<p role="status">Recognition check complete. See Saved plan and progress for your results. <button className="secondary" disabled={busy}
        onClick={()=>void run({action:'start',afterRoundId:round.id})}>Try another set</button></p>}
      {round?.position&&<>
        <p>Position {round.index+1} of {round.total} · {round.position.side==='white'?'White':'Black'} to move</p>
        <ChessBoard key={round.index} fen={round.position.fen} orientation={round.position.side} ariaLabel="Recognition board"
          interactive={finding&&!busy} onMove={(uci,san)=>setMove({uci,san})}/>
        <p>{finding?(move?`Your move · ${move.san}`:'Play the move that makes the tactic work.'):'Is there a winning tactic for the side to move?'}</p>
        <div className="answer-actions">
          {finding?<button disabled={!move||busy} onClick={()=>move&&answer({kind:'move',uci:move.uci})}>Check my move</button>
            :<button disabled={busy} onClick={()=>setFinding(true)}>I see a tactic</button>}
          <button className="secondary" disabled={busy} onClick={()=>answer({kind:'quiet'})}>No clear tactic</button>
          <button className="secondary" disabled={busy} onClick={()=>answer({kind:'unsure'})}>Unsure</button>
        </div>
      </>}
    </>}
  </details>;
}
