import {openedCheck,conciseExplanation,tacticalLesson} from '../../../../packages/contracts/src/tactical-lessons.js';
import {tacticalMotif} from '../games/game-tactical-evidence.js';
import {tacticalPunishment} from '../analysis/tactical-punishment.js';
import { Chess } from "chess.js";

import type {
  BlunderCheckExercise,
  EmptyTrainingResponse,
  NextTrainingResponse,
  NextWhatChangedResponse,
  ResponseCategory,
  TrainingAnswerResponse,
  WhatChangedAnswerResponse,
  WhatChangedCategory,
  WhatChangedExercise,
} from "../../../../packages/contracts/src/api.js";
import type { SqliteDatabase } from "../db/database.js";
import { now } from "../lib/ids.js";
import { activeProfileId } from "./profile.js";
import { recordReview } from "./review-scheduler.js";
import { newPracticeScope, practiceScope } from "./practice-scope.js";

interface ExerciseRow {
  item_id: string;
  fen_before: string;
  fen_after: string;
  candidate_move_uci: string;
  candidate_move_san: string;
  player_color: "white" | "black";
  move_number: number;
  exercise_kind?: "safety" | "missed_opportunity";
}

interface AttemptRow {
  fen_before:string;
  evidence_json:string;
  id: string;
  item_id: string;
  started_at: string | null;
  answered_at: string | null;
  fen_after: string;
  explanation: string;
}

function lessonForAttempt(attempt:AttemptRow) {
 try {
  const evidence=JSON.parse(attempt.evidence_json);
  if(evidence.detector!=='tactical-punishment-v4'||!Array.isArray(evidence.proof?.pvUci))return undefined;
  const root=evidence.proof.pvUci[0],pv=JSON.stringify(evidence.proof.pvUci);
  // A mate distance is used only when the saved proof actually records a mate.
  const mate=evidence.proof.kind==='forced_mate'?(new Chess(attempt.fen_after).turn()==='w'?1:-1)*evidence.proof.mateIn:null;
  const proof=tacticalPunishment(attempt.fen_before,attempt.fen_after,root,pv,mate);
  if(!proof)return undefined;
  const defending=evidence.exerciseKind!=='missed_opportunity';
  const lesson=tacticalLesson(tacticalMotif(attempt.fen_after,{uci:root,mate,pv},proof),defending);
  const cue=defending&&openedCheck(attempt.fen_before,attempt.fen_after,root);
  return lesson&&cue?{...lesson,warning:cue}:lesson??undefined;
 } catch {return undefined;}
}

interface ResponseRow {
  move_uci: string;
  move_san: string;
  categories_json: string;
}

interface WhatChangedRow {
  item_id: string;
  fen_before: string;
  fen_after: string;
  opponent_move_uci: string;
  opponent_move_san: string;
  player_color: "white" | "black";
  move_number: number;
  exercise_kind?: "safety" | "missed_opportunity";
}

interface WhatChangedAttemptRow {
  id: string;
  item_id: string;
  started_at: string | null;
  answered_at: string | null;
  answer_category: WhatChangedCategory;
  evidence_json: string;
  answer_squares_json: string;
  explanation: string;
}

function moveFromUci(uci: string): { from: string; to: string; promotion?: string } {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error("Move must be in UCI form");
  return {
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    ...(uci.length === 5 ? { promotion: uci.slice(4, 5) } : {}),
  };
}

export class TrainingService {
  constructor(private readonly db: SqliteDatabase,private readonly onReviewed?:(attemptId:string)=>void) {}

