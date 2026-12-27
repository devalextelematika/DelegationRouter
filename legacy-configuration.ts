import { z } from 'zod';

// These are wire shapes, not a provider/model catalogue.
export const selectionSchema = z.object({
  providerId:z.string().trim().min(1), model:z.string().trim().min(1),
  reasoningLevel:z.string().trim().min(1), serviceTier:z.string().trim().min(1).optional(),
}).strict();
export type Selection = z.infer<typeof selectionSchema>;
export const accessModeSchema=z.enum(['PROJECT_READ','ISOLATED_WORKSPACE','INDEPENDENT']);
export const legacyProjectConfigSchema=z.object({
  projectId:z.string().trim().min(1),
  enabled:z.boolean().default(false),
  managerAccess:z.enum(['all','selected']).default('all'),
  allowedManagers:z.array(z.string().trim().min(1)).max(100).default([]),
  experimentId:z.string().regex(/^[a-zA-Z0-9_-]{0,100}$/).default(''),
  maxActiveWorkers:z.literal(1).default(1),
  selection:selectionSchema.nullable().default(null),
  profiles:z.object({
    RESEARCH:z.object({enabled:z.boolean(),accessMode:z.enum(['PROJECT_READ','INDEPENDENT'])}).strict(),
    CODING:z.object({enabled:z.literal(false),accessMode:z.literal('ISOLATED_WORKSPACE')}).strict(),
    EVIDENCE:z.object({enabled:z.literal(false),accessMode:z.literal('PROJECT_READ'),outputDirectory:z.string().optional()}).strict(),
  }).strict(),
}).strict();
export type LegacyProjectConfig=z.infer<typeof legacyProjectConfigSchema>;
export function legacyProjectConfig(projectId:string):LegacyProjectConfig {
  return {projectId,enabled:false,managerAccess:'all',allowedManagers:[],experimentId:'',maxActiveWorkers:1,selection:null,profiles:{
    RESEARCH:{enabled:true,accessMode:'INDEPENDENT'},
    CODING:{enabled:false,accessMode:'ISOLATED_WORKSPACE'},
    EVIDENCE:{enabled:false,accessMode:'PROJECT_READ'},
  }};
}

export const PROJECT_READ_LIMITATION='PROJECT_READ is unavailable: BB file-read APIs can read files saved on disk in the Manager environment, including uncommitted changes, but this plugin cannot remove the Worker\'s shell/write/CLI capabilities. No read-only sandbox is claimed.';

// Ordinary global defaults; there is no single-project compatibility path.
export const legacyGlobalConfigSchema=legacyProjectConfigSchema.omit({projectId:true,enabled:true}).extend({
  fallbackEnabled:z.boolean().default(false),
  allowAllRootManagers:z.boolean().default(false),
}).strict();
export type LegacyGlobalConfig=z.infer<typeof legacyGlobalConfigSchema>;
export function legacyGlobalConfig():LegacyGlobalConfig{
  const {projectId,enabled,...policy}=legacyProjectConfig('global');
  return {...policy,fallbackEnabled:false,allowAllRootManagers:true};
}


export const routingSettingsSchema=z.object({
  mode:z.enum(['normal','advanced']).default('normal'),
  projectIds:z.array(z.string().trim().min(1)).max(100).refine(ids=>new Set(ids).size===ids.length,'Duplicate project').default([]),
}).strict();
export type RoutingSettings=z.infer<typeof routingSettingsSchema>;
export const defaultRoutingSettings=():RoutingSettings=>({mode:'normal',projectIds:[]});
