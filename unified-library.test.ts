import {readFileSync} from 'node:fs';
import {afterEach,expect,it} from 'vitest';
import Sqlite from 'better-sqlite3';
import {UnifiedLibrary} from './unified-library.js';
import {emptyGlobalConfig,emptyProjectConfig} from './configuration.js';
import {adoptedProfilesV1,BROWSER_QA_ID,INVESTIGATOR_ID,vendorProfiles,RESEARCH_ID,CODING_ID} from './vendor-profiles.js';
import {profile,selected} from './catalogue-fixture.js';
import {researchAvailability} from './research-ledger.js';
import type {Database} from './catalogue-storage.js';
const databases:Sqlite.Database[]=[];
afterEach(()=>{for(const db of databases.splice(0))db.close();});
function fixture(){
  const native=new Sqlite(':memory:');databases.push(native);const db=native as unknown as Database;
  db.exec(`CREATE TABLE delegation_profiles(profile_id TEXT PRIMARY KEY,profile_json TEXT NOT NULL,revision INTEGER NOT NULL);
    CREATE TABLE research_tasks(task_id TEXT PRIMARY KEY,manager_id TEXT,profile TEXT,execution_state TEXT,result_contract TEXT,applied_config_json TEXT,cached_result_json TEXT);
    CREATE TABLE project_configurations(project_id TEXT PRIMARY KEY,config_json TEXT NOT NULL);CREATE TABLE configuration_backups(key TEXT PRIMARY KEY,raw_json TEXT);PRAGMA user_version=4;`);
  return {db,global:emptyGlobalConfig(),projects:new Map<string,ReturnType<typeof emptyProjectConfig>|null>()};
}
const validation=async()=>{};
it('N1 migrates legacy definitions and Research overrides once, preserving history and raw source rows',()=>{
  const f=fixture(),own=emptyProjectConfig('project');f.global.fallbackEnabled=true;f.global.profiles.RESEARCH.selection=selected;f.global.profiles.RESEARCH.maxConcurrentWorkers=5;
  own.enabled=true;own.profiles.RESEARCH.selection={...selected,model:'project-model'};own.profiles.RESEARCH.consentMode='EXPLICIT_REQUIRED';f.projects.set('project',own);
  const raw=JSON.stringify({profile:profile('CODING'),settings:{enabled:false,projects:{mode:'selected',ids:[]},consentMode:'PREAUTHORIZED'},revision:4});
  f.db.prepare('INSERT INTO delegation_profiles VALUES (?,?,?)').run('CODING',raw,4);
  f.db.prepare('INSERT INTO research_tasks VALUES (?,?,?,?,?,?,?)').run('historical','manager','RESEARCH','finished','legacy-research-v1','original-snapshot','original-cache');
  const before=f.db.prepare('SELECT * FROM research_tasks').all();
  const lib=new UnifiedLibrary(f.db,f.global,f.projects),mapped=lib.resolve('CODING');
  expect(f.db.pragma('user_version',{simple:true})).toBe(5);expect(mapped).not.toBe(CODING_ID);expect(lib.entries()).toHaveLength(12);
  expect(lib.get('CODING')).toMatchObject({revision:4,profile:{profileId:mapped,code:'CODING'}});
  expect(lib.get(RESEARCH_ID)).toMatchObject({profile:{selection:selected,maxConcurrentWorkers:5},metadata:{baseline:null,vendorVersion:null}});
  expect(lib.projectConfig(own).profiles.RESEARCH).toMatchObject({selection:{model:'project-model'},consentMode:'EXPLICIT_REQUIRED'});
  expect(lib.globalConfig(f.global)?.profiles.RESEARCH.maxConcurrentWorkers).toBe(5);
  expect(f.db.prepare('SELECT * FROM research_tasks').all()).toEqual(before);
  expect(f.db.prepare('SELECT profile_json FROM delegation_profiles').get()).toEqual({profile_json:raw});
  const second=new UnifiedLibrary(f.db,null,new Map());expect(second.resolve('CODING')).toBe(mapped);expect(second.entries()).toHaveLength(12);
});
it('N1 fresh seed is OFF and deleted presets are not resurrected on restart or vendor changes',()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);
  expect(lib.entries().every(entry=>entry.record && !entry.record.settings.enabled)).toBe(true);
  const deleted=lib.deleteProfile(RESEARCH_ID,1);expect(lib.entries()).toHaveLength(10);
  const restarted=new UnifiedLibrary(f.db,f.global,f.projects,[...vendorProfiles,{version:1,profile:{...vendorProfiles[0]!.profile,profileId:'80000000-0000-4000-8000-000000000001',name:'New role'}}]);
  expect(restarted.entries()).toHaveLength(10);expect(()=>restarted.get('RESEARCH')).toThrow(/deleted/);
  expect(restarted.availableVendors().find(v=>v.profileId===RESEARCH_ID)).toMatchObject({deleted:true,revision:deleted.revision});
  const restored=restarted.restore(RESEARCH_ID,deleted.revision);expect(restored.settings.enabled).toBe(false);expect(restored.profile.profileId).toBe(RESEARCH_ID);
});
it('N1 invalid custom data is preserved, displayed invalid and never normalized into defaults',()=>{
  const f=fixture();f.db.prepare('INSERT INTO delegation_profiles VALUES (?,?,?)').run('BROKEN','broken-json',3);
  const lib=new UnifiedLibrary(f.db,f.global,f.projects);expect(lib.entries().filter(entry=>!entry.valid)).toHaveLength(1);expect(()=>lib.get('BROKEN')).toThrow(/invalid/);
  expect(f.db.prepare('SELECT profile_json FROM delegation_profiles').get()).toEqual({profile_json:'broken-json'});
});
it('N3 clone copies only base definition, has a new GUID and no activation, project overrides or vendor subscription',async()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);let source=lib.get(CODING_ID);
  source=await lib.update(CODING_ID,source.revision,{...source.profile,selection:selected},source.settings,validation);
  await lib.saveOverride(CODING_ID,'project',0,{selection:{...selected,model:'different-project-model'},maxConcurrentWorkers:9},validation);
  const cloned=lib.cloneProfile(CODING_ID,source.revision);
  expect(cloned.profile.profileId).not.toBe(CODING_ID);expect(cloned.profile.selection).toEqual(selected);expect(cloned.profile.name).toBe('Copy: Coder');
  expect(cloned.settings).toEqual({enabled:false,projects:{mode:'selected',ids:[]},consentMode:'PREAUTHORIZED'});expect(cloned.metadata).toMatchObject({origin:'user',baseline:null,vendorVersion:null,cloneSource:{profileId:CODING_ID,version:3}});
  expect(lib.overrides(cloned.profile.profileId)).toEqual([]);expect(lib.overrides(CODING_ID)).toHaveLength(1);
  expect(()=>lib.vendorPreview(cloned.profile.profileId)).toThrow(/unavailable/);
});
it('N3 import v2 keeps identity and supports explicit CAS update or copy without supplier provenance takeover',async()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);
  const source=lib.cloneProfile(CODING_ID,1),json=JSON.stringify(lib.export(source.profile.profileId));
  await expect(lib.import(json)).rejects.toThrow(/conflict/);
  const copied=await lib.import(json,'copy');expect(copied.profile.profileId).not.toBe(source.profile.profileId);expect(copied.settings.enabled).toBe(false);
  await expect(lib.import(JSON.stringify({...source.profile,name:'Changed'}),'update',99)).rejects.toThrow(/revision/);
  const updated=await lib.import(JSON.stringify({...source.profile,name:'Changed'}),'update',1);expect(updated.profile.name).toBe('Changed');expect(updated.profile.profileId).toBe(source.profile.profileId);
  await expect(lib.import(JSON.stringify({...source.profile,origin:'vendor'}),'copy')).rejects.toMatchObject({code:'invalid_profile'});
  const first=await lib.import(JSON.stringify(profile('LEGACY')));expect(lib.resolve('LEGACY')).toBe(first.profile.profileId);
  await expect(lib.import(JSON.stringify(profile('LEGACY')))).rejects.toThrow(/conflict/);
});
it('N4 vendor update previews three versions, retains user fields, advances baseline and never includes clones',async()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);let current=lib.get(CODING_ID);
  current=await lib.update(CODING_ID,1,{...current.profile,name:'My coder',workerInstructions:'My rules'},current.settings,validation);
  const next=vendorProfiles.map(v=>v.profile.profileId===CODING_ID?{version:4,profile:{...v.profile,description:'New supplier description',workerInstructions:'Supplier v3 rules'}}:v);
  const newer=new UnifiedLibrary(f.db,null,new Map(),next),preview=newer.vendorPreview(CODING_ID);
  expect(preview.changes.find(c=>c.field==='workerInstructions')?.status).toBe('conflict');expect(newer.get(CODING_ID).profile.description).not.toBe('New supplier description');
  const applied=await newer.applyVendor(CODING_ID,current.revision,preview.token,['description'],validation);
  expect(applied.profile).toMatchObject({description:'New supplier description',name:'My coder',workerInstructions:'My rules'});expect(applied.metadata.vendorVersion).toBe(4);expect(applied.metadata.baseline?.workerInstructions).toBe('Supplier v3 rules');
  await expect(newer.applyVendor(CODING_ID,current.revision,preview.token,['workerInstructions'],validation)).rejects.toThrow(/stale|revision/);
});
it('N4 failed validation and concurrent edits never partly commit a supplier version; skip keeps applied baseline',async()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);let current=lib.get(CODING_ID);
  current=await lib.update(CODING_ID,1,{...current.profile,selection:selected},{...current.settings,enabled:true,projects:{mode:'all',ids:[]}},validation);
  const newer=new UnifiedLibrary(f.db,null,new Map(),vendorProfiles.map(v=>v.profile.profileId===CODING_ID?{...v,version:4,profile:{...v.profile,description:'v2'}}:v));
  const preview=newer.vendorPreview(CODING_ID);
  await expect(newer.applyVendor(CODING_ID,current.revision,preview.token,['description'],async()=>{throw new Error('model_unavailable');})).rejects.toThrow('model_unavailable');
  expect(newer.get(CODING_ID)).toEqual(current);
  const skipped=newer.skipVendor(CODING_ID,current.revision,preview.token);expect(skipped.metadata.vendorVersion).toBe(3);expect(skipped.metadata.skippedVersion).toBe(4);expect(skipped.metadata.baseline).toEqual(current.metadata.baseline);
  const again=newer.vendorPreview(CODING_ID);
  await expect(newer.applyVendor(CODING_ID,skipped.revision,again.token,['description'],async()=>{newer.deleteProfile(CODING_ID,skipped.revision);})).rejects.toThrow();
  expect(newer.get(CODING_ID,true).metadata.deleted).toBe(true);
});
it('N2 legacy aliases and GUID share historical occupancy without rewriting old rows',()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);
  const snapshot=JSON.stringify({snapshotVersion:4,result_contract:'text-v1',profileId:'RESEARCH',profile:{profileId:'RESEARCH'},scope:{profile:'RESEARCH'},selection:selected,consentMode:'PREAUTHORIZED',revision:0,managerId:'manager',projectId:'project',environmentId:'env'});
  f.db.prepare('INSERT INTO research_tasks VALUES (?,?,?,?,?,?,?)').run('running','manager','RESEARCH','unknown','text-v1',snapshot,null);
  expect(researchAvailability(f.db,'manager',1,RESEARCH_ID)).toMatchObject({ok:false,code:'profile_capacity_reached',occupancy:1});
  expect(researchAvailability(f.db,'manager',1,'RESEARCH')).toMatchObject({ok:false,occupancy:1});
  expect(researchAvailability(f.db,'manager',1,CODING_ID)).toMatchObject({ok:true,occupancy:0});
  expect(lib.resolve('RESEARCH')).toBe(RESEARCH_ID);
});
it('N1 failed v4 migration rolls back schema, aliases and seed without altering the source rows',()=>{
  const f=fixture();f.global.fallbackEnabled=true;f.global.profiles.RESEARCH.description='x'.repeat(2001);
  const tables=f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  expect(()=>new UnifiedLibrary(f.db,f.global,f.projects)).toThrow();
  expect(f.db.pragma('user_version',{simple:true})).toBe(4);expect(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()).toEqual(tables);
  f.global.profiles.RESEARCH.description='Retained description';const lib=new UnifiedLibrary(f.db,f.global,f.projects);expect(lib.get(RESEARCH_ID).profile.description).toBe('Retained description');
});
it('N1 unsupported versions and duplicate supplier identities fail without creating defaults',()=>{
  const f=fixture();expect(()=>new UnifiedLibrary(f.db,f.global,f.projects,[vendorProfiles[0]!,vendorProfiles[0]!])).toThrow(/manifest/);expect(f.db.pragma('user_version',{simple:true})).toBe(4);
  f.db.pragma('user_version=6');expect(()=>new UnifiedLibrary(f.db,f.global,f.projects)).toThrow(/unsupported/);expect(f.db.prepare('SELECT COUNT(*) n FROM delegation_profiles').get()).toEqual({n:0});
});
it('N4 supplier content needs a version increment and restoring a deleted preset clears active overrides into an archive',async()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);
  const conflicting=new UnifiedLibrary(f.db,null,new Map(),vendorProfiles.map(v=>v.profile.profileId===CODING_ID?{...v,profile:{...v.profile,name:'Changed without version'}}:v));
  expect(()=>conflicting.vendorPreview(CODING_ID)).toThrow(/increment/);
  await lib.saveOverride(CODING_ID,'project',0,{workerInstructions:'Old project rules'},validation);
  lib.deleteProfile(CODING_ID,1);const restored=lib.restore(CODING_ID,2);expect(restored.settings.enabled).toBe(false);expect(lib.overrides(CODING_ID)).toEqual([]);
  expect(f.db.prepare("SELECT value_json FROM profile_library_meta WHERE key=?").get(`restored-overrides:${CODING_ID}:2`)).toBeTruthy();
});

