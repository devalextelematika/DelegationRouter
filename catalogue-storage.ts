import type {BbPluginApi} from '@get-bb/plugin-sdk';
import {profileIdSchema,legacyProfileIdSchema,catalogueSelectionSchema,type ResultContract} from './profile-contracts.js';
export type Database=ReturnType<BbPluginApi['storage']['database']>;
export type Operation={profile:string|null;result_contract?:string|null;applied_config_json?:string|null;execution_state:string;manager_id:string;project_id?:string|null;worker_environment_id?:string|null;provider_id?:string|null;model?:string|null;reasoning_level?:string|null;service_tier?:string|null};
export function operationContract(row:Operation):ResultContract|null{
  if(row.result_contract!=='legacy-research-v1' && row.result_contract!=='text-v1' && row.result_contract!=='text-v2')return null;
  if(!profileIdSchema.safeParse(row.profile).success)return null;
  try{
    const snapshot=row.applied_config_json?JSON.parse(row.applied_config_json):null;
    if(snapshot?.snapshotVersion===4 || snapshot?.snapshotVersion===5){
      if(snapshot.snapshotVersion===4 && (!legacyProfileIdSchema.safeParse(row.profile).success || row.result_contract==='text-v2'))return null;
      if(snapshot.snapshotVersion===5 && (legacyProfileIdSchema.safeParse(row.profile).success || row.result_contract==='text-v1'))return null;
      if(snapshot.result_contract!==row.result_contract || snapshot.profileId!==row.profile || !snapshot.profile || !catalogueSelectionSchema.safeParse(snapshot.selection).success || !['PREAUTHORIZED','EXPLICIT_REQUIRED'].includes(snapshot.consentMode) || !Number.isInteger(snapshot.revision) || snapshot.revision<0)return null;
      if(snapshot.managerId!==row.manager_id || typeof snapshot.projectId!=='string' || typeof snapshot.environmentId!=='string' || snapshot.profile.profileId!==row.profile || snapshot.scope?.profile!==row.profile)return null;
      if(row.project_id!==undefined && row.project_id!==snapshot.projectId || row.worker_environment_id!==undefined && row.worker_environment_id!==snapshot.environmentId)return null;
      for(const [column,key] of [['provider_id','providerId'],['model','model'],['reasoning_level','reasoningLevel'],['service_tier','serviceTier']] as const)if(row[column]!==undefined && (row[column]??null)!==(snapshot.selection[key]??null))return null;
    }else if(row.result_contract==='text-v1' || row.result_contract==='text-v2' || !legacyProfileIdSchema.safeParse(row.profile).success || snapshot?.snapshotVersion!==undefined && snapshot.snapshotVersion!==3)return null;
  }catch{return null;}
  return row.result_contract;
}
export function migrateV4(db:Database){
  db.transaction(()=>{
    const version=db.pragma('user_version',{simple:true}) as number;
    if(version>4)throw new Error('unsupported_ledger_version');
    if(version<3)throw new Error('legacy_migration_required');
    if(version===3){
      db.exec('ALTER TABLE research_tasks ADD COLUMN result_contract TEXT');
      db.exec("UPDATE research_tasks SET result_contract='legacy-research-v1'; CREATE TABLE delegation_profiles(profile_id TEXT PRIMARY KEY,profile_json TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0)); PRAGMA user_version=4;");
    }
    // A partial or externally corrupted v4 schema never permits admissions.
    db.prepare('SELECT profile_id,profile_json,revision FROM delegation_profiles LIMIT 0').all();
    db.prepare('SELECT result_contract FROM research_tasks LIMIT 0').all();
  }).immediate();
}
