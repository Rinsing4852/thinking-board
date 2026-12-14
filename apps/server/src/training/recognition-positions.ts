import {Chess} from 'chess.js';
import type {Color,LearningFocusPlan,RecognitionKind} from '../../../../packages/contracts/src/api.js';
import type {SqliteDatabase} from '../db/database.js';
import {timeControl} from '../analysis/game-quality-service.js';
import {significantMistake,tacticalPunishment,worthwhileTacticalLine,type SavedMoveAssessment} from '../analysis/tactical-punishment.js';
import {forcedMate,tacticalMotif} from '../games/game-tactical-evidence.js';
import {learningCohort} from './learning-cohort.js';


export type RecognitionPosition = {
  fen:string; gameId:string; runId:string; ply:number; kind:RecognitionKind;
  line:string[]; acceptedMoves:string[]; focusMatch:boolean;
};
type Game = Parameters<typeof learningCohort>[0] & {id:string;run:string;played_at:string;headers_json:string;player_color:Color};
type Line = {uci:string;cp:number|null;mate:number|null;pv:string;depth:number};
type Decision = SavedMoveAssessment & {
  ply:number;uci:string;before:string;after:string;from_position_id:string;to_position_id:string;
};
const positionKey=(fen:string)=>fen.split(' ').slice(0,4).join(' ');
const standardFen=new Chess().fen();

