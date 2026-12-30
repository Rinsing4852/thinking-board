import { mateLimit } from '../training/mate-preference.js';
import { Chess, type Move, type Square } from 'chess.js';
import type { Color, GameCoachingDecision, GameCoachingReport, GameMoveGrade } from '../../../../packages/contracts/src/api.js';
import { openedCheck, tacticalLesson } from '../../../../packages/contracts/src/tactical-lessons.js';
import { tacticalPunishment, type PunishmentProof } from '../analysis/tactical-punishment.js';
import type { SqliteDatabase } from '../db/database.js';
import { boundedMateVerifier, tacticalMotif } from './game-tactical-evidence.js';

type EngineLine = { uci: string; pv: string; mate: number | null };
type DecisionRow = {
  ply: number; moveId: string; move: string; san: string; grade: GameMoveGrade; loss: number;
  before: string; after: string; previousFen: string | null; previousSan: string | null;
  bestUci: string | null; bestPv: string | null; bestMate: number | null;
  replyUci: string | null; replyPv: string | null; replyMate: number | null;
};
type Pattern = { defending: boolean; motif: string; focusId: string; proof: PunishmentProof; root: Move };
type Episode = {
  comparison:{fen:string;line:string[];cue:string};
  decision: GameCoachingDecision; pattern: Pattern | null; habit: string;
  openedCapture: boolean; priority: number; loss: number; moveId: string;
};
type SampleGame = { gameId: string; runId: string; opponent: string };
const play = (board: Chess, uci: string) => board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });
const pieces = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' } as const;
const grades = { best: 0, good: 0, inaccuracy: 1, mistake: 2, blunder: 3 };

function continuation(fen: string, line: EngineLine | null, plies=5) {
  if (!line) return null;
  const board = new Chess(fen);
  try {
    const pv: unknown = JSON.parse(line.pv);
    if (!Array.isArray(pv) || pv[0] !== line.uci) return null;
    const moves = pv.slice(0, plies).map(uci => play(board, uci));
    return { root: moves[0]!, san: moves.map(move => move.san) };
  } catch {
    return null;
  }
}

function captureCue(root: Move): string {
  return root.captured && !root.isEnPassant() ? `, capturing the ${pieces[root.captured]} on ${root.to}` : '';
}

/** Point out a vacated square only when it lay on this capture's line. */
function openedLine(move: DecisionRow, root: Move): string | null {
  if (!move.previousFen || !move.previousSan || !root.captured || !['b', 'r', 'q'].includes(root.piece)) return null;
  const old = new Chess(move.previousFen), current = new Chess(move.before);
  const from = old.get(root.from), target = old.get(root.to);
  if (from?.type !== root.piece || from.color !== root.color || target?.type !== root.captured || target.color === root.color) return null;
  const file = Math.sign(root.to.charCodeAt(0) - root.from.charCodeAt(0));
  const rank = Math.sign(Number(root.to[1]) - Number(root.from[1]));
  for (let x = root.from.charCodeAt(0) + file, y = Number(root.from[1]) + rank; ; x += file, y += rank) {
    const square = `${String.fromCharCode(x)}${y}` as Square;
    if (square === root.to) return null;
    const blocker = old.get(square);
    if (blocker && !current.get(square)) return `${move.previousSan} cleared ${square}, opening the line from ${root.from} to ${root.to}.`;
  }
}

