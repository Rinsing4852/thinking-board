import type { AppConfig } from "../config.js";
import { UciEngine, type EngineHistory } from "../analysis/uci-engine.js";
import { checkQuietMove, type QuietMoveCheck } from "./quiet-move-verifier.js";
import { tacticalSessionGroups } from "./practice-diversity.js";
import { Chess } from "chess.js";

import type {
  DashboardResponse,
  EmptyTrainingResponse,
  NextPunishBlunderResponse,
  NextQuietPositionResponse,
  PunishBlunderAnswerResponse,
  PunishBlunderExercise,
  QuietPositionAnswerResponse,
  QuietPositionExercise,
  ResponseCategory,
  SkillMetric,
  TrainingSessionResponse,
} from "../../../../packages/contracts/src/api.js";
import type { SqliteDatabase } from "../db/database.js";
import { id, now } from "../lib/ids.js";
import { activeProfileId } from "./profile.js";
import { recordReview } from "./review-scheduler.js";
import { parseGameDays, newPracticeScope, practiceScope } from "./practice-scope.js";

const MODE_LABELS: Record<string, string> = {
  blunder_check: "Blunder checks",
  what_changed: "What changed",
  candidate_generation: "Candidate generation",
  punish_blunder: "Punish a tactical mistake",
  quiet_position: "Quiet positions",
};

const BASE_SESSION: Record<string, number> = {
  blunder_check: 6,
  what_changed: 3,
  candidate_generation: 2,
  punish_blunder: 2,
  quiet_position: 2,
};

interface ExerciseRow {
  item_id: string;
  fen: string;
  bad_move_san?: string;
  player_color: "white" | "black";
  move_number: number;
}

interface AttemptRow {
  id: string;
  item_id: string;
  started_at: string | null;
  answered_at: string | null;
  fen: string;
  explanation: string;
  weakest_squares_json?: string;
  acceptable_moves_json?: string;
}

interface AcceptableMove {
  moveUci: string;
  moveSan: string;
  centipawnLoss: number;
}

function moveFromUci(uci: string): { from: string; to: string; promotion?: string } {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error("Choose a legal board move");
  return {
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    ...(uci.length === 5 ? { promotion: uci.slice(4, 5) } : {}),
  };
}

export class V1TrainingService {
  private quietEngine: UciEngine | null = null;
  constructor(private readonly db: SqliteDatabase, private readonly config?: AppConfig,private readonly onReviewed?:(attemptId:string)=>void) {}

  async close(): Promise<void> { await this.quietEngine?.close(); }

