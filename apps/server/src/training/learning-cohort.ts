import {createHash} from 'node:crypto';

export const learningCohort=(row:{engine_name:string;engine_version:string;depth:number;multipv:number;threads:number;hash_mb:number;rule_version:string|null})=>
 createHash('sha256').update(JSON.stringify([row.engine_name,row.engine_version,row.depth,row.multipv,row.threads,row.hash_mb,row.rule_version])).digest('hex').slice(0,20);
