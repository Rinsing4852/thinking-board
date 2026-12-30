import {CoachChoices} from './MoveCoach';
import {Chess} from 'chess.js';
import {useEffect,useRef,useState} from 'react';
import type {GameQualityTrends,WeeklyLesson,WeeklyExample,TrainingAnswerResponse} from '../../../../packages/contracts/src/api';
import {TrainingPanel} from './TrainingPanel';
import {ChessBoard} from './ChessBoard';

export type WeeklyRound={ongoing?:boolean;lesson:WeeklyLesson;items:WeeklyExample[]};
const format=(value:number|null,unit='')=>value===null?'—':value.toFixed(1)+unit;
const date=(value:number)=>new Date(value).toLocaleDateString(undefined,{day:'numeric',month:'short'});
const status={excellent:'Solved',partial:'Partial',incorrect:'Missed',revealed:'Answer shown'};

export function WeeklyCoach({data,open,start,topic,select,color}:{color:string;
  data:GameQualityTrends;open:(id:string,ply:number)=>void;start:(round:WeeklyRound)=>void;
  topic:string;select:(id:string)=>void;
}){
  const {eligible,earlier,end,lessons,limited,missing}=data.weekly!;
  const {recent,previous}=data;
  const lesson=lessons.find(l=>l.id===topic)??lessons[0];
  const sample=data.sources.recent;
  const review=sample.find(g=>g.firstError?.grade==='blunder')??sample.find(g=>g.firstError);
  const items=lesson?.examples.filter(e=>e.itemId)??[];
  const fresh=items.filter(e=>!e.lastAt);
  const due=items.filter(e=>e.lastAt&&e.dueAt&&Date.parse(e.dueAt)<=end);
  const next=[...fresh,...due];
  const scheduled=items.flatMap(e=>e.lastAt&&e.dueAt?[Date.parse(e.dueAt)]:[]);
  const measure=(label:string,now:number|null,then:number|null,unit='')=>
    <div><span>{label}</span><strong>{format(now,unit)}</strong>
      {previous.games>0&&<small>Prior week {format(then,unit)}</small>}</div>;
  return <section className="weekly-coach" aria-label="Weekly lesson">
    <p>Last 7 days to {date(end)} · {eligible} comparable games · previous 7 days · {earlier}
      {Math.max(eligible,earlier)>20?' · latest 20 per week shown':''}</p>
    {missing>0&&<p>{missing} more {missing===1?'game needs':'games need'} analysis this week.</p>}
    {!!recent.games&&<div className="weekly-measures">
      {measure('Errors / 100 moves',recent.errorsPer100Moves,previous.errorsPer100Moves)}
      {measure('Blunders / game',recent.blundersPerGame,previous.blundersPerGame)}
      {measure('Accuracy',recent.accuracy,previous.accuracy,'%')}
    </div>}
    {!recent.games&&<p>No comparable reports this week. Check the filters or analyse recent games.</p>}
    {(recent.games>0||lesson)&&<>

      {recent.games>0&&<small>{sample.reduce((sum,g)=>sum+g.mistakes,0)} mistakes · {sample.reduce((sum,g)=>sum+g.blunders,0)} blunders · {recent.moves} moves played</small>}
      {lesson?<div className="weekly-focus">
        <span className="eyebrow">{!lesson.games?'Follow-up from last week':lesson.games===1?'One example · provisional focus':'Repeated pattern'}</span>
        <h2>{lesson.title}</h2>
        <p>{recent.games>0?'Seen in '+lesson.games+' of '+recent.games+' games':'No new games yet'}{previous.games>0?' · previous week '+lesson.previousGames+' of '+previous.games:''}</p>
        <p>{lesson.habit}</p>
        <CoachChoices key={JSON.stringify([end,lesson.id,color])} title="What should I work on first?" endpoint="lesson"
          input={{area:'weekly',topic:lesson.id,control:data.timeControl??undefined,cohort:data.cohort??undefined,platform:data.platform??undefined,color:color||undefined}}/>
        {items.length>0&&<>
          <progress aria-label="Positions practised" max={items.length} value={items.length-fresh.length}/>
          <p>{items.length-fresh.length} of {items.length} practised · {items.filter(e=>e.first==='excellent').length} solved on the first attempt</p>
          {next.length===0&&scheduled.length>0&&<p>Next scheduled review · {new Date(Math.min(...scheduled)).toLocaleString(undefined,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}</p>}
          <button className={next.length?'':'secondary'} onClick={()=>{
            select(lesson.id);start({lesson,items:next.length?next:items});
          }}>{!next.length?'Practise again':!fresh.length?'Review due positions':fresh.length<items.length?'Continue practice':'Practise this lesson'} · {next.length||items.length}</button>
        </>}
        {lesson.later&&<div className="weekly-transfer">
          <strong>After practice as {lesson.later.color}</strong>
          {lesson.later.games?<><p>Pattern seen in {lesson.later.matches} of {lesson.later.games} later games.</p>
            <small>Errors per 100 moves · {format(lesson.later.before)} before ({lesson.later.beforeMoves} moves) · {format(lesson.later.errors)} after ({lesson.later.moves} moves).
              {lesson.later.games<10?' Too few games to judge a trend.':''}</small></>
            :<p>Play and analyse another {data.timeControl==='unknown'?'':data.timeControl} game as {lesson.later.color} to check for this pattern.</p>}
        </div>}
        {items.length>0?<details><summary>Review the game positions</summary>
          <Examples examples={lesson.examples} open={open}/>
        </details>:<Examples examples={lesson.examples} open={open}/>}
        {lessons.length>1&&<label>Other weekly lessons<select value={lesson.id} onChange={e=>select(e.target.value)}>
          {lessons.map(l=><option key={l.id} value={l.id}>{l.title} · {l.games} {l.games===1?'game':'games'}</option>)}
        </select></label>}
      </div>:<div className="weekly-focus">
        {review?.firstError?<><h2>Compare two candidates</h2>
          <p>Before your {review.firstError.grade}, find two moves and check the strongest reply to each. No recurring tactical lesson was verified.</p>
          <button onClick={()=>open(review.gameId,review.firstError!.ply-1)}>Review move {review.firstError.moveNumber} against {review.playerColor==='white'?review.black:review.white}</button>
        </>:<p>No mistakes or blunders flagged in this sample.</p>}
      </div>}
      <small>Pattern check covers up to six priority decisions per game.{limited?' Some positions could not be verified.':''}</small>
    </>}
  </section>;
}

function Examples({examples,open}:{examples:WeeklyExample[];open:(id:string,ply:number)=>void}){
  return <div className="workflow-actions">{examples.map(e=><button key={e.gameId} className="secondary"
    onClick={()=>open(e.gameId,e.ply-1)}>Move {e.moveNumber} vs {e.opponent} · {e.color}
    {e.first?' · first try · '+status[e.first]:!e.itemId?' · review only':''}</button>)}</div>;
}

export function WeeklyPractice({round,finish}:{round:WeeklyRound;finish:()=>void}){
  const {lesson,items}=round;
  const back=round.ongoing?'Back to progress':'Back to weekly report';
  const [index,setIndex]=useState(0);
  const [compare,setCompare]=useState(false);
  const next=()=>{setCompare(false);setIndex(i=>i+1);};
  const nextLabel=index+1<items.length?'Next position':'Finish lesson';
  const [results,setResults]=useState<TrainingAnswerResponse[]>([]);
  const item=items[index];
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{heading.current?.focus({preventScroll:true});heading.current?.scrollIntoView({block:'start'});},[index,compare]);
  const shown=results.filter(r=>r.revealed).length;
  const solved=results.filter(r=>!r.revealed&&r.outcome==='excellent').length;
  return <section className="panel weekly-practice" aria-label={round.ongoing?'Skill practice':'Weekly practice'}>
    <h2 ref={heading} tabIndex={-1}>{item?lesson.title:round.ongoing?'Practice complete':'Weekly practice complete'}</h2>
    {item?<><div className="workflow-actions">
      <strong>Position {index+1} of {items.length} · move {item.moveNumber} vs {item.opponent}</strong>
      <button className="text-button" onClick={finish}>{back}</button>
    </div>
    {compare?<ComparePosition item={item} defence={lesson.id.startsWith('defend:')} next={next} label={nextLabel}/>:
    <TrainingPanel key={item.itemId} refreshToken={0} requestedItemId={item.itemId!}
      weekly={{next:nextLabel,compare:()=>setCompare(true),cue:item.comparison.cue,
        answered:answer=>setResults(previous=>[...previous.slice(0,index),answer])}}
      onCompleted={next}/>}
    </>:<>
      <p role="status">{solved} of {items.length} solved · {shown} answers shown · {items.length-solved-shown} to revisit</p>
      <h3>In your next game</h3><p>{lesson.habit}</p>
      <button onClick={finish}>{back}</button>
    </>}
  </section>;
}