  next(pool: string, itemId?: string, gameDays: number | null = null): NextTrainingResponse {
    const profileId = activeProfileId(this.db);
    if (!profileId) return this.emptyResponse("blunder_check", gameDays);
    const where = pool === "due"
      ? "AND rs.due_at <= ?"
      : pool === "mastered"
        ? "AND rs.mastery_level >= 4"
        : "";
    const order = pool === "random" ? "ORDER BY RANDOM()" : "ORDER BY rs.due_at, ti.created_at";
    const scope = itemId ? practiceScope() : newPracticeScope(this.db, gameDays);
    const params = [...scope.params, profileId, ...(itemId ? [itemId] : []), ...(pool === "due" ? [now()] : [])];
    const itemWhere = itemId ? "AND ti.id = ?" : "";
    const row = this.db.prepare(`
      SELECT ti.id AS item_id, before_pos.fen AS fen_before,
             after_pos.fen AS fen_after, bci.candidate_move_uci,
             bci.candidate_move_san, g.player_color, m.move_number,
             json_extract(bci.evidence_json,'$.exerciseKind') AS exercise_kind
      FROM training_items ti
      JOIN blunder_check_items bci ON bci.item_id = ti.id
      JOIN positions before_pos ON before_pos.id = bci.before_position_id
      JOIN positions after_pos ON after_pos.id = bci.after_candidate_position_id
      JOIN games g ON g.id = ti.game_id
      JOIN moves m ON m.id = ti.source_move_id
      JOIN review_states rs ON rs.item_id = ti.id
      WHERE ti.active = 1 ${scope.sql} AND ti.profile_id = ? ${itemWhere} ${where}
      ${order}
      LIMIT 1
    `).get(...params) as ExerciseRow | undefined;

    if (!row) return this.emptyResponse("blunder_check", gameDays);
    return this.createExercise(row);
  }

  nextWhatChanged(pool: string, itemId?: string, gameDays: number | null = null): NextWhatChangedResponse {
    const profileId = activeProfileId(this.db);
    if (!profileId) return this.emptyResponse("what_changed", gameDays);
    const where = pool === "due"
      ? "AND rs.due_at <= ?"
      : pool === "mastered"
        ? "AND rs.mastery_level >= 4"
        : "";
    const order = pool === "random" ? "ORDER BY RANDOM()" : "ORDER BY rs.due_at, ti.created_at";
    const scope = itemId ? practiceScope() : newPracticeScope(this.db, gameDays);
    const params = [...scope.params, profileId, ...(itemId ? [itemId] : []), ...(pool === "due" ? [now()] : [])];
    const itemWhere = itemId ? "AND ti.id = ?" : "";
    const row = this.db.prepare(`
      SELECT ti.id AS item_id, before_position.fen AS fen_before,
             after_position.fen AS fen_after, wci.opponent_move_uci,
             wci.opponent_move_san, g.player_color, opponent_move.move_number
      FROM training_items ti
      JOIN what_changed_items wci ON wci.item_id = ti.id
      JOIN positions before_position ON before_position.id = wci.before_opponent_position_id
      JOIN positions after_position ON after_position.id = wci.after_opponent_position_id
      JOIN games g ON g.id = ti.game_id
      JOIN moves m ON m.id = ti.source_move_id
      JOIN moves opponent_move ON opponent_move.id = wci.opponent_move_id
      JOIN review_states rs ON rs.item_id = ti.id
      WHERE ti.active = 1 ${scope.sql} AND ti.mode = 'what_changed' AND ti.profile_id = ? ${itemWhere} ${where}
      ${order}
      LIMIT 1
    `).get(...params) as WhatChangedRow | undefined;
    if (!row) return this.emptyResponse("what_changed", gameDays);
    return this.createWhatChangedExercise(row);
  }

  private createExercise(row: ExerciseRow): BlunderCheckExercise {
    const response: BlunderCheckExercise = {
      kind: "exercise",
      attemptId: null,
      itemId: row.item_id,
      mode: "blunder_check",
      exerciseKind: row.exercise_kind ?? "safety",
      fenBefore: row.fen_before,
      fenAfterCandidate: row.fen_after,
      candidateMoveUci: row.candidate_move_uci,
      candidateMoveSan: row.candidate_move_san,
      playerColor: row.player_color,
      moveNumber: row.move_number,
      prompt: row.exercise_kind === "missed_opportunity" ? "What winning capture or forcing move did you miss?" : "Before making this move, what can the opponent do immediately?",
    };
    return response;
  }

  private createWhatChangedExercise(row: WhatChangedRow): WhatChangedExercise {
    return {
      kind: "exercise",
      attemptId: null,
      itemId: row.item_id,
      mode: "what_changed",
      fenBeforeOpponent: row.fen_before,
      fenAfterOpponent: row.fen_after,
      opponentMoveUci: row.opponent_move_uci,
      opponentMoveSan: row.opponent_move_san,
      playerColor: row.player_color,
      moveNumber: row.move_number,
      prompt: "What did their move change, or leave available to capture?",
    };
  }