export function recognitionMove(board:Chess,uci:string) {
  if(!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error('Choose a legal chess move.');
  return board.move({from:uci.slice(0,2),to:uci.slice(2,4),...(uci[4]?{promotion:uci[4]}:{})});
}

function legalLine(fen:string,line:Line):string[]|null {
  try {
    const moves:unknown=JSON.parse(line.pv);
    if(!Array.isArray(moves)||moves[0]!==line.uci) return null;
    const board=new Chess(fen);
    return moves.map(uci=>recognitionMove(board,uci).san);
  } catch {
    return null;
  }
}

/** A control requires several legal, near-equal Stockfish lines and a tempting capture.
 * The label refers to this analysis budget, so missing or shallow proof is ineligible.
 */
export function quietRecognitionLine(fen:string,lines:Line[]):string[]|null {
  if(lines.length<3||!new Chess(fen).moves({verbose:true}).some(move=>move.captured)) return null;
  const examples=lines.slice(0,3).map(line=>{
    if(line.depth<12||line.cp===null||Math.abs(line.cp)>80||line.mate!==null) return null;
    if(tacticalPunishment(fen,fen,line.uci,line.pv,line.mate)) return null;
    return legalLine(fen,line);
  });
  return examples.every(line=>line&&line.length>=4)?examples[0]!.slice(0,3):null;
}

export function recognitionPositions(db:SqliteDatabase,profile:string,plan:LearningFocusPlan,excludedGames:Set<string>,previousFens:string[]):RecognitionPosition[] {
  // Track board identity as well as game identity. A different export or a
  // transposition from a previously opened trainer/game does not make a board new.
  const seen=new Set(previousFens.map(positionKey));
  const exposed=db.prepare(`
    WITH exposed(game_id) AS (
      SELECT game_id FROM game_review_snapshots WHERE profile_id=?
      UNION
      SELECT ti.game_id FROM training_items ti JOIN training_attempts ta ON ti.id=ta.item_id WHERE ti.profile_id=?
    )
    SELECT p.fen FROM exposed JOIN positions p ON p.game_id=exposed.game_id
  `).pluck().all(profile,profile) as string[];
  for(const fen of exposed) seen.add(positionKey(fen));
  const games=(db.prepare(`
    SELECT g.id,g.played_at,g.player_color,g.headers_json,ar.id AS run,
      ar.engine_name,ar.engine_version,ar.depth,ar.multipv,ar.threads,ar.hash_mb,
      (SELECT rule_version FROM game_move_quality WHERE run_id=ar.id LIMIT 1) AS rule_version
    FROM games g JOIN analysis_runs ar ON ar.game_id=g.id
    WHERE g.profile_id=? AND g.initial_fen=? AND g.result!='*' AND julianday(g.played_at)<=julianday(?)
      AND ar.id=(SELECT id FROM analysis_runs WHERE game_id=g.id AND status='completed' ORDER BY completed_at DESC,rowid DESC LIMIT 1)
    ORDER BY g.played_at DESC,g.id LIMIT 100
  `).all(profile,standardFen,new Date().toISOString()) as Game[]).filter(game=>
    !excludedGames.has(game.id)&&learningCohort(game)===plan.cohort&&timeControl(game.headers_json)===plan.timeControl
    &&(!plan.gameDays||Date.parse(game.played_at)>=Date.now()-plan.gameDays*86400000));
  const decisions=db.prepare(`
    SELECT a.*,m.ply,m.uci,m.from_position_id,m.to_position_id,p.fen AS before,n.fen AS after
    FROM moves m JOIN move_assessments a ON a.move_id=m.id AND a.run_id=?
    JOIN game_move_quality q ON q.move_id=m.id AND q.run_id=a.run_id
    JOIN positions p ON p.id=m.from_position_id JOIN positions n ON n.id=m.to_position_id
    WHERE m.game_id=? AND m.mover_color=? AND m.ply>=5
    ORDER BY a.meaningful DESC,q.chance_loss DESC,m.ply LIMIT 50
  `);
  const getLines=db.prepare(`
    SELECT el.move_uci AS uci,el.centipawns_white AS cp,el.mate_in_white AS mate,el.pv_uci_json AS pv,pa.depth
    FROM position_analyses pa JOIN engine_lines el ON el.position_analysis_id=pa.id
    WHERE pa.run_id=? AND pa.position_id=? ORDER BY el.rank
  `);
  const savedMateLimit=Number(db.prepare('SELECT value FROM app_state WHERE key=?').pluck().get(`practice_mate:${profile}`)??2);
  const maxMate=Number.isInteger(savedMateLimit)&&savedMateLimit>=1&&savedMateLimit<=4?savedMateLimit:2;
  const pool:Record<RecognitionKind,RecognitionPosition[]>={opportunity:[],threat:[],quiet:[]};
  let mateChecks=0;
  let positionsLeft=1600;
  for(const game of games) {
    for(const move of decisions.all(game.run,game.id,game.player_color) as Decision[]) {
      if(--positionsLeft<0) break;
      const significant=significantMistake(move,game.player_color);
      for(const [fen,position,kind,ply] of [
        [move.before,move.from_position_id,'opportunity',move.ply-1],
        [move.after,move.to_position_id,'threat',move.ply],
      ] as const) {
        if(seen.has(positionKey(fen))) continue;
        const lines=getLines.all(game.run,position) as Line[];
        const best=lines[0];
        if(!best) continue;
        if(!significant) {
          if(pool.quiet.length>=8||pool.quiet.some(candidate=>candidate.gameId===game.id)||kind!=='opportunity'||move.classification!=='good') continue;
          const line=quietRecognitionLine(fen,lines);
          if(line) pool.quiet.push({fen,gameId:game.id,runId:game.run,ply,kind:'quiet',line,acceptedMoves:[],focusMatch:false});
          continue;
        }
        if(pool[kind].length>=12||pool[kind].some(candidate=>candidate.gameId===game.id)) continue;
        const side=fen.split(' ')[1]==='w'?'white':'black';
        const choices=lines.flatMap(line=>{
          if(kind==='opportunity'&&line.uci===move.uci) return [];
          if(!worthwhileTacticalLine({centipawnsWhite:best.cp,mateInWhite:best.mate},{centipawnsWhite:line.cp,mateInWhite:line.mate},side)) return [];
          const proof=tacticalPunishment(move.before,fen,line.uci,line.pv,line.mate);
          if(!proof) return [];
          if(proof.kind==='material'&&(line.cp===null||line.cp*(side==='white'?1:-1)<80)) return [];
          if(proof.kind==='forced_mate'&&(proof.mateIn>maxMate||++mateChecks>12||forcedMate(fen,line.uci,proof.mateIn,1500)!==true)) return [];
          const motif=tacticalMotif(fen,line,proof);
          const key=`${kind==='opportunity'?'attack':'defend'}:${motif==='fork'?'fork':proof.kind}`;
          const san=legalLine(fen,line);
          return san?[{uci:line.uci,focusMatch:key===plan.focus?.id,san:san.slice(0,5)}]:[];
        }).sort((a,b)=>Number(b.focusMatch)-Number(a.focusMatch));
        if(choices[0]) pool[kind].push({fen,gameId:game.id,runId:game.run,ply,kind,line:choices[0].san,
          acceptedMoves:choices.map(choice=>choice.uci),focusMatch:choices[0].focusMatch});
      }
    }
    if(positionsLeft<0) break;
  }
  const tactics=[...pool.opportunity,...pool.threat].sort((a,b)=>Number(b.focusMatch)-Number(a.focusMatch));
  // Keep the core pair backed by different games and prefer a second perspective.
  for(const tactic of tactics.filter(candidate=>candidate.focusMatch)) {
    const quiet=pool.quiet.find(candidate=>candidate.gameId!==tactic.gameId&&positionKey(candidate.fen)!==positionKey(tactic.fen));
    if(!quiet) continue;
    const other=tactics.find(candidate=>candidate.kind!==tactic.kind&&candidate.gameId!==tactic.gameId&&candidate.gameId!==quiet.gameId
      &&positionKey(candidate.fen)!==positionKey(tactic.fen)&&positionKey(candidate.fen)!==positionKey(quiet.fen));
    return other?[tactic,quiet,other]:[tactic,quiet];
  }
  return [];
}
