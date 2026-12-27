import {z} from 'zod';
import {catalogueSelectionSchema,profileSettingsSchema} from './profile-contracts.js';

const text=(max:number,min=0)=>z.string().trim().min(min).max(max);
export const guidSchema=z.uuid().transform(value=>value.toLowerCase());
export const definitionSchema=z.object({
  schemaVersion:z.literal(2),profileId:guidSchema,code:text(64).default(''),
  name:text(80,1),description:text(2000),managerInstructions:text(2000).default(''),
  workerInstructions:text(2000),expectedOutput:text(2000),
  selection:catalogueSelectionSchema.nullable().default(null),
  waitSeconds:z.number().int().min(0).max(86400).optional(),
  maxConcurrentWorkers:z.number().int().min(1).max(2147483647).default(1),
}).strict();
export type Definition=z.infer<typeof definitionSchema>;
export const editableFields=['code','name','description','managerInstructions','workerInstructions','expectedOutput','selection','maxConcurrentWorkers'] as const;
export const editableFieldSchema=z.enum(editableFields);
export type EditableField=typeof editableFields[number];
export const overrideSchema=z.object({
  assignment:z.enum(['inherit','on','off']).optional(),
  waitSeconds:z.number().int().min(0).max(86400).optional(),
  workerAppend:text(2000).optional(),
  enabled:z.boolean().optional(),accessMode:z.enum(['INDEPENDENT','PROJECT_READ']).optional(),
  selection:catalogueSelectionSchema.nullable().optional(),maxConcurrentWorkers:z.number().int().positive().max(2147483647).optional(),
  consentMode:z.enum(['PREAUTHORIZED','EXPLICIT_REQUIRED']).optional(),
  description:text(2000).optional(),managerInstructions:text(2000).optional(),
  workerInstructions:text(2000).optional(),expectedOutput:text(2000).optional(),
 }).strict().refine(p=>p.workerAppend===undefined || p.workerInstructions===undefined,'Choose append or replace');
export type ProfileOverride=z.infer<typeof overrideSchema>;
const legacyCommonSchema=z.object({enabled:z.boolean(),accessMode:z.enum(['INDEPENDENT','PROJECT_READ']),legacyRouting:z.boolean().default(true),omitted:z.array(z.enum(['description','managerInstructions','workerInstructions','expectedOutput','maxConcurrentWorkers','consentMode']))}).strict();
export const metadataSchema=z.object({
  origin:z.enum(['user','vendor']),vendorVersion:z.number().int().positive().nullable(),
  baseline:definitionSchema.nullable(),skippedVersion:z.number().int().positive().nullable(),
  cloneSource:z.object({profileId:guidSchema,version:z.number().int().positive().nullable(),revision:z.number().int().positive()}).strict().nullable(),
  deleted:z.boolean(),legacyCommon:legacyCommonSchema.nullable(),
}).strict();
export const unifiedRecordSchema=z.object({profile:definitionSchema,settings:profileSettingsSchema,revision:z.number().int().positive(),metadata:metadataSchema}).strict();
export type UnifiedRecord=z.infer<typeof unifiedRecordSchema>;
export const vendorSchema=z.object({whatsNew:z.array(text(300,1)).max(10).optional(),version:z.number().int().positive(),profile:definitionSchema}).strict();
export type VendorProfile=z.infer<typeof vendorSchema>;
export const freshSettings=()=>({enabled:false,projects:{mode:'selected' as const,ids:[] as string[]},consentMode:'PREAUTHORIZED' as const});
export const freshMetadata=():UnifiedRecord['metadata']=>({origin:'user',vendorVersion:null,baseline:null,skippedVersion:null,cloneSource:null,deleted:false,legacyCommon:null});

function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)]));
  return value;
}
export const equalValue=(a:unknown,b:unknown)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
export function compareVendor(base:Definition|null,local:Definition,next:Definition){
  return editableFields.map(field=>{
    const current=local[field],available=next[field],previous=base?.[field]??null;
    const status:'same'|'conflict'|'incoming'|'local'=equalValue(current,available)?'same':!base?'conflict':equalValue(current,base[field])?'incoming':equalValue(available,base[field])?'local':'conflict';
    return {field,base:previous,current,available,status};
  });
}

// A supplier update can change only authored text. Execution settings are local.
export const templateFields:readonly EditableField[]=['name','description','managerInstructions','workerInstructions','expectedOutput'];
export function templateChanges(record:UnifiedRecord,vendor:VendorProfile){
  return compareVendor(record.metadata.baseline,record.profile,vendor.profile)
    .filter(c=>templateFields.includes(c.field));
}
export function hasTemplateUpdate(record:UnifiedRecord,vendor:VendorProfile){
  const m=record.metadata;
  return !m.deleted && m.origin==='vendor' && (m.vendorVersion??0)<vendor.version &&
    m.skippedVersion!==vendor.version && templateChanges(record,vendor).some(c=>c.status==='incoming'||c.status==='conflict');
}