  answer(attemptId: string, category: ResponseCategory, moveUci: string): TrainingAnswerResponse {
    if (!(["check", "capture", "threat"] as string[]).includes(category)) {
      throw new Error("Choose check, capture, or threat");
    }
    const attempt = this.db.prepare(`
      SELECT ta.id, ta.item_id, ta.started_at, ta.answered_at,
             CASE WHEN json_extract(bci.evidence_json,'$.exerciseKind')='missed_opportunity' THEN before_pos.fen ELSE p.fen END AS fen_after, before_pos.fen AS fen_before, bci.evidence_json, bci.explanation
      FROM training_attempts ta
      JOIN blunder_check_items bci ON bci.item_id = ta.item_id
      JOIN training_items ti ON ti.id = ta.item_id AND ti.active = 1
      JOIN positions p ON p.id = bci.after_candidate_position_id
      JOIN positions before_pos ON before_pos.id=bci.before_position_id
      WHERE ta.id = ? AND ta.abandoned_at IS NULL AND ti.profile_id = ?
    `).get(attemptId, activeProfileId(this.db)) as AttemptRow | undefined;
    if (!attempt) throw new Error("Attempt not found");
    if (attempt.answered_at) throw new Error("Attempt has already been answered");

    const responses = this.db.prepare(`
      SELECT move_uci, move_san, categories_json
      FROM acceptable_responses WHERE item_id = ? ORDER BY engine_rank
    `).all(attempt.item_id) as ResponseRow[];
    const acceptable = responses.map((response) => ({
      moveUci: response.move_uci,
      moveSan: response.move_san,
      categories: JSON.parse(response.categories_json) as ResponseCategory[],
    }));
    const matching = acceptable.find((response) => response.moveUci === moveUci);
    const moveCorrect = Boolean(matching);
    const categoryCorrect = matching
      ? matching.categories.includes(category)
      : acceptable.some((response) => response.categories.includes(category));
    const score = (moveCorrect ? 0.6 : 0) + (categoryCorrect ? 0.4 : 0);
    const outcome = score === 1 ? "excellent" : score > 0 ? "partial" : "incorrect";

    let playedMoveSan: string | null = null;
    try {
      const board = new Chess(attempt.fen_after);
      playedMoveSan = board.move(moveFromUci(moveUci))?.san ?? null;
    } catch {
      playedMoveSan = null;
    }
    const answeredAt = now();
    const startedAt = attempt.started_at ?? answeredAt;
    const duration = Math.max(0, Date.parse(answeredAt) - Date.parse(startedAt));
    const lesson=lessonForAttempt(attempt);
    const feedback = {
      ...(lesson?{lesson}:{}),
      acceptableMoves: acceptable,
      explanation: conciseExplanation(attempt.explanation),
      checklistPoint: "Check both sides: what can I win now, and what can they take after my move?",
    };

    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE training_attempts
        SET started_at = ?, answered_at = ?, duration_ms = ?, category_answer = ?,
            move_answer_uci = ?, category_correct = ?, move_correct = ?, score = ?,
            outcome = ?, feedback_json = ?
        WHERE id = ?
      `).run(
        startedAt, answeredAt, duration, category, moveUci,
        categoryCorrect ? 1 : 0, moveCorrect ? 1 : 0, score, outcome,
        JSON.stringify(feedback), attemptId,
      );
      recordReview(this.db, attempt.item_id, outcome === "excellent", duration, outcome, answeredAt);
      this.onReviewed?.(attemptId);
    })();

    return {
      outcome,
      score,
      categoryCorrect,
      moveCorrect,
      playedMoveSan,
      ...feedback,
    };
  }

  reveal(attemptId: string): TrainingAnswerResponse {
    const attempt = this.db.prepare(`
      SELECT ta.id, ta.item_id, ta.started_at, ta.answered_at, ta.outcome, ta.feedback_json,
             CASE WHEN json_extract(bci.evidence_json,'$.exerciseKind')='missed_opportunity' THEN before_pos.fen ELSE p.fen END AS fen_after, before_pos.fen AS fen_before, bci.evidence_json, bci.explanation
      FROM training_attempts ta
      JOIN blunder_check_items bci ON bci.item_id = ta.item_id
      JOIN training_items ti ON ti.id = ta.item_id AND ti.active = 1
      JOIN positions p ON p.id = bci.after_candidate_position_id
      JOIN positions before_pos ON before_pos.id=bci.before_position_id
      WHERE ta.id = ? AND ta.abandoned_at IS NULL AND ti.profile_id = ?
    `).get(attemptId, activeProfileId(this.db)) as (AttemptRow & {outcome:string;feedback_json:string}) | undefined;
    // Replaying a lost response returns exactly the saved feedback and never schedules twice.
    if (attempt?.answered_at && attempt.outcome==='revealed') {
      const saved=JSON.parse(attempt.feedback_json) as Partial<TrainingAnswerResponse>;
      if(saved.revealed)return saved as TrainingAnswerResponse;
    }
    if (!attempt || attempt.answered_at) throw new Error("Attempt not found or already completed");
    const responses = this.db.prepare(`
      SELECT move_uci, move_san, categories_json
      FROM acceptable_responses WHERE item_id = ? ORDER BY engine_rank
    `).all(attempt.item_id) as ResponseRow[];
    const acceptableMoves = responses.map((response) => ({
      moveUci: response.move_uci,
      moveSan: response.move_san,
      categories: JSON.parse(response.categories_json) as ResponseCategory[],
    }));
    const answeredAt = now();
    const duration = attempt.started_at
      ? Math.max(0, Date.parse(answeredAt) - Date.parse(attempt.started_at))
      : 0;
    const lesson=lessonForAttempt(attempt);
    const feedback:TrainingAnswerResponse = {
      revealed:true,
      ...(lesson?{lesson}:{}),
      outcome: "incorrect",
      score: 0,
      categoryCorrect: false,
      moveCorrect: false,
      playedMoveSan: null,
      acceptableMoves,
      explanation: conciseExplanation(attempt.explanation),
      checklistPoint: "Check both sides: what can I win now, and what can they take after my move?",
    };
    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE training_attempts SET answered_at = ?, duration_ms = ?, score = 0,
          outcome = 'revealed', feedback_json = ? WHERE id = ?
      `).run(answeredAt, duration, JSON.stringify(feedback), attemptId);
      recordReview(this.db, attempt.item_id, false, duration, "revealed", answeredAt);
      this.onReviewed?.(attemptId);
    })();
    return feedback;
  }

  answerWhatChanged(
    attemptId: string,
    category: WhatChangedCategory,
    square: string,
  ): WhatChangedAnswerResponse {
    const validCategories: WhatChangedCategory[] = [
      "available_capture", "attacked_piece", "undefended_piece", "opened_line", "closed_line",
      "removed_defender", "created_threat", "king_safety", "nothing_urgent",
    ];
    if (!validCategories.includes(category)) throw new Error("Choose what changed");
    if (square && !/^[a-h][1-8]$/.test(square)) throw new Error("Choose a board square");
    const attempt = this.whatChangedAttempt(attemptId);
    const correctSquares = JSON.parse(attempt.answer_squares_json) as string[];
    const alternatives = (JSON.parse(attempt.evidence_json) as {answers?:Array<{category:WhatChangedCategory;squares:string[]}>}).answers
      ?? [{category:attempt.answer_category,squares:correctSquares}];
    const categoryCorrect = alternatives.some(answer=>answer.category===category);
    const squareCorrect = categoryCorrect ? alternatives.some(answer=>answer.category===category && answer.squares.includes(square)) : correctSquares.includes(square);
    const score = (categoryCorrect ? 0.5 : 0) + (squareCorrect ? 0.5 : 0);
    const outcome = score === 1 ? "excellent" : score > 0 ? "partial" : "incorrect";
    const answeredAt = now();
    const startedAt = attempt.started_at ?? answeredAt;
    const duration = Math.max(0, Date.parse(answeredAt) - Date.parse(startedAt));
    const feedback = this.whatChangedFeedback(attempt, correctSquares);

    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE training_attempts
        SET started_at = ?, answered_at = ?, duration_ms = ?, category_answer = ?,
            category_correct = ?, move_correct = ?, score = ?, outcome = ?,
            response_json = ?, feedback_json = ?
        WHERE id = ?
      `).run(
        startedAt, answeredAt, duration, category,
        categoryCorrect ? 1 : 0, squareCorrect ? 1 : 0, score, outcome,
        JSON.stringify({ square }), JSON.stringify(feedback), attemptId,
      );
      recordReview(this.db, attempt.item_id, outcome === "excellent", duration, outcome, answeredAt);
      this.onReviewed?.(attemptId);
    })();
    return { outcome, score, categoryCorrect, squareCorrect, ...feedback };
  }

  revealWhatChanged(attemptId: string): WhatChangedAnswerResponse {
    const attempt = this.whatChangedAttempt(attemptId);
    const correctSquares = JSON.parse(attempt.answer_squares_json) as string[];
    const answeredAt = now();
    const duration = attempt.started_at
      ? Math.max(0, Date.parse(answeredAt) - Date.parse(attempt.started_at))
      : 0;
    const feedback = this.whatChangedFeedback(attempt, correctSquares);
    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE training_attempts
        SET answered_at = ?, duration_ms = ?, score = 0, outcome = 'revealed',
            response_json = '{}', feedback_json = ?
        WHERE id = ?
      `).run(answeredAt, duration, JSON.stringify(feedback), attemptId);
      recordReview(this.db, attempt.item_id, false, duration, "revealed", answeredAt);
      this.onReviewed?.(attemptId);
    })();
    return {
      outcome: "incorrect",
      score: 0,
      categoryCorrect: false,
      squareCorrect: false,
      ...feedback,
    };
  }

  private whatChangedAttempt(attemptId: string): WhatChangedAttemptRow {
    const attempt = this.db.prepare(`
      SELECT ta.id, ta.item_id, ta.started_at, ta.answered_at,
             wci.answer_category, wci.answer_squares_json, wci.explanation, wci.evidence_json
      FROM training_attempts ta
      JOIN training_items ti ON ti.id = ta.item_id AND ti.mode = 'what_changed'
      JOIN what_changed_items wci ON wci.item_id = ta.item_id
      WHERE ta.id = ?
    `).get(attemptId) as WhatChangedAttemptRow | undefined;
    if (!attempt) throw new Error("Attempt not found");
    if (attempt.answered_at) throw new Error("Attempt has already been answered");
    return attempt;
  }

  private whatChangedFeedback(
    attempt: WhatChangedAttemptRow,
    correctSquares: string[],
  ): Omit<WhatChangedAnswerResponse, "outcome" | "score" | "categoryCorrect" | "squareCorrect"> {
    return {
      correctCategory: attempt.answer_category,
      correctSquares,
      explanation: conciseExplanation(attempt.explanation),
      checklistPoint: "Before calculating, identify every concrete change caused by their last move.",
    };
  }

  private emptyResponse(mode: "blunder_check" | "what_changed", gameDays: number | null = null): EmptyTrainingResponse {
    const scope = newPracticeScope(this.db, gameDays);
    const counts = this.db.prepare(`
      SELECT
        SUM(CASE WHEN due_at <= ? THEN 1 ELSE 0 END) AS due,
        COUNT(*) AS active,
        SUM(CASE WHEN mastery_level >= 4 THEN 1 ELSE 0 END) AS mastered
      FROM review_states rs
      JOIN training_items ti ON ti.id = rs.item_id
      WHERE ti.mode = ? AND ti.active = 1 AND ti.profile_id = ? ${scope.sql}
    `).get(now(), mode, activeProfileId(this.db), ...scope.params) as { due: number | null; active: number; mastered: number | null };
    const options = [];
    if (counts.active > 0) options.push({ pool: "early", label: "Review early", count: counts.active });
    if ((counts.mastered ?? 0) > 0) options.push({ pool: "mastered", label: "Practise mastered positions", count: counts.mastered ?? 0 });
    if (counts.active > 0) options.push({ pool: "random", label: "Random practice", count: counts.active });
    return {
      kind: "empty",
      message: counts.active > 0
        ? "Nothing is due right now."
        : mode === "what_changed"
          ? "No reliable last-move awareness exercises have been generated yet."
          : "No Blunder Check exercises have been generated yet.",
      options,
    };
  }

}
