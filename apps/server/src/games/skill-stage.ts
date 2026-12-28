import type {SkillStage} from '../../../../packages/contracts/src/api.js';

// Chronological, comparable games only. These are conservative coaching rules,
// not skill ratings or significance tests. A quiet week contributes no games.
export function skillStage(studied:boolean,before:boolean[],after:boolean[],uncertain=false):SkillStage{
  if(!studied)return 'Identified';
  if(uncertain)return 'Training';
  let clean=0,returning=false;
  for(const flagged of after){
    if(flagged&&clean>=10)returning=true;
    clean=flagged?0:clean+1;
    if(clean>=10)returning=false;
  }
  if(returning)return 'Recurring';
  if(clean>=20)return 'Maintenance';
  if(clean>=10)return 'Under control';
  const baseline=before.slice(-20),recent=after.slice(-20);
  if(baseline.length>=10&&recent.length>=10&&baseline.filter(Boolean).length>=2
    &&recent.filter(Boolean).length/recent.length<baseline.filter(Boolean).length/baseline.length)return 'Improving';
  return 'Training';
}

export const coachingAdvice:Record<SkillStage,string>={
  Identified:'Study an example, then try the position without seeing the answer.',
  Training:'Practise the position and check for the same warning sign in your next game.',
  Improving:'The pattern appeared less often. Try a delayed review before changing focus.',
  'Under control':'Ten or more games without a new flag. Check recognition on unfamiliar boards.',
  Maintenance:'Twenty or more games without a new flag. Keep spaced reviews and focus elsewhere.',
  Recurring:'This returned after at least ten clear games. Revisit the latest example first.'
};