function episodes(db: SqliteDatabase, runId: string, color: Color, maxMate: number,
  verify: ReturnType<typeof boundedMateVerifier>, unchecked: Set<string>, weekly=false): Episode[] {
  const rows = db.prepare(`SELECT m.ply,m.id AS moveId,m.uci AS move,m.san,q.grade,q.chance_loss AS loss,
    before.fen AS before,after.fen AS after,prior.fen AS previousFen,prev.san AS previousSan,
    best.move_uci AS bestUci,best.pv_uci_json AS bestPv,best.mate_in_white AS bestMate,
    reply.move_uci AS replyUci,reply.pv_uci_json AS replyPv,reply.mate_in_white AS replyMate
    FROM game_move_quality q JOIN moves m ON m.id=q.move_id
    JOIN positions before ON before.id=m.from_position_id JOIN positions after ON after.id=m.to_position_id
    LEFT JOIN moves prev ON prev.game_id=m.game_id AND prev.ply=m.ply-1
    LEFT JOIN positions prior ON prior.id=prev.from_position_id
    JOIN position_analyses pa ON pa.run_id=q.run_id AND pa.position_id=before.id
    JOIN engine_lines best ON best.position_analysis_id=pa.id AND best.rank=1 AND best.move_uci=q.best_uci
    LEFT JOIN position_analyses qa ON qa.run_id=q.run_id AND qa.position_id=after.id
    LEFT JOIN engine_lines reply ON reply.position_analysis_id=qa.id AND reply.rank=1
    WHERE q.run_id=? AND m.mover_color=? AND (q.grade IN ('inaccuracy','mistake','blunder')
      OR best.mate_in_white*? BETWEEN 1 AND ?)
    ${weekly?"ORDER BY CASE q.grade WHEN 'blunder' THEN 0 WHEN 'mistake' THEN 1 WHEN 'inaccuracy' THEN 3 ELSE 2 END,q.chance_loss DESC,m.ply LIMIT 6":"ORDER BY m.ply"}`).all(runId, color, color === 'white' ? 1 : -1, maxMate) as DecisionRow[];
  const result: Episode[] = [];
  for (const row of rows.sort((a,b)=>a.ply-b.ply)) {
    const before = row.bestUci && row.bestPv ? { uci: row.bestUci, pv: row.bestPv, mate: row.bestMate } : null;
    const reply = row.replyUci && row.replyPv ? { uci: row.replyUci, pv: row.replyPv, mate: row.replyMate } : null;
    const better = continuation(row.before, before, weekly ? 7 : 5), punishment = continuation(row.after, reply);
    if (!before || !better || before.uci === row.move) continue;
    const allowed = (line: EngineLine, fen: string, defending: boolean): PunishmentProof | null => {
      const proof = tacticalPunishment(row.before, fen, line.uci, line.pv, line.mate);
      if (!proof) return null;
      if (proof.kind === 'material') return grades[row.grade] > 0 ? proof : null;
      if (proof.mateIn > maxMate) return null;
      const focusId = defending ? 'defend:forced_mate' : 'attack:forced_mate';
      // A move which still forces mate within the selected limit is a valid solution.
      if (!defending) {
        const alternative = verify(row.before, row.move, maxMate);
        if (alternative === null) unchecked.add(focusId);
        if (alternative !== false) return null;
      }
      for (let mateIn = 1; mateIn <= proof.mateIn; mateIn++) {
        const verified = verify(fen, line.uci, mateIn);
        if (verified === null) { unchecked.add(focusId); return null; }
        if (verified) return { ...proof, mateIn };
      }
      return null;
    };
    const attack = allowed(before, row.before, false);
    const defence = grades[row.grade] && reply && punishment ? allowed(reply, row.after, true) : null;
    if (!grades[row.grade] && !attack) continue;
    const defending = Boolean(defence && (attack?.kind !== 'forced_mate') && (defence.kind === 'forced_mate' || !attack));
    const proof = defending ? defence : attack;
    const teaching = defending ? punishment! : better;
    const motif = proof ? tacticalMotif(defending ? row.after : row.before, defending ? reply! : before, proof) : '';
    const pattern = proof ? { defending, motif, proof, root: teaching.root,
      focusId: `${defending ? 'defend' : 'attack'}:${motif === 'fork' ? 'fork' : proof.kind}` } : null;
    const lesson = proof?.kind === 'forced_mate' ? defending ? `Allowed mate in ${proof.mateIn}` : `Missed mate in ${proof.mateIn}`
      : motif === 'fork' ? defending ? 'Allowed a winning fork' : 'Missed a winning fork'
      : ['skewer','absolute pin','discovered attack'].includes(motif)
        ? `${defending?'Allowed':'Missed'} ${motif==='absolute pin'?'an':'a'} ${motif}`
        : proof ? defending ? 'Allowed material loss' : 'Missed a chance to win material' : 'A stronger option';
    const opened = pattern && !defending ? openedLine(row, better.root) : null;
    const check=defending&&reply?openedCheck(row.before,row.after,reply.uci):null;
    const cue = defending ? `${check?check+' ':''}Before playing ${row.san}, check for ${teaching.root.san}${captureCue(teaching.root)} in reply.`
      : pattern ? `${opened ? `${opened} ` : ''}You had ${better.root.san}${captureCue(better.root)}.`
        : `Compare ${better.root.san} with ${row.san} on the board.`;
    const habit = opened ? 'When a pawn or piece moves, scan the lines it opens before choosing your reply.'
      : tacticalLesson(motif, defending)?.habit ?? 'Before playing your first choice, compare it with one other candidate and check the strongest reply to each.';
    const previous = result.at(-1);
    if (pattern && !pattern.defending && previous?.pattern && !previous.pattern.defending
      && previous.pattern.motif === pattern.motif && previous.pattern.root.from === pattern.root.from
      && previous.pattern.root.to === pattern.root.to && previous.pattern.root.captured === pattern.root.captured
      && row.ply - (previous.decision.repeatedAt.at(-1) ?? previous.decision.ply) === 2) {
      previous.decision.repeatedAt.push(row.ply);
      previous.priority = Math.max(previous.priority, grades[row.grade]);
      previous.loss = Math.max(previous.loss, row.loss);
      continue;
    }
    result.push({ comparison:{fen:row.before,line:better.san,cue}, decision: { ply: row.ply, lesson, cue, line: teaching.san, lineKind: defending ? 'reply' : 'better', repeatedAt: [] },
      pattern, habit, openedCapture: Boolean(opened), priority: Math.max(grades[row.grade], proof?.kind === 'forced_mate' ? 2 : 0), loss: row.loss, moveId: row.moveId });
  }
  return result.sort((a, b) => b.priority - a.priority || Number(!!b.pattern) - Number(!!a.pattern) || b.loss - a.loss || a.decision.ply - b.decision.ply);
}

