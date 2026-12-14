import type {FocusTransfer as Transfer,PersonalLearningPlan,PlanMeasure} from '../../../../packages/contracts/src/api';
import {FocusTransfer} from './FocusTransfer';
const date=(value:string)=>new Date(value).toLocaleDateString();
function sample(group:PlanMeasure){
 const range=(value:PlanMeasure['learnerRatings'])=>value?`${value.min}–${value.max} (${value.known}/${group.games} known)`:'unknown';
 return `${group.games} games · ${group.ownMoves} own moves · ${date(group.from!)}–${date(group.to!)}. Your rating ${range(group.learnerRatings)}; opponents ${range(group.opponentRatings)}.`;
}
export function PersonalPlanDetails({plan,transfer}:{plan:PersonalLearningPlan|null|undefined;transfer?:Transfer|null|undefined}){
 if(!plan)return null;
 const groupLabel=(group:PlanMeasure)=>`${group.source==='chesscom'?'Chess.com':group.source==='lichess'?'Lichess':'PGN / unknown'} · ${group.playerColor}`;
 const rows=(label:string,groups:PlanMeasure[])=>groups.map(group=><tr key={`${label}:${group.source}:${group.playerColor}`}><th>{label} · {groupLabel(group)}</th><td>{group.errorsPer100Moves??'—'}</td><td>{group.blunders}</td><td>{group.games} games · {group.ownMoves} own moves</td></tr>);
 const recognition=plan.recognition;
 const recognitionTotal=recognition.tactical+recognition.quietBoards;
 return <details><summary>Saved plan and progress</summary>
  <p><strong>At choice:</strong> {plan.reasonAtChoice}</p>
  <p>{plan.studiedAt?`First study of this plan: ${date(plan.studiedAt)}. Answers and reveals count as study, not mastery.`:'Not studied since choosing this plan.'}</p>
  <h4>Recall after {plan.recall.delayHours} hours</h4>
  {plan.recall.tested
    ? <p>{plan.recall.recalled}/{plan.recall.tested} moves found without a reveal · {plan.recall.revealed} answers shown.</p>
    : <p>{plan.recall.studied} studied · no delayed checks yet.</p>}
  <p>Counts the first check per saved exercise after a full day away from it in recorded practice.</p>
  <h4>Recognition on new boards</h4>
  {recognitionTotal?<p>{recognitionTotal} first answers · {recognition.found}/{recognition.tactical} tactics found · {recognition.missed} tactics missed
    {recognition.threats>0&&` (${recognition.missedThreats} of ${recognition.threats} opponent threats)`}
    {recognition.quietBoards>0&&` · ${recognition.false_alarm}/${recognition.quietBoards} false alarms on quiet boards`}
    {recognition.unsure>0&&` · ${recognition.unsure} unsure`}.</p>:<p>No recognition checks yet.</p>}
  <h4>Does it carry over to games?</h4>
  {transfer?<FocusTransfer data={transfer} embedded/>:<p>{plan.evidenceStatus==='superseded'?'Refresh the focus evidence for a current comparison.':'A comparison will appear after a recorded study of this plan and eligible game analysis.'}</p>}
  <details><summary>Baseline saved when you chose this focus</summary>
    <div className="quality-table-wrap"><table className="quality-trends-table"><caption>Serious errors at choice</caption><thead><tr><th>Sample</th><th>Errors / 100 own moves</th><th>Blunders</th><th>Sample size</th></tr></thead><tbody>{rows('At choice',plan.baseline.groups)}</tbody></table></div>
    {plan.baseline.groups.map(group=><p key={groupLabel(group)}><strong>{groupLabel(group)}:</strong> {sample(group)}</p>)}
    <p>{plan.baseline.excludedGames} games excluded at choice for incomplete or uncertain evidence.</p>
  </details>
  {plan.history.length>0&&<><h4>Previous focuses</h4><ul>{plan.history.map(item=><li key={item.id}>{item.title} · {date(item.chosenAt)} · {item.studiedAt?'recorded study':'no recorded study'}</li>)}</ul></>}
 </details>;
}
