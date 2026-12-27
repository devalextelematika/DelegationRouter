import { z } from 'zod';
import { legacyProjectConfigSchema, legacyGlobalConfigSchema } from './legacy-configuration.js';

export const selectionSchema = z.object({
  providerId:z.string().trim().min(1), model:z.string().trim().min(1),
  reasoningLevel:z.string().trim().min(1), serviceTier:z.string().trim().min(1).optional(),
}).strict();
export type Selection = z.infer<typeof selectionSchema>;
export const accessModeSchema=z.enum(['PROJECT_READ','ISOLATED_WORKSPACE','INDEPENDENT']);
const profileText=z.string().trim().max(2000);
export const researchProfileSchema=z.object({
  profileId:z.literal('RESEARCH').default('RESEARCH'),
  enabled:z.boolean(),accessMode:z.enum(['PROJECT_READ','INDEPENDENT']),
  selection:selectionSchema.nullable().default(null),
  maxConcurrentWorkers:z.number().int().positive().optional(),
  consentMode:z.enum(['PREAUTHORIZED','EXPLICIT_REQUIRED']).optional(),
  description:profileText.optional(),managerInstructions:profileText.optional(),
  workerInstructions:profileText.optional(),expectedOutput:profileText.optional(),
}).strict();
export const currentProjectConfigSchema=z.object({
  projectId:z.string().trim().min(1),enabled:z.boolean().default(false),
  managerAccess:z.enum(['all','selected']).default('all'),
  allowedManagers:z.array(z.string().trim().min(1)).max(100).default([]),
  legacyExperimentId:z.string().optional(),
  profiles:z.object({
    RESEARCH:researchProfileSchema,
    CODING:z.object({enabled:z.literal(false),accessMode:z.literal('ISOLATED_WORKSPACE')}).strict(),
    EVIDENCE:z.object({enabled:z.literal(false),accessMode:z.literal('PROJECT_READ'),outputDirectory:z.string().optional()}).strict(),
  }).strict(),
}).strict();
export const currentGlobalConfigSchema=currentProjectConfigSchema.omit({projectId:true,enabled:true}).extend({
  fallbackEnabled:z.boolean().default(false),allowAllRootManagers:z.boolean().default(false),
}).strict();

// One-release read/wire migration. Invalid legacy data is never treated as absent.
export function upgradeConfiguration(value:unknown,global=false):unknown {
  if(!value || typeof value!=='object' || Array.isArray(value))return value;
  if(!('maxActiveWorkers' in value) && !('experimentId' in value) && !('selection' in value))return value;
  const parsed=(global?legacyGlobalConfigSchema:legacyProjectConfigSchema).safeParse(value);
  if(!parsed.success)return value;
  const {selection,maxActiveWorkers,experimentId,profiles,...base}=parsed.data;
  return {...base,legacyExperimentId:experimentId,profiles:{...profiles,RESEARCH:{...profiles.RESEARCH,selection,maxConcurrentWorkers:maxActiveWorkers}}};
}
export const projectConfigSchema=z.preprocess(v=>upgradeConfiguration(v),currentProjectConfigSchema);
export const globalConfigSchema=z.preprocess(v=>upgradeConfiguration(v,true),currentGlobalConfigSchema);
export type ProjectConfig=z.infer<typeof currentProjectConfigSchema>;
export type GlobalConfig=z.infer<typeof currentGlobalConfigSchema>;
export function emptyProjectConfig(projectId:string):ProjectConfig {
  return {projectId,enabled:false,managerAccess:'all',allowedManagers:[],profiles:{
    RESEARCH:{profileId:'RESEARCH',enabled:true,accessMode:'INDEPENDENT',selection:null},
    CODING:{enabled:false,accessMode:'ISOLATED_WORKSPACE'},EVIDENCE:{enabled:false,accessMode:'PROJECT_READ'},
  }};
}
export function emptyGlobalConfig():GlobalConfig {
  const {projectId,enabled,...policy}=emptyProjectConfig('global');
  return {...policy,fallbackEnabled:false,allowAllRootManagers:true,profiles:{...policy.profiles,RESEARCH:{...policy.profiles.RESEARCH,maxConcurrentWorkers:1,description:'Bounded research',workerInstructions:''}}};
}
export function effectiveResearch(project:ProjectConfig,common:GlobalConfig|null){
  const own=project.profiles.RESEARCH,base=common?.profiles.RESEARCH;
  return {
    ...own,
    selection:own.selection ?? (common?.fallbackEnabled?base?.selection:null) ?? null,
    maxConcurrentWorkers:own.maxConcurrentWorkers ?? base?.maxConcurrentWorkers ?? 1,
    consentMode:own.consentMode ?? base?.consentMode ?? 'PREAUTHORIZED',
    description:own.description ?? base?.description ?? 'Bounded research',
    managerInstructions:own.managerInstructions ?? base?.managerInstructions,
    workerInstructions:own.workerInstructions ?? base?.workerInstructions ?? '',
    expectedOutput:own.expectedOutput ?? base?.expectedOutput,
  };
}
export const PROJECT_READ_LIMITATION='PROJECT_READ is unavailable: BB file-read APIs can read files saved on disk in the Manager environment, including uncommitted changes, but this plugin cannot remove the Worker\'s shell/write/CLI capabilities. No read-only sandbox is claimed.';
export const routingSettingsSchema=z.object({mode:z.enum(['normal','advanced']).default('normal'),projectIds:z.array(z.string().trim().min(1)).max(100).refine(ids=>new Set(ids).size===ids.length,'Duplicate project').default([])}).strict();
export type RoutingSettings=z.infer<typeof routingSettingsSchema>;
export const defaultRoutingSettings=():RoutingSettings=>({mode:'normal',projectIds:[]});
