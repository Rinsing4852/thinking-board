import { useEffect, useRef, useState } from "react";
import { Chess } from "chess.js";

import type {
  BlunderCheckExercise,
  EmptyTrainingResponse,
  NextTrainingResponse,
  ResponseCategory,
  TrainingAnswerResponse,
} from "../../../../packages/contracts/src/api";
import { post } from "../api";
import { categoryLabel, formatMoveLabel, RESPONSE_CATEGORIES } from "../training-language";
import { ChessBoard } from "./ChessBoard";
import { TrainingEmptyState } from "./TrainingEmptyState";
import { ExerciseLoadState } from "./ExerciseLoadState";

interface TrainingPanelProps {
  refreshToken: number;
  gameDays?: number | null;
  requestedItemId?: string | undefined;
  sessionId?: string | undefined;
  onCompleted: () => void;
  weekly?:{next:string;compare:()=>void;cue:string;answered:(result:TrainingAnswerResponse)=>void};
}

export function TrainingPanel({ weekly, refreshToken, requestedItemId, sessionId, onCompleted, gameDays = null }: TrainingPanelProps) {
  const [exercise, setExercise] = useState<BlunderCheckExercise | null>(null);
  const [empty, setEmpty] = useState<EmptyTrainingResponse | null>(null);
  const [displayFen, setDisplayFen] = useState("");
  const [phase, setPhase] = useState<"ready" | "answer" | "feedback">("ready");
  const [boardOrientation, setBoardOrientation] = useState<"white" | "black">("white");
  const [displayMove, setDisplayMove] = useState<string | null>(null);
  const [category, setCategory] = useState<ResponseCategory | null>(null);
  const [move, setMove] = useState<{ uci: string; san: string } | null>(null);
  const [feedback, setFeedback] = useState<TrainingAnswerResponse | null>(null);
  const [error, setError] = useState("");

  const [busy,setBusy]=useState(false);
  const [retryReveal,setRetryReveal]=useState(false);
  const loadVersion = useRef(0);
  const loadNext = async (pool = "due"): Promise<void> => {
    const version = ++loadVersion.current;
    setBusy(false);setRetryReveal(false);setExercise(null); setEmpty(null);
    setError("");
    setFeedback(null);
    setCategory(null);
    setMove(null);
    try {
      const result = await post<NextTrainingResponse>("/api/v1/training/next", { pool: requestedItemId ? "early" : pool, itemId: requestedItemId, gameDays });
      if (version !== loadVersion.current) return;
      if (result.kind === "empty") {
        setExercise(null);
        setEmpty(result);
        return;
      }
      setEmpty(null);
      setExercise(result);
      setDisplayFen(result.fenBefore);
      setDisplayMove(null);
      setBoardOrientation(result.playerColor);
      setPhase("ready");
    } catch (loadError) {
      if (version !== loadVersion.current) return;
      setError(loadError instanceof Error ? loadError.message : "Could not load exercise");
    }
  };

  useEffect(() => {
    void loadNext();
    return () => { loadVersion.current++; };
  }, [refreshToken, requestedItemId, gameDays]);

  const missed = exercise?.exerciseKind === "missed_opportunity";
  const answerFen = exercise ? missed ? exercise.fenBefore : exercise.fenAfterCandidate : "";
  const playCandidate = async (): Promise<void> => {
    if (!exercise||busy) return;
    const version=loadVersion.current;setBusy(true);setError("");
    try {
      const started = await post<{ attemptId: string }>(`/api/v1/training/items/${exercise.itemId}/start`, { sessionId });
      if(version!==loadVersion.current)return;
      setExercise({ ...exercise, attemptId: started.attemptId });
      setDisplayFen(exercise.exerciseKind === "missed_opportunity" ? exercise.fenBefore : exercise.fenAfterCandidate);
      setDisplayMove(exercise.exerciseKind === "missed_opportunity" ? null : exercise.candidateMoveUci);
      setPhase("answer");
    } catch (startError) {
      if(version===loadVersion.current)setError(startError instanceof Error ? startError.message : "Could not start exercise");
    } finally {if(version===loadVersion.current)setBusy(false);}
  };

  const previewReply = (uci: string, san: string): void => {
    if (!exercise) return;
    const board = new Chess(answerFen);
    const applied = board.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci.length === 5 ? { promotion: uci.slice(4, 5) } : {}),
    });
    if (!applied) return;
    setMove({ uci, san });
    setDisplayFen(board.fen());
    setDisplayMove(uci);
  };

  const changeReply = (): void => {
    if (!exercise) return;
    setMove(null);
    setDisplayFen(exercise.exerciseKind === "missed_opportunity" ? exercise.fenBefore : exercise.fenAfterCandidate);
    setDisplayMove(exercise.exerciseKind === "missed_opportunity" ? null : exercise.candidateMoveUci);
  };

  const showFeedback = (result: TrainingAnswerResponse): void => {
    setFeedback(result);
    weekly?.answered(result);
    setPhase("feedback");
    window.dispatchEvent(new Event("training-completed"));
    const answer = result.acceptableMoves[0];
    if (!exercise || !answer) return;
    const board = new Chess(answerFen);
    const applied = board.move({
      from: answer.moveUci.slice(0, 2),
      to: answer.moveUci.slice(2, 4),
      ...(answer.moveUci.length === 5 ? { promotion: answer.moveUci.slice(4, 5) } : {}),
    });
    if (!applied) return;
    setDisplayFen(board.fen());
    setDisplayMove(answer.moveUci);
  };

  const submit = async (): Promise<void> => {
    if (!exercise?.attemptId || !category || !move || busy || retryReveal) return;
    const version=loadVersion.current;setBusy(true);setError("");
    try {
      const result = await post<TrainingAnswerResponse>(
        `/api/v1/training/attempts/${exercise.attemptId}/answer`,
        { category, moveUci: move.uci },
      );
      if(version===loadVersion.current)showFeedback(result);
    } catch (submitError) {
      if(version===loadVersion.current)setError(submitError instanceof Error ? submitError.message : "Could not submit answer");
    } finally {if(version===loadVersion.current)setBusy(false);}
  };

  const reveal = async (): Promise<void> => {
    if (!exercise?.attemptId||busy) return;
    const version=loadVersion.current;setBusy(true);setError("");
    try {
      const result=await post<TrainingAnswerResponse>(`/api/v1/training/attempts/${exercise.attemptId}/reveal`);
      if(version===loadVersion.current)showFeedback({...result,revealed:true});
    } catch {
      if(version===loadVersion.current){setRetryReveal(true);setError("Could not confirm the answer. Retry to recover this exercise.");}
    } finally {if(version===loadVersion.current)setBusy(false);}
  };

  return (
    <section className="training-section" id="training">
      {!weekly&&<div className="training-copy">
        <span className="eyebrow">Highest priority drill</span>
        <h2>Blunder Check</h2>

      </div>}

      {weekly&&empty&&<p role="status">This exercise is no longer available. Return to the report to refresh your lesson.</p>}
      {!weekly&&empty && <TrainingEmptyState gameDays={gameDays}
        empty={empty}
        onChoosePool={(pool) => void loadNext(pool)}
        noItemsHelp="Analyse an imported game to find missed winning opportunities and moves that allowed a concrete punishment."
      />}

      {!exercise && !empty && <ExerciseLoadState error={error} onRetry={() => void loadNext()} />}
      {exercise && (
        <div className="trainer-layout">
          <div className="board-column">
            {!weekly&&<div className="candidate-banner">
              <div>
                <span>{missed ? "Find your missed opportunity" : phase === "ready" ? "Position before your move" : phase === "answer" ? "Position after your move" : "Opponent’s punishment"}</span>
                <small>You play {exercise.playerColor}.</small>
              </div>
              <strong>{phase === "feedback" && feedback
                ? feedback.acceptableMoves[0]?.moveSan
                : formatMoveLabel(exercise.moveNumber, exercise.playerColor, exercise.candidateMoveSan)}</strong>
            </div>}
            <div className="board-toolbar">
              <span>{phase === "ready" ? weekly?`You played ${exercise.candidateMoveSan} as ${exercise.playerColor}`:"Your move has not been shown yet" : phase === "answer" ? `${missed ? exercise.playerColor : exercise.playerColor === "white" ? "Black" : "White"} to move` : "Engine move shown on board"}</span>
              <button className="text-button" onClick={() => setBoardOrientation(boardOrientation === "white" ? "black" : "white")}>Flip board</button>
            </div>
            <ChessBoard
              fen={displayFen}
              orientation={boardOrientation}
              interactive={phase === "answer" && !move && !busy && !retryReveal}
              lastMove={displayMove}
              onMove={previewReply}
            />
          </div>

          <div className="panel question-card">
            {!weekly&&<span className="step-number">03</span>}
            {weekly?<span className="eyebrow">{phase==='ready'?'See · What changed?':phase==='answer'?'Candidates · Check the reply':'Take this into your next game'}</span>:<span className="eyebrow">{phase === "ready" ? "YOUR MOVE" : phase === "feedback" ? "REVIEW" : "CHECK"}</span>}
            {phase === "ready" && (
              <div className="ready-step">
                {!weekly&&<h3>You played {formatMoveLabel(exercise.moveNumber, exercise.playerColor, exercise.candidateMoveSan)}</h3>}
                {weekly?<p>{missed?'Scan for checks and captures before looking at the reply.':'What could your move leave exposed?'}</p>:<p className="instruction">
                  You were playing <strong>{exercise.playerColor}</strong>. {missed ? "Look for the winning move you missed before playing your game move." : "First study the position before your move, then show the move you actually made."}
                </p>}
                <button disabled={busy} onClick={() => void playCandidate()}>{missed ? "Find my missed opportunity" : "Play my move on the board"}</button>
              </div>
            )}
            {phase === "answer" && !feedback && (
              <>
                <h3>{exercise.prompt}</h3>
                <p className="move-context">
                  {missed ? <>Instead of {exercise.candidateMoveSan}, find your stronger move. You are {exercise.playerColor}.</> : <>You just played <strong>{exercise.candidateMoveSan}</strong>. It is now <strong>{exercise.playerColor === "white" ? "Black" : "White"} to move</strong>.</>}
                </p>
                <p className="instruction">{missed ? "Choose a type, then play your winning move." : "Choose the danger, then play the opponent’s reply."}</p>
                <div className="category-grid">
                  {RESPONSE_CATEGORIES.map((option) => (
                    <button
                      key={option.value}
                      className={category === option.value ? "category active" : "category"}
                      onClick={() => setCategory(option.value)}
                    >
                      <span>{option.symbol}</span>
                      {option.label}
                    </button>
                  ))}
                </div>
                {category && <p className="term-help">{missed ? "Classify your own move: check, capture, or threat." : RESPONSE_CATEGORIES.find((option) => option.value === category)?.description}</p>}
                <div className="selected-answer">
                  {move ? <>Your selected reply: <strong>{move.san}</strong> <button className="inline-link" onClick={changeReply}>Change</button></> : missed ? "Select your piece, then its destination square." : "Select the opponent’s piece, then select its destination square."}
                </div>
                <div className="answer-actions">
                  <button disabled={!category || !move || busy || retryReveal} onClick={() => void submit()}>Check my answer</button>
                  <button className="text-button" disabled={busy} onClick={() => void reveal()}>{retryReveal?"Retry show answer":"Show answer"}</button>
                </div>
              </>
            )}

            {feedback && (
              <div className={`feedback ${feedback.outcome}`} role="status">
                <span className="feedback-label">{feedback.revealed?"Answer shown":feedback.outcome === "excellent" ? "Seen" : feedback.outcome === "partial" ? "Partly seen" : "Missed"}</span>
                <h3>{feedback.revealed?(missed?"The winning move":"The opponent’s reply"):feedback.outcome === "excellent"
                  ? missed ? "You found the missed opportunity" : "You caught the danger"
                  : feedback.categoryCorrect
                    ? "Right danger, wrong reply"
                    : feedback.moveCorrect
                      ? "Right reply, wrong label"
                      : "This was the danger to find"}</h3>
                {!feedback.revealed && category && move && <p className="answer-comparison">
                  You chose <strong>{categoryLabel(category)}</strong> and played <strong>{move.san}</strong>.
                  {!feedback.categoryCorrect && <> The reply is a <strong>{categoryLabel(feedback.acceptableMoves[0]?.categories[0] ?? "threat")}</strong>.</>}
                </p>}
                {!weekly&&<p className="failure-summary">
                  {missed ? <>You played <strong>{exercise.candidateMoveSan}</strong>. You could have played <strong>{feedback.acceptableMoves.map(answer => answer.moveSan).join(" or ")}</strong>.</> : <>Your move <strong>{exercise.candidateMoveSan}</strong> allowed <strong>{feedback.acceptableMoves.map(answer => answer.moveSan).join(" or ")}</strong> immediately.</>}
                </p>}
                {weekly&&<><p>{weekly.cue}</p>
                  <button className="secondary" onClick={weekly.compare}>{missed?'Play through the winning line':'Try a different move'}</button></>}
                {!weekly&&feedback.lesson&&<section className="game-decision-lesson" aria-label="Lesson from this exercise"><h4>What to look for next time</h4><p><strong>Warning sign:</strong> {feedback.lesson.warning}</p><p><strong>Checking habit:</strong> {feedback.lesson.habit}</p></section>}
                {weekly?<details><summary>Why this works</summary><p>{feedback.explanation}</p>{feedback.lesson&&<p>{feedback.lesson.habit}</p>}</details>:<p>{feedback.explanation}</p>}
                {!weekly&&<p className="board-result-note">{missed ? "The board shows your missed winning move." : "The board shows the opponent’s reply."}</p>}
                {!feedback.lesson&&<div className="checklist-feedback">
                  <span>Habit to practise: Blunder check</span>
                  <p>{feedback.checklistPoint}</p>
                </div>}
                <button onClick={() => sessionId || weekly ? onCompleted() : void loadNext()}>{weekly?.next??(sessionId ? "Continue session" : "Next exercise")}</button>
              </div>
            )}
            {error && <p className="error" role="alert">{error}</p>}
          </div>
        </div>
      )}
    </section>
  );
}