it('adopts six existing roles exactly once by GUID, keeping local edits, scope and overrides',async()=>{
  const f=fixture(),old=new UnifiedLibrary(f.db,f.global,f.projects,vendorProfiles.slice(0,3));
  const roles=adoptedProfilesV1;
  for(const {profile} of roles)await old.import(JSON.stringify({...profile,selection:selected}));
  const id=roles[0].profile.profileId,initial=old.get(id);
  const local=await old.update(id,1,{...initial.profile,name:'Local',code:'LOCAL',waitSeconds:0},
    {enabled:true,projects:{mode:'selected',ids:['project']},consentMode:'EXPLICIT_REQUIRED'},validation);
  await old.saveOverride(id,'project',0,{workerInstructions:'Project rules'},validation);
  const overrides=old.overrides(id);
  const copy=await old.import(JSON.stringify(roles[1].profile),'copy');
  const current=new UnifiedLibrary(f.db,null,new Map());
  expect(current.entries()).toHaveLength(10);
  expect(current.availableVendors().filter(v=>!v.installed).map(v=>v.profileId)).toEqual([BROWSER_QA_ID,INVESTIGATOR_ID]);
  for(const {profile} of roles)expect(current.get(profile.profileId).metadata).toMatchObject({origin:'vendor',baseline:profile,vendorVersion:1});
  expect(current.get(id)).toMatchObject({profile:local.profile,settings:local.settings,revision:3});
  expect(current.overrides(id)).toEqual(overrides);
  expect(current.get(copy.profile.profileId)).toEqual(copy);
  expect(new UnifiedLibrary(f.db,null,new Map()).entries(true)).toEqual(current.entries(true));
  expect(current.get(id).revision).toBe(3);
});
it('leaves absent and deleted standard roles for explicit add and restore',async()=>{
  const f=fixture(),old=new UnifiedLibrary(f.db,f.global,f.projects,vendorProfiles.slice(0,3));
  const role=vendorProfiles[3].profile;
  await old.import(JSON.stringify(role));
  old.deleteProfile(role.profileId,1);
  const current=new UnifiedLibrary(f.db,null,new Map());
  expect(current.entries()).toHaveLength(3);
  const missing=current.availableVendors().filter(v=>!v.installed);
  expect(missing).toHaveLength(8);
  expect(missing.filter(v=>v.deleted).map(v=>v.profileId)).toEqual([role.profileId]);
  for(const v of missing){
    const restored=current.restore(v.profileId,v.revision);
    expect(restored.settings.enabled).toBe(false);
    expect(restored.profile.selection).toBeNull();
  }
  expect(current.entries()).toHaveLength(11);
});
it('hides version-only, already adopted and execution-setting differences',async()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);
  const old=lib.get(CODING_ID);
  const local=await lib.update(CODING_ID,1,{...old.profile,name:'New name',selection:selected,maxConcurrentWorkers:8,waitSeconds:0},old.settings,validation);
  const vendors=vendorProfiles.map(v=>({...v,version:v.version+1,profile:v.profile.profileId===CODING_ID?
    {...v.profile,name:'New name',code:'DIFFERENT',waitSeconds:100,maxConcurrentWorkers:7}:v.profile}));
  const newer=new UnifiedLibrary(f.db,null,new Map(),vendors);
  expect(newer.availableVendors().filter(v=>v.updateAvailable)).toEqual([]);
  const preview=newer.vendorPreview(CODING_ID);
  for(const field of ['code','selection','maxConcurrentWorkers'] as const){
    await expect(newer.applyVendor(CODING_ID,local.revision,preview.token,[field],validation)).rejects.toThrow(/invalid/);
  }
  expect(newer.get(CODING_ID)).toEqual(local);
});
it('batch accepts text only, protects custom instructions, model, approval and project overrides',async()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);
  const old=lib.get(CODING_ID);
  const local=await lib.update(CODING_ID,1,{...old.profile,workerInstructions:'Local rules',selection:selected,maxConcurrentWorkers:5,waitSeconds:120},
    {enabled:true,projects:{mode:'all',ids:[]},consentMode:'EXPLICIT_REQUIRED'},validation);
  await lib.saveOverride(CODING_ID,'project',0,{assignment:'off',workerAppend:'Extra'},validation);
  const overrides=lib.overrides(CODING_ID);
  const newer=new UnifiedLibrary(f.db,null,new Map(),vendorProfiles.map(v=>({...v,version:v.version+1,
    profile:{...v.profile,workerInstructions:'Standard rules',description:'Revised',waitSeconds:60}})));
  const requests=newer.availableVendors().filter(v=>v.updateAvailable);
  expect(await newer.updateAll(requests,validation)).toEqual({accepted:11,changed:11});
  expect(newer.get(CODING_ID).profile).toEqual({...local.profile,description:'Revised'});
  expect(newer.get(CODING_ID).settings).toEqual(local.settings);
  expect(newer.overrides(CODING_ID)).toEqual(overrides);
  expect(newer.availableVendors().some(v=>v.updateAvailable)).toBe(false);
});
it('rolls back earlier writes if the last batch entry changed during validation',async()=>{
  const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);
  const role=lib.get(CODING_ID);
  await lib.update(CODING_ID,1,{...role.profile,selection:selected},{...role.settings,enabled:true,projects:{mode:'all',ids:[]}},validation);
  const newer=new UnifiedLibrary(f.db,null,new Map(),vendorProfiles.map(v=>({...v,version:v.version+1,profile:{...v.profile,description:'Revised'}})));
  const requests=newer.availableVendors(),last=requests.at(-1)!;
  const before=lib.get(RESEARCH_ID);
  await expect(newer.updateAll(requests,async()=>{lib.deleteProfile(last.profileId,last.revision);})).rejects.toThrow();
  expect(lib.get(RESEARCH_ID)).toEqual(before);
  expect(lib.get(CODING_ID).revision).toBe(2);
  expect(lib.get(last.profileId,true).metadata.deleted).toBe(true);
});
it('unknown original defaults never overwrite a migrated profile without explicit selection',async()=>{
  const f=fixture();f.global.fallbackEnabled=true;f.global.profiles.RESEARCH.selection=selected;
  const lib=new UnifiedLibrary(f.db,f.global,f.projects),old=lib.get(RESEARCH_ID);
  const current=await lib.update(RESEARCH_ID,old.revision,{...old.profile,workerInstructions:'Personal research rules'},old.settings,validation);
  const pending=lib.availableVendors().filter(v=>v.updateAvailable);
  expect(pending.map(v=>v.profileId)).toEqual([RESEARCH_ID]);
  expect(await lib.updateAll(pending,validation)).toEqual({accepted:1,changed:0});
  expect(lib.get(RESEARCH_ID).profile).toEqual(current.profile);
  expect(lib.availableVendors().some(v=>v.updateAvailable)).toBe(false);
});