// A teaching comparison, never a second recorded attempt. An unlisted legal
// alternative is not graded by equality with one saved engine line.
function ComparePosition({item,defence,next,label}:{item:WeeklyExample;defence:boolean;next:()=>void;label:string}){
  const {fen,line}=item.comparison;
  const [choice,setChoice]=useState<string|null>(null);
  const [step,setStep]=useState<number|null>(defence?null:1);
  const board=new Chess(fen);
  const moves=step===null?(choice?[choice]:[]):line.slice(0,step);
  const last=moves.map(san=>board.move(san)).at(-1);
  const trying=step===null&&!choice;
  return <div className="trainer-layout">
    <div className="board-column">
      <div className="board-toolbar"><strong>{trying?'Play a different move for '+item.color:step===null?'Your candidate':'Saved Stockfish line'}</strong>
        <span>{last?.san}</span></div>
      <ChessBoard ariaLabel="Compare the decision" fen={board.fen()} orientation={item.color}
        lastMove={last?.lan??null} interactive={trying} onMove={(_,san)=>setChoice(san)}/>
    </div>
    <div className="panel question-card">
      <span className="eyebrow">Study · ungraded</span>
      {trying?<h3>Can you prevent the threat?</h3>:choice&&<p role="status">{choice===line[0]
        ?'Your move matches the saved engine choice.'
        :'You chose '+choice+'. Stockfish preferred '+line[0]+'. Your alternative has not been evaluated here.'}</p>}
      {step===null?<div className="answer-actions">
        {choice&&<button className="secondary" onClick={()=>setChoice(null)}>Try another move</button>}
        <button onClick={()=>setStep(1)}>Show engine line</button>
      </div>:<>
        <p aria-live="polite">{moves.join(' ')||'Before your move'}</p>
        <div className="answer-actions">
          <button className="secondary" disabled={!step} onClick={()=>setStep(step-1)}>Back one move</button>
          <button className="secondary" disabled={step===line.length} onClick={()=>setStep(step+1)}>Next move</button>
        </div>
        {defence&&<button className="text-button" onClick={()=>{setChoice(null);setStep(null);}}>Try again on the board</button>}
      </>}
      <p>{defence?'Which forcing replies are still possible?':'Check how the opponent could respond to your move.'}</p>
      <button onClick={next}>{label}</button>
    </div>
  </div>;
}
