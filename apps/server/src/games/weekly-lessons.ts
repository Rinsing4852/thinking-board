import {focusTransfer,type TransferGame} from '../training/focus-transfer.js';
import type {GameQualitySource,WeeklyExample,WeeklyLesson} from '../../../../packages/contracts/src/api.js';
import type {SqliteDatabase} from '../db/database.js';
import {mateLimit} from '../training/mate-preference.js';
import {positionKey} from '../training/practice-diversity.js';
import {boundedMateVerifier} from './game-tactical-evidence.js';
import {weeklyEvidence} from './game-coaching.js';

type Sample={game:Omit<TransferGame,'run_id'>;source:GameQualitySource;runId:string|null;recent:boolean};
type Hit=ReturnType<typeof weeklyEvidence>[number]&{source:GameQualitySource;recent:boolean};
type History={fen:string;first:WeeklyExample['first'];lastAt:string|null;dueAt:string};

export function weeklyLessons(db:SqliteDatabase,profile:string,sample:Sample[]){
  const verify=boundedMateVerifier(8,1000),limit=mateLimit(db,profile);
  const groups=new Map<string,Hit[]>();
  const comparable=sample.flatMap(({game,runId})=>runId?[{...game,run_id:runId}]:[]);
  const uncheckedGames=new Map<string,Set<string>>();
  let limited=false;
  for(const {source,runId,recent} of sample){
    if(!runId){limited=true;continue;}
    const unchecked=new Set<string>();
    for(const hit of weeklyEvidence(db,profile,runId,source.playerColor,limit,verify,unchecked)){
      const hits=groups.get(hit.id)??[];
      hits.push({...hit,source,recent});
      groups.set(hit.id,hits);
    }
    for(const id of unchecked){
      limited=true;
      const missing=uncheckedGames.get(id)??new Set<string>();
      missing.add(source.gameId);
      uncheckedGames.set(id,missing);
    }
  }
  const history=db.prepare(`SELECT p.fen,rs.due_at AS dueAt,
    (SELECT outcome FROM training_attempts WHERE item_id=b.item_id AND answered_at IS NOT NULL
      AND abandoned_at IS NULL ORDER BY answered_at,rowid LIMIT 1) AS first,
    MAX(a.answered_at) AS lastAt
    FROM blunder_check_items b JOIN review_states rs ON rs.item_id=b.item_id
    JOIN positions p ON p.id=CASE WHEN json_extract(b.evidence_json,'$.exerciseKind')='safety'
      THEN b.after_candidate_position_id ELSE b.before_position_id END
    LEFT JOIN training_attempts a ON a.item_id=b.item_id AND a.abandoned_at IS NULL
    WHERE b.item_id=? AND EXISTS(SELECT 1 FROM acceptable_responses WHERE item_id=b.item_id)
    GROUP BY b.item_id`);
  const lessons:WeeklyLesson[]=[];
  const severity=new Map<string,number>();
  for(const hits of groups.values()){
    const current=hits.filter(h=>h.recent).sort((a,b)=>b.priority-a.priority||b.loss-a.loss);
    const lead=current[0]??hits[0]!;
    const cards=hits.flatMap(h=>h.itemId?[{id:h.itemId,game_id:h.source.gameId}]:[]);
    const transfer=focusTransfer(db,comparable,cards,profile,undefined,uncheckedGames.get(lead.id));
    // Keep last week's studied pattern visible even when it hasn't recurred.
    if(!current.length&&!transfer)continue;
    severity.set(lead.id,lead.priority);
    const games=new Set(current.map(h=>h.source.gameId));
    const examples:WeeklyExample[]=[],boards=new Set<string>(),used=new Set<string>();
    const candidates=(current.length?current:hits).map(hit=>{
      const record=hit.itemId?history.get(hit.itemId) as History|undefined:undefined;
      return {hit,record};
    });
    // One decision per game and board. Stable selection across reloads and answers.
    for(const {hit,record} of candidates.sort((a,b)=>Number(!!b.record)-Number(!!a.record))){
      const {source,ply}=hit;
      if(used.has(source.gameId))continue;
      if(record){
        const key=positionKey(record.fen);
        if(boards.has(key))continue;
        boards.add(key);
      }
      used.add(source.gameId);
      examples.push({comparison:hit.comparison,gameId:source.gameId,opponent:source.playerColor==='white'?source.black:source.white,
        color:source.playerColor,moveNumber:Math.ceil(ply/2),ply,itemId:record?hit.itemId:null,
        first:record?.first??null,lastAt:record?.lastAt??null,dueAt:record?.dueAt??null});
      if(examples.length===3)break;
    }
    const matched=new Set(hits.map(h=>h.source.gameId));
    lessons.push({id:lead.id,title:lead.title,habit:lead.habit,games:games.size,examples,
      previousGames:new Set(hits.filter(h=>!h.recent).map(h=>h.source.gameId)).size,
      later:transfer?{games:transfer.after.games,matches:transfer.after.gameIds.filter(id=>matched.has(id)).length,
        color:transfer.playerColor,moves:transfer.after.ownMoves,errors:transfer.after.errorsPer100Moves,
        before:transfer.before.errorsPer100Moves,beforeMoves:transfer.before.ownMoves}:null});
  }
  // Count games, never raw repetitions of one hanging piece.
  lessons.sort((a,b)=>b.games-a.games||severity.get(b.id)!-severity.get(a.id)!||Number(b.examples.some(e=>e.itemId))-Number(a.examples.some(e=>e.itemId)));
  return {lessons,limited};
}