  async answerQuietChecked(attemptId: string, square: string, moveUci: string): Promise<QuietPositionAnswerResponse> {
    const attempt = this.quietAttempt(attemptId);
    // Validate before starting an engine, including selected-piece consistency.
    const board = new Chess(attempt.fen);
    board.move(moveFromUci(moveUci));
    if (square !== moveUci.slice(0,2)) throw new Error("Play the piece you selected, or change your piece choice");
    const saved = JSON.parse(attempt.acceptable_moves_json ?? "[]") as AcceptableMove[];
    if (saved.some(move => move.moveUci === moveUci)) return this.answerQuiet(attemptId, square, moveUci);
    let check: QuietMoveCheck;
    try {
      if (!this.config) throw new Error("Engine is not configured");
      const source = this.db.prepare(`SELECT ti.game_id,m.ply,g.initial_fen FROM training_items ti
        JOIN moves m ON m.id=ti.source_move_id JOIN games g ON g.id=ti.game_id WHERE ti.id=?`)
        .get(attempt.item_id) as {game_id:string;ply:number;initial_fen:string};
      const history: EngineHistory = {initialFen:source.initial_fen,moves:(this.db.prepare(
        'SELECT uci FROM moves WHERE game_id=? AND ply<? ORDER BY ply').all(source.game_id,source.ply) as Array<{uci:string}>).map(move=>move.uci)};
      this.quietEngine ??= new UciEngine(this.config.stockfishBinary,this.config.stockfishThreads,this.config.stockfishHashMb);
      const engine = this.quietEngine;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        check = await Promise.race([
          checkQuietMove(engine,attempt.fen,moveUci,this.config.stockfishDepth,history),
          new Promise<never>((_, reject) => { timer = setTimeout(() => {
            void engine.close(); reject(new Error("Quiet-move check timed out"));
          }, 20_000); }),
        ]);
      } finally { clearTimeout(timer); }
    } catch {
      check = {status:"unavailable",depth:null,lossCp:null,bestMoveSan:null,continuationSan:[]};
    }
    // Re-read scope and lifecycle after the async search. A switched player,
    // changed exercise, reveal or another answer cannot earn duplicate credit.
    const current = this.quietAttempt(attemptId);
    if (current.fen !== attempt.fen || current.acceptable_moves_json !== attempt.acceptable_moves_json) throw new Error("This exercise changed; reload it before answering");
    return this.answerQuiet(attemptId,square,moveUci,check);
  }

  nextPunish(pool: string, itemId?: string, gameDays: number | null = null): NextPunishBlunderResponse {
    const row = this.nextRow("punish_blunder", pool, `
      SELECT ti.id AS item_id, position.fen, pbi.bad_move_san,
             CASE WHEN game.player_color = 'white' THEN 'black' ELSE 'white' END AS player_color,
             move.move_number
      FROM training_items ti
      JOIN punish_blunder_items pbi ON pbi.item_id = ti.id
      JOIN positions position ON position.id = pbi.position_id
      JOIN games game ON game.id = ti.game_id
      JOIN moves move ON move.id = ti.source_move_id
      JOIN review_states rs ON rs.item_id = ti.id
    `, itemId, gameDays);
    if (!row) return this.empty("punish_blunder", gameDays);
    const exercise: PunishBlunderExercise = {
      kind: "exercise",
      attemptId: null,
      itemId: row.item_id,
      mode: "punish_blunder",
      fen: row.fen,
      badMoveSan: row.bad_move_san ?? "the move",
      opponentColor: row.player_color,
      moveNumber: row.move_number,
      prompt: "How can the opponent punish this immediately?",
    };
    return exercise;
  }

  nextQuiet(pool: string, itemId?: string, gameDays: number | null = null): NextQuietPositionResponse {
    const row = this.nextRow("quiet_position", pool, `
      SELECT ti.id AS item_id, position.fen, game.player_color, move.move_number
      FROM training_items ti
      JOIN quiet_position_items qpi ON qpi.item_id = ti.id
      JOIN positions position ON position.id = qpi.position_id
      JOIN games game ON game.id = ti.game_id
      JOIN moves move ON move.id = ti.source_move_id
      JOIN review_states rs ON rs.item_id = ti.id
    `, itemId, gameDays);
    if (!row) return this.empty("quiet_position", gameDays);
    const exercise: QuietPositionExercise = {
      kind: "exercise",
      attemptId: null,
      itemId: row.item_id,
      mode: "quiet_position",
      fen: row.fen,
      playerColor: row.player_color,
      moveNumber: row.move_number,
      prompt: "Choose a piece and play a useful quiet improvement.",
    };
    return exercise;
  }

  answerPunish(attemptId: string, moveUci: string): PunishBlunderAnswerResponse {
    const attempt = this.punishAttempt(attemptId);
    const responses = this.responses(attempt.item_id);
    const matching = responses.find((response) => response.moveUci === moveUci);
    let playedMoveSan: string | null = null;
    try { playedMoveSan = new Chess(attempt.fen).move(moveFromUci(moveUci))?.san ?? null; } catch { /* feedback remains useful */ }
    if (!playedMoveSan) throw new Error("Choose a legal punishment on the board");
    const passed = Boolean(matching);
    const answeredAt = now();
    const duration = this.duration(attempt.started_at, answeredAt);
    const feedback: PunishBlunderAnswerResponse = {
      outcome: passed ? "excellent" : "incorrect",
      score: passed ? 1 : 0,
      moveCorrect: passed,
      playedMoveSan,
      acceptableMoves: responses,
      explanation: attempt.explanation,
      checklistPoint: "Checks, captures, threats: punish the move before the position can recover.",
    };
    this.finish(attempt, answeredAt, duration, feedback.outcome, feedback.score, { moveUci }, feedback, passed);
    return feedback;
  }

  revealPunish(attemptId: string): PunishBlunderAnswerResponse {
    const attempt = this.punishAttempt(attemptId);
    const feedback: PunishBlunderAnswerResponse = {
      outcome: "incorrect", score: 0, moveCorrect: false, playedMoveSan: null,
      acceptableMoves: this.responses(attempt.item_id), explanation: attempt.explanation,
      checklistPoint: "Checks, captures, threats: punish the move before the position can recover.",
    };
    const answeredAt = now();
    this.finish(attempt, answeredAt, this.duration(attempt.started_at, answeredAt), "revealed", 0, {}, feedback, false);
    return feedback;
  }

  answerQuiet(attemptId: string, square: string, moveUci: string, check?: QuietMoveCheck): QuietPositionAnswerResponse {
    if (!/^[a-h][1-8]$/.test(square)) throw new Error("Choose the piece that is doing the least");
    const attempt = this.quietAttempt(attemptId);
    const weakestSquares = JSON.parse(attempt.weakest_squares_json ?? "[]") as string[];
    const acceptableMoves = JSON.parse(attempt.acceptable_moves_json ?? "[]") as AcceptableMove[];
    let pieceCorrect = weakestSquares.includes(square);
    let moveCorrect = acceptableMoves.some((move) => move.moveUci === moveUci && move.moveUci.slice(0,2) === square);
    let selectedMoveSan: string | null = null;
    try { selectedMoveSan = new Chess(attempt.fen).move(moveFromUci(moveUci))?.san ?? null; } catch { /* handled below */ }
    if (!selectedMoveSan) throw new Error("Choose a legal improving move on the board");
    if (check?.status === "useful") {
      moveCorrect = square === moveUci.slice(0,2); pieceCorrect = moveCorrect;
      if (!weakestSquares.includes(square)) weakestSquares.push(square);
      acceptableMoves.unshift({moveUci,moveSan:selectedMoveSan,centipawnLoss:check.lossCp ?? 0});
    }
    const score = (pieceCorrect ? 0.45 : 0) + (moveCorrect ? 0.55 : 0);
    const outcome = score === 1 ? "excellent" : score > 0 ? "partial" : "incorrect";
    const feedback: QuietPositionAnswerResponse = {
      outcome, score, ...(check?.status === "unavailable" ? {attemptOpen:true} : {}), pieceCorrect, moveCorrect, moveVerified: moveCorrect || Boolean(check && check.status !== "unavailable"), ...(check ? {engineCheck:check} : {}), selectedMoveSan, weakestSquares,
      acceptableMoves, explanation: attempt.explanation + (check ? check.status === "useful"
        ? " Stockfish checked your alternative and supports it as a useful quiet move."
        : check.status === "weaker" ? check.lossCp === null
          ? ` Stockfish finds a worse result than ${check.bestMoveSan} in a position with a forced mate.`
          : ` The bounded Stockfish check estimates your move is ${(check.lossCp/100).toFixed(2)} pawns below ${check.bestMoveSan}.`
        : check.status === "forcing" ? " Your move is supported by the engine, but is a forcing move rather than a quiet improvement."
        : " Stockfish could not verify this alternative within the check; its chess quality remains unverified."
        : moveCorrect ? "" : " This legal move is not one of the saved engine examples; its chess quality is unverified, rather than proven wrong."),
      checklistPoint: "When there is no forcing move, find a piece whose role can be improved.",
    };
    const answeredAt = now();
    if (check?.status !== "unavailable") this.finish(attempt, answeredAt, this.duration(attempt.started_at, answeredAt), outcome, score, { square, moveUci }, feedback, outcome === "excellent");
    return feedback;
  }

  revealQuiet(attemptId: string): QuietPositionAnswerResponse {
    const attempt = this.quietAttempt(attemptId);
    const feedback: QuietPositionAnswerResponse = {
      outcome: "incorrect", score: 0, pieceCorrect: false, moveCorrect: false,
      selectedMoveSan: null,
      weakestSquares: JSON.parse(attempt.weakest_squares_json ?? "[]") as string[],
      acceptableMoves: JSON.parse(attempt.acceptable_moves_json ?? "[]") as AcceptableMove[],
      explanation: attempt.explanation,
      checklistPoint: "When there is no forcing move, find a piece whose role can be improved.",
    };
    const answeredAt = now();
    this.finish(attempt, answeredAt, this.duration(attempt.started_at, answeredAt), "revealed", 0, {}, feedback, false);
    return feedback;
  }

  dashboard(gameDays: number | null = null): DashboardResponse {
    const scope = newPracticeScope(this.db, gameDays);
    const selectedProfileId = activeProfileId(this.db);
    const profile = selectedProfileId ? this.db.prepare("SELECT id, display_name FROM player_profiles WHERE id = ?")
      .get(selectedProfileId) as { id: string; display_name: string } | undefined : undefined;
    if (!profile) {
      return {
        profile: null, practice: { gameDays, available: 0, nextDueAt: null },
        totals: { games: 0, trainingItems: 0, due: 0, attempts: 0, gameAttempts: 0, openingAttempts: 0 },
        recurringProblems: [], skills: [], recommendedSession: [],
      };
    }
    const totals = this.db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM games WHERE profile_id = ?) AS games,
        (SELECT COUNT(*) FROM training_items WHERE profile_id = ? AND active = 1 AND mode != 'diagnosis_only') AS trainingItems,
        (SELECT COUNT(*) FROM review_states rs JOIN training_items ti ON ti.id = rs.item_id
          WHERE ti.profile_id = ? AND ti.active = 1 AND ti.mode != 'diagnosis_only' AND rs.due_at <= ?) AS due,
        (SELECT COUNT(*) FROM training_attempts ta JOIN training_items ti ON ti.id = ta.item_id
          WHERE ti.profile_id = ? AND ta.answered_at IS NOT NULL) AS gameAttempts,
        ((SELECT COUNT(*) FROM opening_lesson_answers ola
          JOIN opening_lesson_attempts olt ON olt.id = ola.lesson_attempt_id
          WHERE olt.profile_id = ? AND ola.reason_answered_at IS NOT NULL)
        + (SELECT COUNT(*) FROM opening_review_events ore
          JOIN opening_review_sessions ors ON ors.id = ore.session_id
          WHERE ors.profile_id = ?)) AS openingAttempts,
        ((SELECT COUNT(*) FROM training_attempts ta JOIN training_items ti ON ti.id = ta.item_id
          WHERE ti.profile_id = ? AND ta.answered_at IS NOT NULL)
        + (SELECT COUNT(*) FROM opening_lesson_answers ola
          JOIN opening_lesson_attempts olt ON olt.id = ola.lesson_attempt_id
          WHERE olt.profile_id = ? AND ola.reason_answered_at IS NOT NULL)
        + (SELECT COUNT(*) FROM opening_review_events ore
          JOIN opening_review_sessions ors ON ors.id = ore.session_id
          WHERE ors.profile_id = ?)) AS attempts
    `).get(
      profile.id,
      profile.id,
      profile.id,
      now(),
      profile.id,
      profile.id,
      profile.id,
      profile.id,
      profile.id,
      profile.id,
    ) as DashboardResponse["totals"];
    totals.awaitingAnalysis=Number(this.db.prepare("SELECT COUNT(*) FROM games WHERE profile_id=? AND analyzed_at IS NULL").pluck().get(profile.id));
    const concepts = this.db.prepare(`
      SELECT c.id, c.family, c.label,
             COUNT(DISTINCT CASE WHEN tic.active = 1 THEN ti.source_move_id END) AS occurrences
      FROM concepts c
      LEFT JOIN training_item_concepts tic ON tic.concept_id = c.id AND tic.active = 1
        AND NOT (tic.source='automatic' AND tic.concept_id IN ('process.calculation_failure','process.pattern_failure'))
      LEFT JOIN training_items ti ON ti.id = tic.item_id AND ti.profile_id = ? AND ti.active = 1
      WHERE c.family IN ('thinking_process', 'candidate_type', 'tactical', 'position_change')
        AND c.id!='process.cause_unknown'
      GROUP BY c.id ORDER BY c.family, c.label
    `).all(profile.id) as Array<{ id: string; family: string; label: string; occurrences: number }>;
    const metrics = concepts.map((concept) => this.metric(profile.id, concept));
    const tracked = metrics.filter((metric) => metric.realGameOccurrences > 0 || metric.attempts > 0);
    const recurringProblems = [...tracked].sort((left, right) => {
      const leftRate = left.successRate ?? 0;
      const rightRate = right.successRate ?? 0;
      return (right.realGameOccurrences * (1 - rightRate)) - (left.realGameOccurrences * (1 - leftRate));
    }).slice(0, 6);
    const stages=this.db.prepare(`
      SELECT COUNT(CASE WHEN rs.attempts=0 THEN 1 END) AS fresh,
             COUNT(CASE WHEN rs.attempts>0 AND rs.due_at<=@at THEN 1 END) AS due,
             COUNT(CASE WHEN rs.attempts>0 AND rs.due_at>@at AND rs.mastery_level<4 THEN 1 END) AS learning,
             COUNT(CASE WHEN rs.attempts>0 AND rs.due_at>@at AND rs.mastery_level>=4 THEN 1 END) AS mastered
      FROM training_items ti JOIN review_states rs ON rs.item_id=ti.id
      WHERE ti.active=1 AND ti.mode!='diagnosis_only' AND ti.profile_id=@profile
    `).get({at:now(),profile:profile.id}) as {fresh:number;due:number;learning:number;mastered:number};
    const practice = this.db.prepare(`
      SELECT COUNT(DISTINCT CASE WHEN rs.due_at <= ? THEN ti.source_move_id END) AS decisions, COALESCE(SUM(CASE WHEN rs.due_at <= ? THEN 1 ELSE 0 END), 0) AS available,
             MIN(CASE WHEN rs.due_at > ? THEN rs.due_at END) AS nextDueAt
      FROM training_items ti JOIN review_states rs ON rs.item_id = ti.id
      WHERE ti.profile_id = ? AND ti.active = 1 AND ti.mode != 'diagnosis_only' ${scope.sql}
    `).get(now(), now(), now(), profile.id, ...scope.params) as { decisions:number; available: number; nextDueAt: string | null };
    return {
      practice: { gameDays, ...practice, stages, categories:this.recommendedMix(10,profile.id,gameDays,true) },
      profile: { id: profile.id, displayName: profile.display_name }, totals,
      recurringProblems, skills: tracked, recommendedSession: this.recommendedMix(10, profile.id, gameDays),
    };
  }

  createSession(requestedSize = 15, gameDays: number | null = null, focusItemIds?:string[], category?:unknown, dailyFocus?:string[]): TrainingSessionResponse {
    const preferred=dailyFocus??[];
    if(category!==undefined && (typeof category!=="string" || !Object.hasOwn(BASE_SESSION,category)))throw new Error("Choose a practice category.");
    gameDays = parseGameDays(gameDays);
    const scope = newPracticeScope(this.db, focusItemIds ? null : gameDays);
    const size = Math.max(1, Math.min(category ? 10 : 50, Math.round(requestedSize)));
    const selectedProfileId = activeProfileId(this.db);
    const profile = selectedProfileId ? { id: selectedProfileId } : undefined;
    if (!profile) return { id: null, requestedSize: size, items: [], mix: [], message: "Import a game to create a session." };
    const existing = this.db.prepare(`
      SELECT id FROM training_sessions
      WHERE profile_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1
    `).get(profile.id) as { id: string } | undefined;
    if (existing) {
      const resumed = this.session(existing.id);
      if (resumed.status === "active") return resumed;
    }
    const mix = typeof category==="string" ? [{mode:category,count:size}] : focusItemIds ? [{mode:"blunder_check",count:size}] : this.recommendedMix(size, profile.id, gameDays);
    const priority=mix.find(entry=>entry.mode==="blunder_check");
    if(priority&&preferred.length){
      // Reserve space for the focus before filling the rest with other skills.
      for(const other of [...mix].reverse()){
        if(other===priority||priority.count>=preferred.length)continue;
        const take=Math.min(other.count,preferred.length-priority.count);
        other.count-=take;
        priority.count+=take;
      }
    }
    const selected: Array<{ itemId: string; mode: string; ordinal: number }> = [];
    const usedGames=new Set<string>();
    const usedDecisions=new Set<string>();
    let similarDeferredCount = 0;
    for (const allocation of mix) {
      if(!allocation.count)continue;
      const rows = this.db.prepare(`
        SELECT ti.id, ti.game_id AS game,ti.source_move_id AS decision,rs.attempts,
               COALESCE(SUM(concept_frequency.occurrences), 0) AS repeated_concepts
        FROM training_items ti
        JOIN review_states rs ON rs.item_id = ti.id
        JOIN games game ON game.id=ti.game_id
        LEFT JOIN game_move_quality quality ON quality.move_id=ti.source_move_id AND quality.run_id=(
          SELECT id FROM analysis_runs WHERE game_id=ti.game_id AND status='completed' ORDER BY completed_at DESC,rowid DESC LIMIT 1)
        LEFT JOIN training_item_concepts tic ON tic.item_id = ti.id AND tic.active = 1
          AND tic.concept_id!='process.cause_unknown'
          AND NOT (tic.source='automatic' AND tic.concept_id IN ('process.calculation_failure','process.pattern_failure'))
        LEFT JOIN (
          SELECT tic2.concept_id, COUNT(DISTINCT ti2.source_move_id) AS occurrences
          FROM training_item_concepts tic2
          JOIN training_items ti2 ON ti2.id = tic2.item_id AND ti2.active = 1
          WHERE tic2.active = 1 AND ti2.profile_id = ?
            AND tic2.concept_id!='process.cause_unknown'
            AND NOT (tic2.source='automatic' AND tic2.concept_id IN ('process.calculation_failure','process.pattern_failure'))
          GROUP BY tic2.concept_id
        ) concept_frequency ON concept_frequency.concept_id = tic.concept_id
        WHERE ti.profile_id = ? AND ti.mode = ? AND ti.active = 1 AND rs.due_at <= ? ${scope.sql} ${focusItemIds?.length?`AND ti.id IN (${focusItemIds.map(()=>'?').join(',')})`:focusItemIds?'AND 0':''}
        GROUP BY ti.id
        ORDER BY CASE WHEN rs.last_result IS NOT NULL AND rs.last_result != 'excellent' THEN 0 ELSE 1 END,
                 repeated_concepts DESC, COALESCE(quality.chance_loss,0) DESC,
                 (rs.attempts - rs.successes) DESC, game.played_at DESC, ti.created_at DESC, ti.id
      `).all(profile.id, profile.id, allocation.mode, now(), ...scope.params,...(focusItemIds??[])) as Array<{ id:string;game:string;decision:string;attempts:number }>;
      const groups = tacticalSessionGroups(this.db, rows.map(row=>row.id));
      const represented = new Set<string>();
      const chosen = new Set<string>();
      // Reserve delayed recall and a first attempt when both are available.
      // A preferred focus takes precedence, then spread examples across games.
      while(chosen.size<allocation.count){
        const candidates=rows.filter(r=>!usedDecisions.has(r.decision)&&!represented.has(groups.get(r.id)!));
        if(!candidates.length)break;
        const focus=candidates.filter(r=>preferred.includes(r.id));
        const wantRecall=chosen.size<Math.ceil(allocation.count/3);
        const stage=candidates.filter(r=>(r.attempts>0)===wantRecall);
        const pool=focus.length?focus:stage.length?stage:candidates;
        const row=pool.find(r=>!usedGames.has(r.game))??pool[0]!;
        usedGames.add(row.game);
        if(dailyFocus)usedDecisions.add(row.decision);
        represented.add(groups.get(row.id)!); chosen.add(row.id);
        selected.push({itemId:row.id,mode:allocation.mode,ordinal:selected.length+1});
      }
      similarDeferredCount += rows.filter(row=>!chosen.has(row.id) && represented.has(groups.get(row.id)!)).length;
    }
    if (selected.length === 0) {
      return { id: null, requestedSize: size, gameDays, remainingCount: 0, items: [], mix: [], message: "No exercises are due for this game filter. Choose another time range or return when your next review is due." };
    }
    const sessionId = id();
    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO training_sessions(id, profile_id, requested_size, status, created_at, game_days, similar_deferred_count)
        VALUES (?, ?, ?, 'active', ?, ?, ?)
      `).run(sessionId, profile.id, size, now(), gameDays, similarDeferredCount);
      const insert = this.db.prepare(`
        INSERT INTO training_session_items(session_id, item_id, ordinal) VALUES (?, ?, ?)
      `);
      for (const item of selected) insert.run(sessionId, item.itemId, item.ordinal);
    })();
    const actualMix = Object.entries(selected.reduce<Record<string, number>>((counts, item) => {
      counts[item.mode] = (counts[item.mode] ?? 0) + 1;
      return counts;
    }, {})).map(([mode, count]) => ({ mode, label: MODE_LABELS[mode] ?? mode, count }));
    return {
      id: sessionId, requestedSize: size, gameDays, similarDeferredCount, items: selected, mix: actualMix, remainingMix: actualMix, remainingCount: selected.length,
      message: this.sessionMessage(selected.length === size ? "Your weakness-weighted session is ready." : `Built ${selected.length} exercises from the positions available.`, similarDeferredCount),
      status: "active", completedCount: 0, currentItem: selected[0] ?? null,
    };
  }

  activeSession(): TrainingSessionResponse | null {
    const profileId = activeProfileId(this.db);
    if (!profileId) return null;
    const row = this.db.prepare(`
      SELECT id FROM training_sessions
      WHERE profile_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1
    `).get(profileId) as { id: string } | undefined;
    const session = row ? this.session(row.id) : null;
    return session?.status === "active" ? session : null;
  }

  session(sessionId: string): TrainingSessionResponse {
    const profileId = activeProfileId(this.db);
    const session = this.db.prepare(`
      SELECT id, requested_size, status, game_days, similar_deferred_count FROM training_sessions
      WHERE id = ? AND profile_id = ?
    `).get(sessionId, profileId) as {
      id: string; requested_size: number; status: "active" | "completed"; game_days: number | null; similar_deferred_count: number;
    } | undefined;
    if (!session) throw new Error("Training session not found");
    this.db.prepare(`
      UPDATE training_session_items SET completed = 1, completed_at = COALESCE(completed_at, ?)
      WHERE session_id = ? AND completed = 0 AND item_id IN (
        SELECT id FROM training_items WHERE active = 0
      )
    `).run(now(), sessionId);
    const rows = this.db.prepare(`
      SELECT tsi.item_id AS itemId, ti.mode, tsi.ordinal, tsi.completed
      FROM training_session_items tsi
      JOIN training_items ti ON ti.id = tsi.item_id
      WHERE tsi.session_id = ? AND ti.active = 1
      ORDER BY tsi.ordinal
    `).all(sessionId) as Array<{ itemId: string; mode: string; ordinal: number; completed: number }>;
    const items = rows.map(({ itemId, mode, ordinal }) => ({ itemId, mode, ordinal }));
    const completedCount = rows.filter((row) => row.completed === 1).length;
    const current = rows.find((row) => row.completed === 0);
    if (!current && session.status === "active") {
      this.db.prepare(`
        UPDATE training_sessions SET status = 'completed', completed_at = ? WHERE id = ?
      `).run(now(), sessionId);
      session.status = "completed";
    }
    const mix = Object.entries(items.reduce<Record<string, number>>((counts, item) => {
      counts[item.mode] = (counts[item.mode] ?? 0) + 1;
      return counts;
    }, {})).map(([mode, count]) => ({ mode, label: MODE_LABELS[mode] ?? mode, count }));
    return {
      id: session.id,
      gameDays: session.game_days,
      similarDeferredCount: session.similar_deferred_count,
      remainingCount: rows.length - completedCount,
      remainingMix: Object.entries(rows.filter(row => row.completed === 0).reduce<Record<string, number>>((counts, row) => {
        counts[row.mode] = (counts[row.mode] ?? 0) + 1; return counts;
      }, {})).map(([mode, count]) => ({ mode, label: MODE_LABELS[mode] ?? mode, count })),
      requestedSize: session.requested_size,
      items,
      mix,
      message: this.sessionMessage(session.status === "completed"
        ? "Session complete. Other practice is optional; your results and next review are saved."
        : completedCount > 0 ? "Continue today’s session." : "Your weakness-weighted session is ready.", session.similar_deferred_count),
      status: session.status,
      completedCount,
      currentItem: current ? { itemId: current.itemId, mode: current.mode, ordinal: current.ordinal } : null,
    };
  }

  concepts(): Array<{ id: string; family: string; label: string }> {
    return this.db.prepare(`
      SELECT id, family, label FROM concepts
      WHERE family IN ('thinking_process', 'tactical')
        AND id != 'process.candidate_generation'
      ORDER BY family, label
    `).all() as Array<{ id: string; family: string; label: string }>;
  }

  classify(itemId: string, conceptIds: string[]): Array<{ id: string; family: string; label: string }> {
    const item = this.db.prepare("SELECT id FROM training_items WHERE id = ? AND profile_id = ?")
      .get(itemId, activeProfileId(this.db));
    if (!item) throw new Error("Training item not found");
    const unique = [...new Set(conceptIds)];
    const chosen = unique.map((conceptId) => {
      const concept = this.db.prepare(`
        SELECT id, family, label FROM concepts
        WHERE id = ? AND family IN ('thinking_process', 'tactical')
      `).get(conceptId) as { id: string; family: string; label: string } | undefined;
      if (!concept) throw new Error(`Unknown diagnosis: ${conceptId}`);
      return concept;
    });
    this.db.transaction(() => {
      for (const family of ["thinking_process", "tactical"]) {
        if (!chosen.some((concept) => concept.family === family)) continue;
        this.db.prepare(`
          UPDATE training_item_concepts SET active = 0
          WHERE item_id = ? AND concept_id IN (SELECT id FROM concepts WHERE family = ?)
        `).run(itemId, family);
      }
      for (const concept of chosen) {
        this.db.prepare(`
          INSERT INTO training_item_concepts(item_id, concept_id, source, confidence, is_primary, active)
          VALUES (?, ?, 'manual', 1, 1, 1)
          ON CONFLICT(item_id,concept_id,source) DO UPDATE SET active=1,confidence=1,is_primary=1
        `).run(itemId, concept.id);
      }
    })();
    return chosen;
  }

  private nextRow(mode: string, pool: string, select: string, itemId?: string, gameDays: number | null = null): ExerciseRow | undefined {
    const profileId = activeProfileId(this.db);
    if (!profileId) return undefined;
    const where = pool === "due" ? "AND rs.due_at <= ?" : pool === "mastered" ? "AND rs.mastery_level >= 4" : "";
    const scope = itemId ? practiceScope() : newPracticeScope(this.db, gameDays);
    const params = [...scope.params, mode, profileId, ...(itemId ? [itemId] : []), ...(pool === "due" ? [now()] : [])];
    const itemWhere = itemId ? "AND ti.id = ?" : "";
    const order = pool === "random" ? "ORDER BY RANDOM()" : "ORDER BY rs.due_at, ti.created_at";
    return this.db.prepare(`${select} WHERE 1=1 ${scope.sql} AND ti.mode = ? AND ti.active = 1 AND ti.profile_id = ? ${itemWhere} ${where} ${order} LIMIT 1`)
      .get(...params) as ExerciseRow | undefined;
  }

  private punishAttempt(attemptId: string): AttemptRow {
    return this.attempt(attemptId, "punish_blunder", `
      SELECT ta.id, ta.item_id, ta.started_at, ta.answered_at,
             position.fen, pbi.explanation
      FROM training_attempts ta
      JOIN training_items ti ON ti.id = ta.item_id
      JOIN punish_blunder_items pbi ON pbi.item_id = ti.id
      JOIN positions position ON position.id = pbi.position_id
    `);
  }

  private quietAttempt(attemptId: string): AttemptRow {
    return this.attempt(attemptId, "quiet_position", `
      SELECT ta.id, ta.item_id, ta.started_at, ta.answered_at,
             position.fen, qpi.explanation, qpi.weakest_squares_json,
             qpi.acceptable_moves_json
      FROM training_attempts ta
      JOIN training_items ti ON ti.id = ta.item_id
      JOIN quiet_position_items qpi ON qpi.item_id = ti.id
      JOIN positions position ON position.id = qpi.position_id
    `);
  }

  private attempt(attemptId: string, mode: string, select: string): AttemptRow {
    const attempt = this.db.prepare(`${select} WHERE ta.id = ? AND ta.abandoned_at IS NULL AND ti.mode = ? AND ti.active=1 AND ti.profile_id=?`).get(attemptId, mode, activeProfileId(this.db)) as AttemptRow | undefined;
    if (!attempt) throw new Error("Attempt not found");
    if (attempt.answered_at) throw new Error("Attempt has already been answered");
    return attempt;
  }

  private responses(itemId: string): PunishBlunderAnswerResponse["acceptableMoves"] {
    const rows = this.db.prepare(`
      SELECT move_uci, move_san, categories_json FROM acceptable_responses
      WHERE item_id = ? ORDER BY engine_rank
    `).all(itemId) as Array<{ move_uci: string; move_san: string; categories_json: string }>;
    return rows.map((row) => ({
      moveUci: row.move_uci, moveSan: row.move_san,
      categories: JSON.parse(row.categories_json) as ResponseCategory[],
    }));
  }

  private duration(startedAt: string | null, answeredAt: string): number {
    return startedAt ? Math.max(0, Date.parse(answeredAt) - Date.parse(startedAt)) : 0;
  }

  private finish(
    attempt: AttemptRow, answeredAt: string, duration: number, storedOutcome: string,
    score: number, response: unknown, feedback: unknown, passed: boolean,
  ): void {
    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE training_attempts SET started_at = COALESCE(started_at, ?), answered_at = ?,
          duration_ms = ?, score = ?, outcome = ?, response_json = ?, feedback_json = ?
        WHERE id = ?
      `).run(answeredAt, answeredAt, duration, score, storedOutcome, JSON.stringify(response), JSON.stringify(feedback), attempt.id);
      recordReview(this.db, attempt.item_id, passed, duration, storedOutcome, answeredAt);
      this.onReviewed?.(attempt.id);
    })();
  }

  private empty(mode: "punish_blunder" | "quiet_position", gameDays: number | null = null): EmptyTrainingResponse {
    const scope = newPracticeScope(this.db, gameDays);
    const counts = this.db.prepare(`
      SELECT COUNT(*) AS active,
             SUM(CASE WHEN rs.mastery_level >= 4 THEN 1 ELSE 0 END) AS mastered
      FROM training_items ti JOIN review_states rs ON rs.item_id = ti.id
      WHERE ti.mode = ? AND ti.active = 1 AND ti.profile_id = ? ${scope.sql}
    `).get(mode, activeProfileId(this.db), ...scope.params) as { active: number; mastered: number | null };
    const options = [];
    if (counts.active > 0) options.push({ pool: "early", label: "Review early", count: counts.active });
    if ((counts.mastered ?? 0) > 0) options.push({ pool: "mastered", label: "Practise mastered positions", count: counts.mastered ?? 0 });
    if (counts.active > 0) options.push({ pool: "random", label: "Random practice", count: counts.active });
    return {
      kind: "empty",
      message: counts.active ? "Nothing is due right now." : mode === "punish_blunder"
        ? "No verified tactical mistakes are ready to practise."
        : `No ${MODE_LABELS[mode]} exercises have been generated yet.`,
      options,
    };
  }

  private metric(
    profileId: string,
    concept: { id: string; family: string; label: string; occurrences: number },
  ): SkillMetric {
    const summary = this.db.prepare(`
      SELECT COUNT(*) AS attempts,
             SUM(CASE WHEN ta.outcome = 'excellent' THEN 1 ELSE 0 END) AS successes,
             AVG(ta.duration_ms) AS average_response_ms
      FROM training_attempts ta
      JOIN training_items ti ON ti.id = ta.item_id
      JOIN training_item_concepts tic ON tic.item_id = ti.id AND tic.active = 1
      WHERE ti.profile_id = ? AND tic.concept_id = ? AND ta.answered_at IS NOT NULL
        AND NOT (tic.source='automatic' AND tic.concept_id IN ('process.calculation_failure','process.pattern_failure'))
    `).get(profileId, concept.id) as {
      attempts: number; successes: number | null; average_response_ms: number | null;
    };
    const recentAttempts = this.db.prepare(`
      SELECT ta.outcome, ta.duration_ms
      FROM training_attempts ta
      JOIN training_items ti ON ti.id = ta.item_id
      JOIN training_item_concepts tic ON tic.item_id = ti.id AND tic.active = 1
      WHERE ti.profile_id = ? AND tic.concept_id = ? AND ta.answered_at IS NOT NULL
        AND NOT (tic.source='automatic' AND tic.concept_id IN ('process.calculation_failure','process.pattern_failure'))
      ORDER BY ta.answered_at DESC LIMIT 10
    `).all(profileId, concept.id) as Array<{ outcome: string; duration_ms: number | null }>;
    const successes = summary.successes ?? 0;
    const recent = recentAttempts.slice(0, 5);
    const previous = recentAttempts.slice(5, 10);
    const rate = (rows: typeof recentAttempts) => rows.length ? rows.filter((row) => row.outcome === "excellent").length / rows.length : null;
    const recentRate = rate(recent);
    const previousRate = rate(previous);
    const trend = recentAttempts.length < 6 || previousRate === null || recentRate === null
      ? "new"
      : recentRate > previousRate + 0.1 ? "improving" : recentRate < previousRate - 0.1 ? "declining" : "steady";
    return {
      conceptId: concept.id, family: concept.family, label: ['process.calculation_failure','process.pattern_failure'].includes(concept.id)?`Your report: ${concept.label}`:concept.label,
      attempts: summary.attempts, successes,
      successRate: summary.attempts ? successes / summary.attempts : null,
      averageResponseMs: summary.average_response_ms === null ? null : Math.round(summary.average_response_ms),
      recentTrend: trend, realGameOccurrences: concept.occurrences,
    };
  }

  private sessionMessage(message: string, deferred: number): string {
    return message + (deferred ? ` ${deferred} similar tactical ${deferred===1 ? "position remains" : "positions remain"} due for later; each opportunity appears once in this session.` : "");
  }

  private recommendedMix(size: number, profileId: string, gameDays: number | null = null, categories=false): DashboardResponse["recommendedSession"] {
    const scope = newPracticeScope(this.db, gameDays);
    const available = this.db.prepare(`
      SELECT ti.mode, COUNT(*) AS count FROM training_items ti JOIN review_states rs ON rs.item_id = ti.id
      WHERE ti.active = 1 AND ti.profile_id = ? AND rs.due_at <= ? ${scope.sql} GROUP BY ti.mode
    `).all(profileId, now(), ...scope.params) as Array<{ mode: string; count: number }>;
    const counts = new Map(available.map((row) => [row.mode, row.count]));
    if(categories)return Object.entries(MODE_LABELS).map(([mode,label])=>({mode,label,count:counts.get(mode)??0}));
    const baseTotal = Object.values(BASE_SESSION).reduce((sum, value) => sum + value, 0);
    const mix = Object.entries(BASE_SESSION)
      .filter(([mode]) => (counts.get(mode) ?? 0) > 0)
      .map(([mode, weight]) => ({
        mode, label: MODE_LABELS[mode] ?? mode,
        count: Math.min(counts.get(mode) ?? 0, Math.max(1, Math.round(size * weight / baseTotal))),
      }));
    let remaining = size - mix.reduce((sum, item) => sum + item.count, 0);
    while (remaining > 0 && mix.some((item) => item.count < (counts.get(item.mode) ?? 0))) {
      const target = [...mix].sort((a, b) => (BASE_SESSION[b.mode] ?? 1) - (BASE_SESSION[a.mode] ?? 1))
        .find((item) => item.count < (counts.get(item.mode) ?? 0));
      if (!target) break;
      target.count += 1;
      remaining -= 1;
    }
    while (remaining < 0) {
      const target = [...mix].reverse().find(item => item.count > 0);
      if (!target) break;
      target.count -= 1; remaining += 1;
    }
    return mix.filter(item => item.count > 0);
  }
}