it('adds new standards on demand to an existing catalogue, keeping original baselines until explicit acceptance',()=>{
 const f=fixture(),old=new UnifiedLibrary(f.db,f.global,f.projects,[...vendorProfiles.slice(0,3),...adoptedProfilesV1]);
 const before=old.entries(true);
 const current=new UnifiedLibrary(f.db,null,new Map());
 expect(current.entries(true)).toEqual(before);
 expect(current.availableVendors().filter(v=>v.updateAvailable)).toHaveLength(4);
 for(const id of [BROWSER_QA_ID,INVESTIGATOR_ID]){
   const record=current.restore(id,0);
   expect(record.profile).toMatchObject({selection:null,maxConcurrentWorkers:1,waitSeconds:0});
   expect(record.settings).toEqual({enabled:false,projects:{mode:'selected',ids:[]},consentMode:id===BROWSER_QA_ID?'EXPLICIT_REQUIRED':'PREAUTHORIZED'});
   current.deleteProfile(id,record.revision);
   expect(new UnifiedLibrary(f.db,null,new Map()).availableVendors().find(v=>v.profileId===id)?.deleted).toBe(true);
 }
});
it('imports the optional Experiment Runner separately and keeps it disabled',async()=>{
 const f=fixture(),lib=new UnifiedLibrary(f.db,f.global,f.projects);
 const example=readFileSync(new URL('./examples/experiment-runner.json',import.meta.url),'utf8');
 const record=await lib.import(example);
 expect(record.profile).toMatchObject({profileId:'50127a5f-cc7a-4686-b642-cc9f0597e42f',code:'EXPERIMENT_RUNNER',selection:{model:'claude-sonnet-5-6',reasoningLevel:'medium'},waitSeconds:0,maxConcurrentWorkers:1});
 expect(record.settings.enabled).toBe(false);
 expect(record.metadata.origin).toBe('user');
 expect(lib.availableVendors()).toHaveLength(11);
 await expect(lib.import(example)).rejects.toThrow(/conflict/);
});

