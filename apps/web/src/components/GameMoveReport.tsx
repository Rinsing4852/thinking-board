import { useEffect, useRef, useState } from 'react';
import type { GameCoachingReport, GameMoveGrade, GameQualityMove, GameQualityReport, GameReplayResponse, LearningFocusPlan } from '../../../../packages/contracts/src/api';
import { get, post } from '../api';
import {duration} from './AnalysisActivity';
import { GameAnalysisRequest } from './GameAnalysisRequest';

const grades = { best: 'Best', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };
type Filter = 'all' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';
const filters: Array<{ id: Exclude<Filter,'all'>; label: string }> = [
  { id: 'good', label: 'Good or best' }, { id: 'inaccuracy', label: 'Inaccuracies' },
  { id: 'mistake', label: 'Mistakes' }, { id: 'blunder', label: 'Blunders' },
];
const notation = (move: GameQualityMove) => `${move.moveNumber}${move.color === 'white' ? '.' : '…'}${move.san}`;
const matchesGrade = (move: GameQualityMove, filter: Filter) => filter === 'all' || move.grade === filter || filter === 'good' && move.grade === 'best';

function GameCoaching({ coach, moves, blocked, onInspect, onTrain }: {
  coach: GameCoachingReport; moves: GameQualityMove[]; blocked: boolean;
  onInspect: (ply: number) => void; onTrain?: (itemId: string) => void;
}) {
  const [focusSaved, setFocusSaved] = useState(false), [focusError, setFocusError] = useState('');
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController|null>(null);
  useEffect(() => () => request.current?.abort(), []);
  if (!coach.habit || !coach.decisions.length) return null;
  const { decisions, habit } = coach;
  const earlier = habit.earlier;
  const saveFocus = async () => {
    if (!habit.focusChoice || request.current) return;
    const { previousPlanId, ...choice } = habit.focusChoice;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true); setFocusError('');
    try {
      await post<LearningFocusPlan>('/api/v1/practice/focus/plan',
        { ...choice, action: 'choose_coached', planId: previousPlanId, gameDays: null }, controller.signal);
      if (!controller.signal.aborted) { setFocusSaved(true); window.dispatchEvent(new Event('learning-plan-changed')); }
    } catch (problem) {
      if (!controller.signal.aborted) setFocusError(problem instanceof Error ? problem.message : 'Could not save the focus.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  };
  return <section className="game-coaching" aria-label="Game coach">
    <h3>One habit for your next game</h3>
    <p>{habit.text}</p>
    {!!earlier?.uncheckedGames && <p>{earlier.uncheckedGames} earlier games excluded pending mate verification.</p>}
    {earlier && <p>{earlier.games === 0 ? 'No comparable earlier games available yet.' : earlier.matches === 0
      ? `Seen here. No matching example in ${earlier.games} comparable earlier ${earlier.games === 1 ? 'game' : 'games'}.`
      : <>Also seen in {earlier.matches} of {earlier.games} comparable earlier {earlier.games === 1 ? 'game' : 'games'}.
        {earlier.example && <> <a href={`#games?game=${encodeURIComponent(earlier.example.gameId)}&ply=${earlier.example.ply - 1}`}>See example vs {earlier.example.opponent}</a></>}</>}</p>}
    <div className="workflow-actions">
      {onTrain && habit.practiceItemId && <button className="secondary" disabled={blocked} onClick={() => onTrain(habit.practiceItemId!)}>
        {earlier?.matches ? 'Practise this pattern' : 'Practise this decision'}</button>}
      {habit.focusChoice && !focusSaved && <button className="secondary" disabled={blocked || saving} onClick={() => void saveFocus()}>
        {saving ? 'Saving…' : habit.focusChoice.previousPlanId ? 'Switch learning focus' : 'Save as learning focus'}</button>}
      {(habit.inSavedFocus || focusSaved) && <a href="#today">View your saved focus</a>}
    </div>
    {focusSaved && <p role="status">Learning focus saved.</p>}
    {focusError && <p role="alert">{focusError}</p>}
    <details><summary>{decisions.length === 1 ? 'Review the key decision' : `Review ${decisions.length} key decisions`}</summary>
      <ol className="game-coaching-decisions">{decisions.map(decision => {
        const move = moves.find(candidate => candidate.ply === decision.ply);
        if (!move) return null;
        const repeats = decision.repeatedAt.flatMap(ply => {
          const repeated = moves.find(candidate => candidate.ply === ply);
          return repeated ? [notation(repeated)] : [];
        });
        return <li key={decision.ply}>
          <h4>{notation(move)} · {decision.lesson}</h4>
          <p>{decision.cue}</p>
          <p><small>{decision.lineKind === 'reply' ? 'Stockfish’s reply and continuation' : 'Stockfish’s alternative'} · {decision.line.join(' ')}</small></p>
          {repeats.length > 0 && <p><small>The same chance was available when you played {repeats.join(', ')}.</small></p>}
          <button className="secondary" disabled={blocked} onClick={() => onInspect(move.ply - 1)} aria-label={`Review ${notation(move)} on the board`}>Review on board</button>
        </li>;
      })}</ol>
      {earlier && earlier.games > 0 && <small>Earlier games match this source, colour, time control and analysis settings.</small>}
    </details>
  </section>;
}

export function useGameReport(gameId:string,refreshToken:number,enabled:boolean) {
  const [report, setReport] = useState<GameQualityReport | null | undefined>();
  const [error, setError] = useState(''), [retry, setRetry] = useState(0);
  useEffect(() => {
    if(!enabled)return;
    const controller = new AbortController();
    setError('');
    void get<GameQualityReport | null>(`/api/v1/games/${gameId}/quality`, controller.signal)
      .then(result => { if (!controller.signal.aborted) setReport(result); })
      .catch(problem => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, [gameId, refreshToken, retry, enabled]);

  return {report,error,setRetry};
}

export function GameMoveReport({ gameId, quality, analysisSummary, blocked, onInspect, onTrain }: {
  gameId: string; quality:ReturnType<typeof useGameReport>; analysisSummary: GameReplayResponse['analysisSummary']; blocked: boolean;
  onInspect: (ply: number, preferEngine?: boolean) => void; onTrain?: (itemId: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const list = useRef<HTMLDetailsElement>(null);
  const {report,error,setRetry}=quality;
  const own = report?.[report.playerColor];
  const ownMoves = report?.moves.filter(move => move.color === report.playerColor) ?? [];
  const firstError = ownMoves.find(move => move.grade === 'mistake' || move.grade === 'blunder');
  const firstBlunder = ownMoves.find(move => move.grade === 'blunder');
  const firstReviewMove = firstError ?? ownMoves.find(move => move.grade === 'inaccuracy');
  const departure = report?.opening?.departure;
  const outside = departure ? ownMoves.find(move => move.ply >= departure.ply) : null;
  const costliest = ownMoves.reduce<GameQualityMove | null>((worst, move) => !worst || move.chanceLoss > worst.chanceLoss ? move : worst, null);
  const combinedLoss = ownMoves.reduce((loss, move) => loss + move.chanceLoss, 0);
  const leastAccurate = costliest && costliest.chanceLoss >= 5 ? costliest : null;
  const lossContext = leastAccurate && (leastAccurate.chanceLoss * 2 > combinedLoss
    ? `${notation(leastAccurate)} accounted for most of the combined drops in the engine estimate.`
    : `${notation(leastAccurate)} was the biggest individual drop, with losses spread across several moves.`);

  function showGrade(grade: Filter) {
    setFilter(grade);
    if (!list.current) return;
    list.current.open = true;
    list.current.querySelector('summary')?.focus();
  }

  return <section className="game-quality-report" tabIndex={-1} aria-label="Game move-quality report">
    {error && <p role="alert">{error} <button className="secondary" onClick={() => setRetry(value => value + 1)}>Retry move report</button></p>}
    {report === undefined && !error && <p role="status">Loading saved analysis…</p>}
    {report===null && analysisSummary && <section aria-label="Latest analysis summary">
      <p>Assessed {analysisSummary.analysedMoves} of your {analysisSummary.totalMoves} moves. The full move-quality report is unavailable.</p>
    </section>}
    {report === null && <>
      <p>{analysisSummary ? 'Analyse this game to get a complete scorecard.' : 'No analysis yet.'}</p>
      <GameAnalysisRequest gameId={gameId} hasReport={false}/>
    </>}
    {report && own && <>
      <section aria-label="Latest analysis summary" className="game-scorecard">
        <div className="game-score-heading"><strong>{own.accuracy === null ? '—' : `${own.accuracy.toFixed(1)}%`}</strong> <span>Engine accuracy</span>
          <small>Assessed {own.moves} of your {own.moves} moves</small></div>
        <div className="quality-summary" aria-label="Move grades">{filters.map(({ id, label }) => {
          const count = own.counts[id] + (id === 'good' ? own.counts.best : 0);
          return <button key={id} className={`secondary grade-${id}`} disabled={!count || blocked} onClick={() => showGrade(id)}>
            <strong>{count}</strong><span>{label}</span>
          </button>;
        })}</div>
        {firstError ? <p>First serious error: <button className="text-button" disabled={blocked} onClick={() => onInspect(firstError.ply - 1)}>{notation(firstError)} · {grades[firstError.grade]}</button>
          {firstBlunder && firstBlunder !== firstError && <> · First blunder: <button className="text-button" disabled={blocked} onClick={() => onInspect(firstBlunder.ply - 1)}>{notation(firstBlunder)}</button></>}</p>
          : <p>{own.moves > 0 ? 'No mistakes or blunders in this report.' : 'You made no moves in this game.'}</p>}

        {report.coach === null && <p role="status">Showing the previous complete scorecard. The latest analysis has no complete coaching report.</p>}
      </section>
      {firstReviewMove && !report.coach?.decisions.length && <button disabled={blocked} onClick={() => onInspect(firstReviewMove.ply - 1)}>Review latest analysis</button>}
      {report.coach && <GameCoaching coach={report.coach} moves={ownMoves} blocked={blocked} onInspect={onInspect} {...(onTrain ? { onTrain } : {})}/>}
      {outside && <p className="quality-opening-context">{departure?.moverColor === report.playerColor ? 'First move outside preparation' : 'Your move after preparation ended'}: <strong>{notation(outside)} · {grades[outside.grade]}</strong>.
        {' '}<button className="text-button" disabled={blocked} onClick={() => onInspect(departure!.ply - 1, false)}>Review opening</button></p>}
      <details ref={list} className="game-report-disclosure"><summary>Move grades and positions</summary>
        <label>Show moves <select value={filter} onChange={event => setFilter(event.target.value as Filter)}>
          <option value="all">All</option>{filters.map(({id,label})=><option key={id} value={id}>{label}</option>)}
        </select></label>
        <div className="quality-moves">{ownMoves.filter(move => matchesGrade(move, filter)).map(move => <button className={`secondary quality-move grade-${move.grade}`} key={move.ply} disabled={blocked} onClick={() => onInspect(move.ply - 1)}>
          <span><strong>{notation(move)}</strong> · {grades[move.grade]}</span>
          <small>{move.chanceLoss.toFixed(1)} percentage-point loss · Engine choice: {move.bestSan}</small>
          {move.verification && <small>Extra engine check{move.verification.initialGrade !== move.grade ? ' · grade updated after checking' : ''}</small>}
        </button>)}</div>
      </details>
      <details><summary>Engine chart and settings</summary>
        {lossContext && <p>{lossContext}</p>}
        <svg className="quality-chart" viewBox="0 0 600 100" role="img" aria-label="Position balance through the game, White’s perspective">
          <line x1="0" y1="50" x2="600" y2="50" stroke="currentColor" opacity=".3"/>
          <polyline fill="none" stroke="currentColor" strokeWidth="2" points={report.moves.map((move, index) => `${report.moves.length > 1 ? index * 600 / (report.moves.length - 1) : 0},${100 - (move.color === 'white' ? move.chancesAfter : 100 - move.chancesAfter)}`).join(' ')}/>
        </svg>
        <small>Engine estimate · + White · − Black</small>
        <p>Opponent: {Object.entries(report[report.playerColor === 'white' ? 'black' : 'white'].counts).map(([grade,count])=>`${grades[grade as GameMoveGrade]}: ${count}`).join(' · ')}</p>
        <p>Inaccuracy, mistake and blunder start at 5, 10 and 20 percentage points lost in the engine estimate. Mate outcomes are assessed separately. Accuracy uses {report.ruleVersion === 'chances-v1' ? 'the average of your move accuracies' : 'an average that gives low-accuracy moves and volatile positions more influence'}.</p>
        <p>{report.engine} · depth {report.depth} · method {report.ruleVersion} · analysed {new Date(report.analyzedAt).toLocaleString()}{report.durationMs!=null&&' · took '+duration(report.durationMs)}</p>
        <GameAnalysisRequest gameId={gameId} hasReport/>
      </details>
    </>}
  </section>;
}
