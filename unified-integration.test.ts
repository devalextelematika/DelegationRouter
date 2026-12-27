import {afterEach,expect,it,vi} from 'vitest';
import {makePluginAgentConfigurationContext} from '@get-bb/plugin-sdk/testing';
import {catalogueFixture,selected,snapshot} from './catalogue-fixture.js';
import {reserveResearch,researchAvailability} from './research-ledger.js';
import {RESEARCH_ID,CODING_ID,vendorProfiles} from './vendor-profiles.js';
import {emptyGlobalConfig} from './configuration.js';
import {guidRunResultSchema} from './profile-contracts.js';
const fixtures:Awaited<ReturnType<typeof catalogueFixture>>[]=[];
async function fixture(){const f=await catalogueFixture();fixtures.push(f);return f;}
afterEach(async()=>{for(const f of fixtures.splice(0))await f.harness.lifecycle.dispose();});
const run=(profileId:string)=>({action:'run',profileId,task:'Bounded task',expectedOutput:'Useful result'});
it('N1 full server startup upgrades a v3 ledger through v4 to v5 and preserves every historical field and unknown occupancy',async()=>{
  const f=await fixture();
  const reserved=reserveResearch(f.db,{managerId:'manager',projectId:'project',environmentId:'env',limit:1,snapshot:snapshot('RESEARCH','legacy-research-v1'),profileId:'RESEARCH',resultContract:'legacy-research-v1',...selected});expect(reserved.ok).toBe(true);
  // Reconstruct the real previous table shape in this isolated SDK SQLite fixture.
  f.db.exec(`UPDATE research_tasks SET execution_state='unknown',applied_config_json='{"snapshotVersion":3}',cached_result_json=' raw historical cache ',completion_evidence_json='retained evidence',consent_json='retained consent';
    ALTER TABLE research_tasks DROP COLUMN result_contract;DROP TABLE delegation_profiles;
    DROP TABLE unified_profiles;DROP TABLE profile_aliases;DROP TABLE profile_overrides;DROP TABLE profile_library_meta;PRAGMA user_version=3;`);
  const before=f.db.prepare('SELECT * FROM research_tasks').get();
  const next=await f.harness.lifecycle.reload(async bb=>{const {registerPlugin}=await import('./server.js');await registerPlugin(bb);});Object.assign(f,next,{db:next.bb.storage.database()});
  const {result_contract,...after}=f.db.prepare('SELECT * FROM research_tasks').get() as any;
  expect(after).toEqual(before);expect(result_contract).toBe('legacy-research-v1');expect(f.db.pragma('user_version',{simple:true})).toBe(5);
  expect(researchAvailability(f.db,'manager',1,RESEARCH_ID)).toMatchObject({ok:false,occupancy:1,code:'profile_capacity_reached'});
  expect((await f.harness.behavior.callRpc('profiles.list',{}) as any).items).toHaveLength(11);expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
  const second=await f.harness.lifecycle.reload(async bb=>{const {registerPlugin}=await import('./server.js');await registerPlugin(bb);});Object.assign(f,second,{db:second.bb.storage.database()});
  const {result_contract:againContract,...again}=f.db.prepare('SELECT * FROM research_tasks').get() as any;expect(again).toEqual(before);expect(againContract).toBe(result_contract);expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});
it('N2 both management surfaces read all seeded GUID profiles, OFF, while Manager list is empty',async()=>{
  const f=await fixture(),list=await f.harness.behavior.callRpc('profiles.list',{}) as any;
  expect(new Set(list.items.map((item:any)=>item.profileId))).toEqual(new Set(vendorProfiles.map(v=>v.profile.profileId)));expect(list.items.every((item:any)=>!item.enabled)).toBe(true);
  expect(list.items.every((item:any)=>item.selection===null&&item.projectScope.mode==='selected'&&item.projectScope.count===0)).toBe(true);
  expect((await f.call({action:'list'})).items).toEqual([]);expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});
