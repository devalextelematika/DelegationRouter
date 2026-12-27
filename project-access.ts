import {z} from 'zod';
import {outageSchema} from './model-fallback.js';
import {definitionSchema,overrideSchema,guidSchema,type ProfileOverride} from './unified-contracts.js';

export const policySchema=z.object({
  enabled:z.boolean(),mode:z.enum(['inherit','all','none']),revision:z.number().int().nonnegative()
}).strict();
/** Which root threads may delegate in a project; 'default' follows the common rule in Settings. */
export const accessRuleSchema=z.object({
  mode:z.enum(['default','all','selected']),ids:z.array(z.string().min(1)).max(100)
}).strict();
export type AccessRule=z.infer<typeof accessRuleSchema>;
export const assignmentSchema=z.enum(['inherit','on','off']);
export type Assignment=z.infer<typeof assignmentSchema>;
/** One project as seen from a profile, enough to show and change its assignment. */
export const profileProjectSchema=z.object({
  projectId:z.string().min(1),name:z.string(),open:z.boolean(),mode:policySchema.shape.mode,
  assignment:assignmentSchema,ownModel:z.string().nullable(),revision:z.number().int().nonnegative()
}).strict();
export type ProfileProject=z.infer<typeof profileProjectSchema>;
export const assignmentChangeSchema=z.object({
  projectId:z.string().min(1),revision:z.number().int().nonnegative(),assignment:assignmentSchema
}).strict();
export type AssignmentChange=z.infer<typeof assignmentChangeSchema>;
export const rowSchema=z.object({
  profile:definitionSchema, enabled:z.boolean(), all:z.boolean(), selected:z.boolean(),
  patch:overrideSchema
}).strict();
export const projectViewSchema=z.object({
  projectId:z.string().min(1),token:z.string(),policy:policySchema,rows:z.array(rowSchema)
}).strict();
/** The project page: policy.enabled is the only Router switch, access holds its thread rule. */
export const projectSettingsSchema=projectViewSchema.extend({
  access:accessRuleSchema,damaged:z.boolean(),
  common:z.object({restricted:z.boolean(),all:z.boolean(),count:z.number().int().nonnegative()}).strict()
}).strict();
export type ProjectSettings=z.infer<typeof projectSettingsSchema>;
export const projectSaveSchema=z.object({
  projectId:z.string().min(1),token:z.string(),policy:policySchema,access:accessRuleSchema.optional(),
  rows:z.array(z.object({id:guidSchema,patch:overrideSchema}).strict())
}).strict();
export type ProjectView=z.infer<typeof projectViewSchema>;
export type ProjectRow=z.infer<typeof rowSchema>;
export type Policy=z.infer<typeof policySchema>;
export function assignment(row:Pick<ProjectRow,'patch'|'selected'>):Assignment{
  return row.patch.assignment??(row.patch.enabled===false?'off':row.selected?'on':'inherit');
}
export function assigned(mode:Policy['mode'],row:Pick<ProjectRow,'patch'|'selected'|'all'>){
  const value=assignment(row);
  return value==='inherit'?(mode==='inherit'?row.all:mode==='all'):value==='on';
}
export function workerText(base:string,patch:ProfileOverride){
  return patch.workerAppend!==undefined?[base,patch.workerAppend].filter(Boolean).join('\n\n'):patch.workerInstructions??base;
}
export const groups={
  assignments:['assignment'],models:['selection'],
  instructions:['workerInstructions','workerAppend','managerInstructions','expectedOutput'],
  advanced:['maxConcurrentWorkers','waitSeconds','consentMode']
} as const;
export type Group=keyof typeof groups;
/** Why a saved profile cannot be launched anywhere, first obstacle only. */
export const profileStatusSchema=z.object({
  profileId:guidSchema,projects:z.number().int().nonnegative(),
  reason:z.enum(['profile_off','model_not_configured','not_assigned','projects_closed','unavailable']).nullable(),
  /** Set while launches use the fallback model instead of the base one. */
  fallback:outageSchema.nullish()
}).strict();
export type ProfileStatus=z.infer<typeof profileStatusSchema>;
/** Why a profile cannot be launched in one project now. */
export const projectBlockSchema=z.enum(['not_assigned','project_closed','model_not_configured','unavailable']);
export type ProjectBlock=z.infer<typeof projectBlockSchema>;
export const statCatalogueSchema=z.object({
  profiles:z.array(z.object({
    profileId:z.string(),name:z.string(),deleted:z.boolean(),
    reason:profileStatusSchema.shape.reason,blocked:z.record(z.string(),projectBlockSchema)
  }).strict()),
  projects:z.array(z.object({id:z.string(),name:z.string()}).strict())
}).strict();
export type StatCatalogue=z.infer<typeof statCatalogueSchema>;
export function copyProject<T extends ProjectView>(target:T,source:ProjectView,keys:Group[]):T{
  const byId=new Map(source.rows.map(row=>[row.profile.profileId,row]));
  const policy={...target.policy};
  if(keys.includes('assignments'))policy.mode=source.policy.mode;
  const rows=target.rows.map(row=>{
    const from=byId.get(row.profile.profileId);
    if(!from)throw new Error('Profile library changed. Refresh first.');
    const patch={...row.patch};
    for(const group of keys)for(const key of groups[group]){
      delete patch[key];
      if(key==='assignment')patch.assignment=assignment(from);
      else if(from.patch[key]!==undefined)Object.assign(patch,{[key]:from.patch[key]});
    }
    return {...row,patch};
  });
  return { ...target,policy,rows };
}
