export const areas=['review','opening','weekly','plan'] as const;
export type Area=typeof areas[number];
export const areaNames:Record<Area,string>={
  review:'Game review',opening:'Opening moves',weekly:'Weekly coaching',plan:'Training plan'
};
export const defaults:Record<Area,string>={
  review:'Prioritise the warning sign I could spot before moving. Check immediate threats, loose pieces and forcing replies first.',
  opening:'Prioritise the purpose of the move. Look for central control, piece development, king safety and the opponent’s reply.',
  weekly:'Prioritise one habit that addresses the most frequent serious error. Treat a single example as provisional.',
  plan:'Choose the most useful next action for reducing repeated mistakes. Prefer due recall and a practical checking habit.'
};
export type Revision={prompt:string;model:string;version:number};
export type Rating={baseline:number;score:number;critical:boolean};
export type OpenAIUsage={period:string;used:number;limit:number;issue:string|null;model:string};
export type Advice={cloud?:{confirmation:string;prompt:string;cached:boolean;remaining:number};notice?:string;san:string;facts:string[];enabled:boolean;selected:boolean;ticket?:string;model?:string;baseline?:string};
export type Report={model:string;count:number;mean:number;gain:number;critical:number};
export type Settings={openai:OpenAIUsage|null;profileId:string;models:string[];areas:Record<Area,Revision & {
  history:Revision[];reports:Report[];recommendation:string|null
}>};
