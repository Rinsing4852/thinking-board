import type {TodayCounts} from '../../../../packages/contracts/src/api';

export function TodaySummary({counts}:{counts:TodayCounts}){
  return <div className="today-counts" aria-live="polite">
    <strong>Reviewed today</strong>
    <span>{counts.exercises} thinking {counts.exercises===1?'exercise':'exercises'} · {counts.decisions} game {counts.decisions===1?'error':'errors'}</span>
    <span>{counts.openings} opening {counts.openings===1?'review':'reviews'} · {counts.lessons} {counts.lessons===1?'lesson':'lessons'}</span>
  </div>;
}
