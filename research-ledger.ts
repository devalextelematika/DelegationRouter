import { randomUUID } from 'node:crypto';
import type { BbPluginApi } from '@get-bb/plugin-sdk';
import {operationContract} from './catalogue-storage.js';
import {profileIdSchema,type ResultContract} from './profile-contracts.js';

type Database=ReturnType<BbPluginApi['storage']['database']>;
export function researchAvailability(db:Database,managerId:string,limit:number,profileId='RESEARCH'){
  const blocker=db.prepare("SELECT task_id FROM research_tasks WHERE execution_state='legacy_unresolved' AND (manager_id=? OR manager_id IS NULL OR manager_id='' OR manager_id='unknown') LIMIT 1").get(managerId);
  const hasAliases=!!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='profile_aliases'").get();
  const canonical=(id:string)=>hasAliases?(db.prepare('SELECT profile_id FROM profile_aliases WHERE alias=?').get(id) as {profile_id:string}|undefined)?.profile_id??id.toLowerCase():id;
  const occupancy=(db.prepare("SELECT profile FROM research_tasks WHERE manager_id=? AND execution_state IN ('reserved','starting','running','unknown')").all(managerId) as {profile:string}[]).filter(row=>row.profile && canonical(row.profile)===canonical(profileId)).length;
  const invalid=(db.prepare("SELECT * FROM research_tasks WHERE execution_state IS NULL OR execution_state NOT IN ('finished','not_started')").all() as any[]).some(row=>(!['reserved','starting','running','unknown'].includes(row.execution_state) || !operationContract(row)) && (row.manager_id===managerId || !row.manager_id || row.manager_id==='unknown'));
  if(blocker || invalid)return {ok:false as const,code:'legacy_reconciliation_required',occupancy,limit};
  if(occupancy>=limit)return {ok:false as const,code:'profile_capacity_reached',occupancy,limit};
  return {ok:true as const,occupancy,limit};
}
export function reserveResearch(db:Database,input:{managerId:string;projectId:string;environmentId:string;limit:number;snapshot:string;providerId:string;model:string;reasoningLevel:string;serviceTier?:string;profileId?:string;resultContract:ResultContract}) {
  return db.transaction(()=>{
    if(!profileIdSchema.safeParse(input.profileId??'RESEARCH').success || !operationContract({profile:input.profileId??'RESEARCH',result_contract:input.resultContract,applied_config_json:input.snapshot,manager_id:input.managerId,execution_state:'reserved'}))throw new Error('invalid_operation_contract');
    const available=researchAvailability(db,input.managerId,input.limit,input.profileId);
    if(!available.ok)return available;
    const id=randomUUID();
    db.prepare(`INSERT INTO research_tasks(task_id,manager_id,project_id,state,execution_state,result_state,created_at,updated_at,worker_environment_id,provider_id,model,reasoning_level,service_tier,workspace_mode,profile,applied_config_json,reconciliation_required,result_contract)
      VALUES (?,?,?,'reserved','reserved','pending',datetime('now'),datetime('now'),?,?,?,?,?,'INDEPENDENT',?,?,0,?)`)
      .run(id,input.managerId,input.projectId,input.environmentId,input.providerId,input.model,input.reasoningLevel,input.serviceTier??null,input.profileId??'RESEARCH',input.snapshot,input.resultContract);
    return {ok:true as const,id,occupancy:available.occupancy+1,limit:input.limit};
  }).immediate();
}