it('N2 ordinary seeded Research can be configured on the page without an unrelated common fallback toggle',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;
  let role=await rpc.callRpc('profiles.get',{profileId:RESEARCH_ID}) as any;
  role=(await rpc.callRpc('profiles.update',{profileId:RESEARCH_ID,expectedRevision:role.revision,profile:{...role.profile,name:'Renamed research',selection:selected},settings:{...role.settings,enabled:true,projects:{mode:'all',ids:[]}}}) as any).record;
  expect((await rpc.callRpc('global.get',null) as any).fallbackEnabled).toBe(false);
  expect((await f.call({action:'list'})).items[0]).toMatchObject({profileId:RESEARCH_ID,name:'Renamed research',modelReady:true});
  const configuration=await f.harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext({project:{id:'project'},thread:{id:'manager',parentThreadId:null}}));expect(configuration.tools.map(tool=>tool.name)).toContain('delegate_research');
  expect(guidRunResultSchema.parse(await f.call(run('RESEARCH')))).toMatchObject({status:'completed',profileId:RESEARCH_ID});
  f.setOutput('{"findings":["fact"],"references":[],"uncertainties":[]}');
  expect(JSON.parse(await rpc.callAgentTool('delegate_research',{task:'task',expectedOutput:'facts'},f.ctx) as string)).toMatchObject({status:'completed',findings:['fact']});
  await rpc.callRpc('profiles.delete',{profileId:RESEARCH_ID,expectedRevision:role.revision});
  expect(JSON.parse(await rpc.callAgentTool('delegate_research',{task:'task',expectedOutput:'facts'},f.ctx) as string)).toMatchObject({status:'error',error:{code:'profile_inactive'}});
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(2);
});
it('N2 new GUID operations keep a v5 snapshot/text-v2 decoder after deletion and plugin reload',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;let role=await rpc.callRpc('profiles.get',{profileId:CODING_ID}) as any;
  role=(await rpc.callRpc('profiles.update',{profileId:CODING_ID,expectedRevision:role.revision,profile:{...role.profile,selection:selected},settings:{...role.settings,enabled:true,projects:{mode:'all',ids:[]}}}) as any).record;
  const completed=await f.call(run(CODING_ID));expect(completed.status).toBe('completed');
  const row=f.db.prepare('SELECT * FROM research_tasks').get() as any;expect(JSON.parse(row.applied_config_json)).toMatchObject({snapshotVersion:5,result_contract:'text-v2',profileId:CODING_ID});
  await rpc.callRpc('profiles.delete',{profileId:CODING_ID,expectedRevision:role.revision});
  await f.harness.behavior.setSettings({enabled:false});expect(JSON.parse(await rpc.callRpc('runs.reconcile',{id:row.task_id}) as string)).toEqual(completed);
  const next=await f.harness.lifecycle.reload(async bb=>{const {registerPlugin}=await import('./server.js');await registerPlugin(bb);});
  try{expect(JSON.parse(await next.harness.behavior.callRpc('runs.reconcile',{id:row.task_id}) as string)).toEqual(completed);expect(next.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);}finally{await next.harness.lifecycle.dispose();}
});
it('N2 deletion during native consent prevents reservation and does not silently restore the preset',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;let role=await rpc.callRpc('profiles.get',{profileId:CODING_ID}) as any;
  role=(await rpc.callRpc('profiles.update',{profileId:CODING_ID,expectedRevision:role.revision,profile:{...role.profile,selection:selected},settings:{...role.settings,enabled:true,projects:{mode:'all',ids:[]},consentMode:'EXPLICIT_REQUIRED'}}) as any).record;
  const pending=f.call(run(CODING_ID));await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
  await rpc.callRpc('profiles.delete',{profileId:CODING_ID,expectedRevision:role.revision});f.harness.behavior.submitInteraction(f.harness.inspection.pendingInteractions[0].id,true);
  expect((await pending).error.code).toBe('configuration_changed');expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);expect(f.db.prepare('SELECT COUNT(*) n FROM research_tasks').get()).toEqual({n:0});
});
it('N3 new management mutations stay client-only and clone never copies a project override',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;
  await rpc.callRpc('profiles.saveOverride',{profileId:CODING_ID,projectId:'project',expectedRevision:0,patch:{selection:selected,maxConcurrentWorkers:7}});
  const role=await rpc.callRpc('profiles.clone',{profileId:CODING_ID,expectedRevision:1}) as any;
  expect(role.profile.profileId).not.toBe(CODING_ID);expect(role.settings.enabled).toBe(false);expect(await rpc.callRpc('profiles.overrides',{profileId:role.profile.profileId})).toEqual([]);
  for(const [method,input] of [['profiles.delete',{profileId:CODING_ID,expectedRevision:1}],['profiles.clone',{profileId:CODING_ID,expectedRevision:1}],['profiles.restore',{profileId:CODING_ID,expectedRevision:1}],['profiles.vendorPreview',{profileId:CODING_ID}]] as const)await expect(rpc.callRpc(method,input,{experimental_caller:{kind:'plugin',pluginId:'other'}})).rejects.toThrow(/client/);
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});
it('N2 canonical project overrides and local consent are applied to execution while common Research settings remain compatible',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;let role=await rpc.callRpc('profiles.get',{profileId:CODING_ID}) as any;
  role=(await rpc.callRpc('profiles.update',{profileId:CODING_ID,expectedRevision:1,profile:{...role.profile,selection:selected,maxConcurrentWorkers:3},settings:{...role.settings,enabled:true,projects:{mode:'all',ids:[]}}}) as any).record;
  await rpc.callRpc('profiles.saveOverride',{profileId:CODING_ID,projectId:'project',expectedRevision:0,patch:{workerInstructions:'Project-specific instructions',maxConcurrentWorkers:1,consentMode:'EXPLICIT_REQUIRED'}});
  const pending=f.call(run(CODING_ID));await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));f.harness.behavior.submitInteraction(f.harness.inspection.pendingInteractions[0].id,true);expect((await pending).status).toBe('completed');
  const row=f.db.prepare('SELECT * FROM research_tasks').get() as any;expect(JSON.parse(row.applied_config_json).profile.workerInstructions).toBe('Project-specific instructions');expect(JSON.parse(row.consent_json).mode).toBe('EXPLICIT_REQUIRED');
  const common=emptyGlobalConfig();common.fallbackEnabled=true;common.profiles.RESEARCH.selection=selected;await rpc.callRpc('global.save',common);
  expect((await rpc.callRpc('profiles.get',{profileId:RESEARCH_ID}) as any).profile.selection).toEqual(selected);
});
