import {it,expect,afterEach} from 'vitest';
import {catalogueFixture,profile,selected} from './catalogue-fixture.js';
import {customManagerAccess} from './profile-access.js';
import {emptyGlobalConfig,emptyProjectConfig} from './configuration.js';
const fixtures:Awaited<ReturnType<typeof catalogueFixture>>[]=[];
async function fixture(){const f=await catalogueFixture();fixtures.push(f);return f;}
afterEach(async()=>{for(const f of fixtures.splice(0))await f.harness.lifecycle.dispose();});
it('M01 M02 custom resolver ignores missing/off RESEARCH and fallback but preserves selected project and Manager denies',()=>{
  const common=emptyGlobalConfig();common.fallbackEnabled=false;common.profiles.RESEARCH.enabled=false;
  const base={routing:{mode:'normal' as const,projectIds:[]},own:undefined,global:common,policiesValid:true};
  expect(customManagerAccess(base,'p','manager')).toBe(true);
  const own=emptyProjectConfig('p');own.enabled=true;own.profiles.RESEARCH.enabled=false;
  expect(customManagerAccess({...base,routing:{...base.routing,projectIds:['p']},own},'p','manager')).toBe(true);
  own.enabled=false;expect(customManagerAccess({...base,routing:{...base.routing,projectIds:['p']},own},'p','manager')).toBe(false);
  expect(customManagerAccess({...base,routing:{...base.routing,projectIds:['p']},own:null},'p','manager')).toBe(false);
  common.allowAllRootManagers=false;expect(customManagerAccess({...base,routing:{mode:'advanced',projectIds:[]}},'p','manager')).toBe(false);
  expect(customManagerAccess({...base,routing:null},'p','manager')).toBe(false);
});
it('M14 import is an independent OFF copy; strict fields/version/bytes/duplicates and stale CAS never partially write',async()=>{
  const f=await fixture();const rpc=f.harness.behavior;
  const record=await rpc.callRpc('profiles.import',{jsonText:JSON.stringify(profile())}) as any;
  expect(record).toMatchObject({revision:1,settings:{enabled:false,projects:{mode:'selected',ids:[]},consentMode:'EXPLICIT_REQUIRED'}});
  for(const value of [{...profile(),schemaVersion:2},{...profile(),enabled:true},{...profile(),profileId:'RESEARCH'},Array(2).fill(profile())])await expect(rpc.callRpc('profiles.import',{jsonText:JSON.stringify(value)})).rejects.toThrow();
  await expect(rpc.callRpc('profiles.import',{jsonText:' '.repeat(65537)})).rejects.toThrow(/65536/);
  await expect(rpc.callRpc('profiles.create',profile())).rejects.toThrow(/profile_id_conflict/);
  await expect(rpc.callRpc('profiles.update',{profileId:'REVIEW',expectedRevision:2,profile:record.profile,settings:record.settings})).rejects.toThrow(/revision_conflict/);
  expect(await rpc.callRpc('profiles.get',{profileId:'REVIEW'})).toEqual(record);
  expect(await rpc.callRpc('profiles.export',{profileId:'REVIEW'})).toEqual(record.profile);
  await expect(rpc.callRpc('profiles.create',profile('SECOND'),{experimental_caller:{kind:'plugin',pluginId:'other'}})).rejects.toThrow(/client/);
  expect((await rpc.callRpc('profiles.list',{}) as any).items).toHaveLength(12); // Eleven OFF presets plus the imported user profile.
});
it('M12 draft permits null/foreign tuple offline; enable validates model and selected scope atomically',async()=>{
  const f=await fixture();const rpc=f.harness.behavior;f.setReady(false);
  let record=await rpc.callRpc('profiles.create',{...profile(),selection:null}) as any;
  const update=async(settings:any=record.settings):Promise<any>=>rpc.callRpc('profiles.update',{profileId:'REVIEW',expectedRevision:record.revision,profile:record.profile,settings});
  await expect(update({...record.settings,enabled:true,projects:{mode:'all',ids:[]}})).rejects.toThrow(/model_not_configured/);
  record=(await update()).record;record.profile.selection={...selected,model:'foreign'};record=(await update()).record;
  await expect(update({...record.settings,enabled:true,projects:{mode:'all',ids:[]}})).rejects.toThrow();
  f.setReady(true);record.profile.selection=selected;
  await expect(update({...record.settings,enabled:true,projects:{mode:'selected',ids:['gone']}})).rejects.toThrow(/unavailable/);
  expect((await rpc.callRpc('profiles.get',{profileId:'REVIEW'}) as any).settings.enabled).toBe(false);
  record=(await update({...record.settings,enabled:true})).record;
  expect((await f.call({action:'list'})).items).toEqual([]);
  const enabled=await update({...record.settings,enabled:true,projects:{mode:'all',ids:[]}});expect(enabled.record.settings.enabled).toBe(true);expect(enabled.validationContext).toContain('BB catalogue context');
});
it('M14 corrupt persisted record is shown invalid and is neither repaired nor exported',async()=>{
  const f=await fixture(),id='80000000-0000-4000-8000-000000000002';f.db.prepare('INSERT INTO unified_profiles VALUES (?,?,?)').run(id,'broken',1);f.db.prepare('INSERT INTO profile_aliases VALUES (?,?)').run('BROKEN',id);
  expect((await f.harness.behavior.callRpc('profiles.list',{}) as any).items.find((item:any)=>item.profileId===id)).toMatchObject({profileId:id,valid:false,enabled:false});
  await expect(f.harness.behavior.callRpc('profiles.get',{profileId:'BROKEN'})).rejects.toThrow(/invalid/);
  expect(f.db.prepare('SELECT record_json FROM unified_profiles WHERE profile_id=?').get(id)).toEqual({record_json:'broken'});
});
it('S4 checks readiness and enable in the actual editor environment and distinguishes project OFF from profile scope',async()=>{
  const f=await fixture();const rpc=f.harness.behavior;const record=await rpc.callRpc('profiles.create',profile()) as any;
  const enabled=await rpc.callRpc('profiles.update',{profileId:'REVIEW',expectedRevision:record.revision,profile:record.profile,settings:{...record.settings,enabled:true,projects:{mode:'all',ids:[]}},editorContext:{projectId:'project',threadId:'manager'}}) as any;
  expect(enabled.validationContext).toContain('Editor environment env');expect(f.harness.inspection.sdk.callsTo('providers.models').at(-1)![0]).toMatchObject({environmentId:'env'});
  const own=emptyProjectConfig('project');own.profiles.RESEARCH.enabled=false;await rpc.callRpc('project.save',own);await rpc.callRpc('routing.save',{mode:'normal',projectIds:['project']});
  expect(await rpc.callRpc('profiles.readiness',{profileId:'REVIEW',editorContext:{projectId:'project',threadId:'manager'}})).toMatchObject({modelReady:true,projectAccess:'project_off'});
  await expect(rpc.callRpc('profiles.readiness',{profileId:'REVIEW',editorContext:{projectId:'foreign',threadId:'manager'}})).rejects.toThrow(/does not match/);
});
