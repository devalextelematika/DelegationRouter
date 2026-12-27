import {expect,it} from 'vitest';
import {definitionSchema,guidSchema,compareVendor,freshSettings} from './unified-contracts.js';
import {vendorProfiles,RESEARCH_ID} from './vendor-profiles.js';
import {z} from 'zod';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {unifiedRecordSchema,overrideSchema,vendorSchema} from './unified-contracts.js';
it('N0 fixes unique supplier GUIDs and strict portable v2 definitions without local activation',()=>{
  expect(new Set(vendorProfiles.map(v=>v.profile.profileId)).size).toBe(11);
  for(const vendor of vendorProfiles){expect(guidSchema.parse(vendor.profile.profileId)).toBe(vendor.profile.profileId);expect(vendor.profile.selection).toBeNull();expect(()=>definitionSchema.parse({...vendor.profile,enabled:true})).toThrow();}
  expect(freshSettings()).toEqual({enabled:false,projects:{mode:'selected',ids:[]},consentMode:'PREAUTHORIZED'});
  expect(guidSchema.parse(RESEARCH_ID.toUpperCase())).toBe(RESEARCH_ID);
  if(process.env.BB_THREAD_STORAGE){
    mkdirSync(process.env.BB_THREAD_STORAGE,{recursive:true});
    const schemas={ProfileDefinition:definitionSchema,ProfileOverride:overrideSchema,UnifiedRecord:unifiedRecordSchema,VendorProfile:vendorSchema};
    writeFileSync(join(process.env.BB_THREAD_STORAGE,'profile-catalogue-v2.schema.json'),JSON.stringify({$schema:'https://json-schema.org/draft/2020-12/schema',$defs:Object.fromEntries(Object.entries(schemas).map(([name,schema])=>[name,z.toJSONSchema(schema,{io:'input'})]))},null,2));
  }
});
it('N0 compares three versions by atomic fields without merging instructions or reordered tuples',()=>{
  const base=vendorProfiles[0]!.profile,local={...base,name:'My research',workerInstructions:'My instructions'},next={...base,description:'Updated description',workerInstructions:'Supplier instructions'};
  const changes=compareVendor(base,local,next);
  expect(changes.find(c=>c.field==='name')?.status).toBe('local');
  expect(changes.find(c=>c.field==='description')?.status).toBe('incoming');
  expect(changes.find(c=>c.field==='workerInstructions')?.status).toBe('conflict');
  expect(compareVendor(null,local,next).find(c=>c.field==='description')?.status).toBe('conflict');
  expect(local.workerInstructions).toBe('My instructions');
});