it('keeps personalized Tester guidance when accepting the rc.5 role updates',async()=>{
 const f=fixture(),old=new UnifiedLibrary(f.db,f.global,f.projects,[...vendorProfiles.slice(0,3),...adoptedProfilesV1]);
 const id=adoptedProfilesV1.find(v=>v.profile.code==='TEST_RUNNER')!.profile.profileId;
 const tester=old.get(id);
 const saved=await old.update(id,tester.revision,{...tester.profile,managerInstructions:'Local test policy',selection:selected,waitSeconds:15},tester.settings,validation);
 const next=new UnifiedLibrary(f.db,null,new Map());
 const updates=next.availableVendors().filter(v=>v.updateAvailable);
 expect(updates.some(v=>v.profileId===id)).toBe(true);
 await next.updateAll(updates,validation);
 expect(next.get(id).profile).toEqual(saved.profile);
 expect(next.get(id).metadata.vendorVersion).toBe(2);
 expect(next.availableVendors().some(v=>v.updateAvailable)).toBe(false);
});
it('reads the library once for a calculation and sees every change after it',()=>{
  const f=fixture(),library=new UnifiedLibrary(f.db,f.global,f.projects),made=library.create(profile('REVIEW')),id=made.profile.profileId;
  const names=()=>library.entries().filter(row=>row.profileId===id).map(row=>row.record!.profile.name);
  library.readOnce(()=>{expect(names()).toEqual(['REVIEW']);const copy=library.get(id);copy.profile.name='changed';expect(library.get(id).profile.name).toBe('REVIEW');});
  expect(()=>library.readOnce(()=>{throw new Error('stop');})).toThrow('stop');
  library.deleteProfile(id,made.revision);expect(names()).toEqual([]);
  library.readOnce(()=>{expect(names()).toEqual([]);expect(library.entries(true).some(row=>row.profileId===id)).toBe(true);});
});