function practiceItem(db: SqliteDatabase, profile: string, episode: Episode): string | null {
  if (!episode.pattern) return null;
  return db.prepare(`SELECT ti.id FROM training_items ti JOIN blunder_check_items bci ON bci.item_id=ti.id
    WHERE ti.profile_id=? AND ti.source_move_id=? AND ti.mode='blunder_check' AND ti.active=1
      AND json_valid(bci.evidence_json) AND json_extract(bci.evidence_json,'$.detector')='tactical-punishment-v4'
      AND json_extract(bci.evidence_json,'$.exerciseKind')=?
      AND json_extract(bci.evidence_json,'$.proof.pvUci')=?`)
    .pluck().get(profile, episode.moveId, episode.pattern.defending ? 'safety' : 'missed_opportunity', JSON.stringify(episode.pattern.proof.pvUci)) as string | undefined ?? null;
}

export function gameCoaching(db: SqliteDatabase, opts: {
  runId: string; profile: string; color: Color; cohort: string; control: string; earlier: () => SampleGame[];
}): GameCoachingReport {
  const { profile, color, cohort, control } = opts, limit = mateLimit(db, profile);
  const verify = boundedMateVerifier(24,3000);
  const top = episodes(db, opts.runId, color, limit, verify, new Set()).slice(0, 3);
  const first = top[0];
  if (!first) return { decisions: [], habit: null };
  const pattern = first.pattern;
  const sample = pattern ? opts.earlier() : [];
  let uncheckedGames = 0;
  const matches = pattern ? sample.flatMap(game => {
    const unchecked = new Set<string>();
    const example = episodes(db, game.runId, color, limit, verify, unchecked).find(candidate =>
      candidate.pattern?.focusId === pattern.focusId && candidate.pattern.motif === pattern.motif
        && (!first.openedCapture || candidate.openedCapture));
    if (!example && unchecked.has(pattern.focusId)) uncheckedGames++;
    return example ? [{ game, example }] : [];
  }) : [];
  const saved = db.prepare(`SELECT id,json_extract(snapshot_json,'$.focus.id') AS focusId,
    json_extract(snapshot_json,'$.cohort') AS cohort,json_extract(snapshot_json,'$.timeControl') AS control
    FROM personal_learning_plans WHERE profile_id=? AND status='active'`).get(profile) as
    {id:string;focusId:string;cohort:string;control:string}|undefined;
  const inSavedFocus = !!pattern && saved?.focusId === pattern.focusId && saved.cohort === cohort && saved.control === control;
  const example = matches[0];
  const localPractice = practiceItem(db, profile, first);
  const item = example ? practiceItem(db, profile, example.example) : null;
  const focusChoice = pattern && localPractice && item && !inSavedFocus
    ? { profileId: profile, previousPlanId: saved?.id ?? null, focusId: pattern.focusId, timeControl: control, cohort } : null;
  return { decisions: top.map(episode => episode.decision), habit: {
    text: first.habit, earlier: !pattern ? null : { games: sample.length - uncheckedGames, matches: matches.length, ...(uncheckedGames ? {uncheckedGames} : {}),
      example: example ? { gameId: example.game.gameId, ply: example.example.decision.ply, opponent: example.game.opponent } : null },
    practiceItemId: item ?? localPractice, inSavedFocus, focusChoice,
  } };
}


// Reuse the same position proofs as the game coach. Never substitute a different
// card from the same game when no exact exercise survives reanalysis.
export function weeklyEvidence(db:SqliteDatabase,profile:string,runId:string,color:Color,
  maxMate:number,verify:ReturnType<typeof boundedMateVerifier>,unchecked:Set<string>){
  return episodes(db,runId,color,maxMate,verify,unchecked,true).flatMap(episode=>{
    const pattern=episode.pattern;
    if(!pattern)return [];
    const title=pattern.proof.kind==='forced_mate'
      ?pattern.defending?'Spot mating threats':'Find missed mates'
      :pattern.motif==='fork'?pattern.defending?'Prevent winning forks':'Find winning forks'
      :pattern.defending?'Protect exposed material':'Find material gains';
    return [{comparison:episode.comparison,id:pattern.focusId,title,habit:tacticalLesson(pattern.motif,pattern.defending)?.habit??episode.habit,
      priority:episode.priority,loss:episode.loss,ply:episode.decision.ply,itemId:practiceItem(db,profile,episode)}];
  });
}
