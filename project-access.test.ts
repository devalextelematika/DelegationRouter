import {it,expect,afterEach} from 'vitest';
import {catalogueFixture,selected,profile} from './catalogue-fixture.js';
import {UnifiedLibrary} from './unified-library.js';
import {CODING_ID,RESEARCH_ID} from './vendor-profiles.js';
import {registerPlugin} from './server.js';
import {assigned,copyProject,type ProjectView} from './project-access.js';

const hosts:Awaited<ReturnType<typeof catalogueFixture>>[]=[];
afterEach(async()=>{for(const h of hosts.splice(0))await h.harness.lifecycle.dispose();});
const payload=(v:ProjectView)=>({token:v.token,projectId:v.projectId,policy:v.policy,rows:v.rows.map(r=>({id:r.profile.profileId,patch:r.patch}))});
const coder=(v:ProjectView)=>v.rows.find(r=>r.profile.profileId===CODING_ID)!;
async function fixture(all=false){
  const host=await catalogueFixture();hosts.push(host);
  const lib=new UnifiedLibrary(host.db,null,new Map());
  const r=lib.get(CODING_ID);
  await lib.update(CODING_ID,r.revision,{...r.profile,selection:selected,workerInstructions:'Base rules'},
    {...r.settings,enabled:true,projects:{mode:all?'all':'selected',ids:[]}},async()=>{});
  const read=(id='project')=>lib.projectView(id);
  const write=(v:ProjectView)=>host.harness.behavior.callRpc('projects.saveProfiles',payload(v)) as Promise<ProjectView>;
  return {host,lib,read,write};
}
it('defaults to all-project profiles, includes new roles, honors explicit exclusions and removes deleted roles',async()=>{
  const {lib,read,write}=await fixture(true);
  expect(lib.effective(CODING_ID,'future').settings.enabled).toBe(true);
  const draft=read();draft.policy.mode='all';coder(draft).patch.assignment='off';
  await write(draft);
  expect(lib.effective(CODING_ID,'project').settings.enabled).toBe(false);
  const next=lib.create(profile('FUTURE'));
  expect(assigned('all',read().rows.find(r=>r.profile.profileId===next.profile.profileId)!)).toBe(true);
  expect(lib.effective('FUTURE','project').settings.enabled).toBe(false);
  await lib.update('FUTURE',1,next.profile,{...next.settings,enabled:true},async()=>{});
  expect(lib.effective('FUTURE','project').settings.enabled).toBe(true);
  expect(lib.effective('FUTURE','other').settings.enabled).toBe(false);
  lib.deleteProfile('FUTURE',2);
  expect(read().rows).toHaveLength(11);
});
it('project-specific model, instructions and wait reach real dispatch code without changing the base',async()=>{
  const {host,lib,read,write}=await fixture();
  const draft=read();coder(draft).patch={assignment:'on',workerAppend:'Project rules',waitSeconds:0,
    managerInstructions:'Manager rules',expectedOutput:'Return evidence',maxConcurrentWorkers:4,selection:selected};
  await write(draft);
  expect((await host.call({action:'list'})).items[0]).toMatchObject({managerInstructions:'Manager rules',expectedOutput:'Return evidence'});
  const result=await host.call({action:'run',profileId:CODING_ID,task:'test',expectedOutput:'report'});
  expect(result.status).toBe('pending');
  const args=host.harness.inspection.sdk.callsTo('threads.spawn')[0][0] as any;
  expect(args.prompt).toContain('Base rules\n\nProject rules');
  expect(args).toMatchObject(selected);
  expect(lib.get(CODING_ID).profile.workerInstructions).toBe('Base rules');
  expect(lib.effective(CODING_ID,'other').settings.enabled).toBe(false);
  expect(lib.effective(CODING_ID,'project').profile.maxConcurrentWorkers).toBe(4);
});
it('project OFF blocks both tools, keeps overrides, disable all differs from project OFF',async()=>{
  const {lib,read,write,host}=await fixture(true);
  const r=lib.get(RESEARCH_ID);
  await lib.update(RESEARCH_ID,r.revision,{...r.profile,selection:selected},{...r.settings,enabled:true,projects:{mode:'all',ids:[]}},async()=>{});
  const draft=read();draft.policy.enabled=false;coder(draft).patch={workerInstructions:'Local'};
  const on=await write(draft);
  expect(lib.effective(RESEARCH_ID,'project').settings.enabled).toBe(false);
  const task={task:'test',expectedOutput:'report'};
  await host.call({...task,action:'run',profileId:CODING_ID});
  await host.harness.behavior.callAgentTool('delegate_research',task,host.ctx);
  expect(host.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
  on.policy.enabled=true;
  const off=await write(on);
  expect(lib.effective(CODING_ID,'project').profile.workerInstructions).toBe('Local');
  off.policy.mode='none';await write(off);
  expect(lib.effective(CODING_ID,'project').settings.enabled).toBe(false);
  expect(lib.effective(CODING_ID,'other').settings.enabled).toBe(true);
});
it('copies selected groups by GUID independently and keeps target access and excluded fields',async()=>{
  const {read,write,lib}=await fixture();
  const source=read('other'),target=read();
  source.policy.mode='all';source.policy.enabled=false;
  coder(source).patch={workerAppend:'Only copied text',waitSeconds:88,selection:selected};
  coder(target).patch={waitSeconds:22};
  const copy=copyProject(target,source,['assignments','instructions']);
  expect(copy.policy).toMatchObject({enabled:true,mode:'all'});
  expect(coder(copy).patch).toEqual({assignment:'inherit',workerAppend:'Only copied text',waitSeconds:22});
  await write(copy);coder(source).patch.workerAppend='Changed';
  expect(lib.effective(CODING_ID,'project').profile.workerInstructions).toBe('Base rules\n\nOnly copied text');
  expect(coder(copyProject(target,source,['models','advanced'])).patch).toEqual({selection:selected,waitSeconds:88});
});
it('rejects stale drafts, invalid combinations and partial writes during model validation',async()=>{
  const {lib,read,write}=await fixture();
  const bad=read();coder(bad).patch={workerAppend:'A',workerInstructions:'B'};
  await expect(write(bad)).rejects.toThrow();
  const proposal=read();proposal.policy.mode='all';coder(proposal).patch={selection:selected};
  await expect(lib.saveProjectView(payload(proposal),async()=>{
    await lib.saveOverride(CODING_ID,'project',0,{waitSeconds:99},async()=>{});
  })).rejects.toThrow(/revision/);
  expect(read().policy.mode).toBe('inherit');
  expect(coder(read()).patch).toEqual({waitSeconds:99});
  await expect(write(proposal)).rejects.toThrow(/revision/);
});
it('keeps prior selected assignments when All projects is toggled and supports reset to inheritance',async()=>{
  const {lib,read,write}=await fixture();
  async function scope(mode:'all'|'selected',ids:string[]){
    const r=lib.get(CODING_ID);
    await lib.update(CODING_ID,r.revision,r.profile,{...r.settings,projects:{mode,ids}},async()=>{});
  }
  await scope('selected',['project']);await scope('all',[]);await scope('selected',[]);
  expect(lib.effective(CODING_ID,'project').settings.enabled).toBe(true);
  const draft=read();coder(draft).patch.assignment='inherit';await write(draft);
  expect(lib.effective(CODING_ID,'project').settings.enabled).toBe(false);
});

it('protects management RPCs and lists all live projects beyond the old search limit',async()=>{
  const {host,read}=await fixture(true);
  const projects=Array.from({length:42},(_,index)=>({id:'p'+index,name:'Project '+index}));
  host.harness.sdk.stub('projects.list',async()=>projects as any);
  const rpc=host.harness.behavior;
  for(const [method,input] of [['projects.directory',null],['projects.profiles',{projectId:'project'}],['projects.saveProfiles',payload(read())]] as const)
    await expect(rpc.callRpc(method,input,{experimental_caller:{kind:'plugin',pluginId:'other'}})).rejects.toThrow(/client/);
  const directory=await rpc.callRpc('projects.directory',null) as any[];
  expect(directory).toHaveLength(42);
  expect(directory[41]).toMatchObject({enabled:true,count:1,total:11});
  projects.pop();
  expect(await rpc.callRpc('projects.directory',null)).toHaveLength(41);
});
it('project policy survives a restart and an invalid model cannot partially change assignments',async()=>{
  const {host,read,write}=await fixture(true);
  const draft=read();draft.policy.mode='none';coder(draft).patch={selection:{...selected,model:'unsupported'}};
  await expect(write(draft)).rejects.toThrow();
  expect(read().policy.mode).toBe('inherit');
  coder(draft).patch={workerAppend:'Extra',waitSeconds:0};
  await write(draft);
  const lib=new UnifiedLibrary(host.db,null,new Map());
  expect(lib.projectPolicy('project').mode).toBe('none');
  expect(lib.effective(CODING_ID,'project')).toMatchObject({settings:{enabled:false},profile:{waitSeconds:0,workerInstructions:'Base rules\n\nExtra'}});
});

it('reports the same availability that admits a launch, with the first obstacle',async()=>{
  const {host,lib,read,write}=await fixture();
  let ids=['project','second'];
  host.harness.sdk.stub('projects.list',async()=>ids.map(id=>({id,name:id})) as any);
  const status=async(id=CODING_ID)=>(await host.harness.behavior.callRpc('profiles.status',null) as any[]).find(r=>r.profileId===id);
  const offered=async()=>(await host.call({action:'list'})).items.some((r:any)=>r.profileId===CODING_ID);
  const agree=async(reason:string|null,projects:number)=>{
    expect(await status()).toEqual({profileId:CODING_ID,reason,projects});expect(await offered()).toBe(reason===null);
  };
  const base=async(change:(r:any)=>void)=>{const r=structuredClone(lib.get(CODING_ID));change(r);await lib.update(CODING_ID,r.revision,r.profile,r.settings,async()=>{});};
  await agree('not_assigned',0);
  await base(r=>{r.settings.projects={mode:'all',ids:[]};});await agree(null,2);
  const closed=read();closed.policy.enabled=false;await write(closed);
  expect(await status()).toEqual({profileId:CODING_ID,reason:null,projects:1});expect(await offered()).toBe(false);
  ids=['project'];await agree('projects_closed',0);
  const open=read();open.policy.enabled=true;await write(open);await agree(null,1);
  await base(r=>{r.profile.selection=null;});expect(await status()).toEqual({profileId:CODING_ID,reason:'model_not_configured',projects:0});
  await base(r=>{r.settings.enabled=false;});expect((await status()).reason).toBe('model_not_configured');
  await base(r=>{r.profile.selection=selected;});expect((await status()).reason).toBe('profile_off');
  expect((await status(RESEARCH_ID)).reason).toBe('model_not_configured');
});
it('shows both older switches as one, keeps a closed project closed and opens it only on request',async()=>{
  const {host}=await fixture(true);const rpc=host.harness.behavior.callRpc;
  host.harness.sdk.stub('projects.list',async()=>[{id:'project',name:'project'}] as any);
  await rpc('project.draft',{projectId:'project'}); // the older personal configuration starts closed
  await rpc('routing.save',{mode:'advanced',projectIds:['project']});
  const settings=async()=>await rpc('projects.profiles',{projectId:'project'}) as any;
  const save=async(change:(v:any)=>void)=>{const v=await settings();change(v);return rpc('projects.saveProfiles',{...payload(v),access:v.access});};
  const reason=async()=>(await rpc('profiles.status',null) as any[]).find(r=>r.profileId===CODING_ID).reason;
  const offered=async()=>(await host.call({action:'list'})).items.length>0;
  const closed=async()=>{expect((await settings()).policy.enabled).toBe(false);expect((await rpc('projects.directory',null) as any[])[0].enabled).toBe(false);expect(await reason()).toBe('projects_closed');expect(await offered()).toBe(false);};
  await closed();
  // Saving something else, even with a wider thread rule, does not open it.
  await save(v=>{v.access={mode:'all',ids:[]};});await closed();
  await save(v=>{v.policy.enabled=true;});expect(await reason()).toBeNull();expect(await offered()).toBe(true);
  await save(v=>{v.access={mode:'selected',ids:['other-thread']};});expect(await offered()).toBe(false);
  await save(v=>{v.access={mode:'selected',ids:[]};});expect(await reason()).toBe('projects_closed');
  await save(v=>{v.access={mode:'selected',ids:['manager']};});expect(await offered()).toBe(true);
  // 'default' follows the common rule even where an older personal list exists.
  const common=await rpc('access.get',null) as any;await rpc('access.save',{...common,all:false,ids:['other-thread']});
  expect(await offered()).toBe(true);await save(v=>{v.access={mode:'default',ids:[]};});expect(await offered()).toBe(false);
  await save(v=>{v.policy.enabled=false;});await closed();
});
it('keeps a project with damaged personal access closed until it returns to the common rule',async()=>{
  const {host}=await fixture(true);
  host.db.prepare('INSERT INTO project_configurations VALUES (?,?)').run('project','{"broken":true}');
  await host.bb.storage.kv.set('routing-settings',{mode:'normal',projectIds:['project']});
  const next=await host.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});
  const rpc=next.harness.behavior.callRpc,db=next.bb.storage.database();
  const v=await rpc('projects.profiles',{projectId:'project'}) as any;
  expect([v.damaged,v.policy.enabled]).toEqual([true,false]);
  await expect(rpc('projects.saveProfiles',{...payload(v),policy:{...v.policy,enabled:true}})).rejects.toThrow('corrupt');
  await rpc('routing.save',{mode:'normal',projectIds:[]});
  expect(await rpc('projects.profiles',{projectId:'project'})).toMatchObject({damaged:false,policy:{enabled:true}});
  expect(db.prepare('SELECT config_json FROM project_configurations').pluck().get()).toBe('{"broken":true}');
});
it('saves project assignments of a profile with its text, atomically and against the seen revision',async()=>{
  const {host,lib}=await fixture();const rpc=host.harness.behavior.callRpc;
  host.harness.sdk.stub('projects.list',async()=>['project','second'].map(id=>({id,name:id})) as any);
  const rows=async()=>await rpc('profiles.projects',{profileId:CODING_ID}) as any[];
  const save=async(text:string,assignments:object[],settings:object={})=>{const r=lib.get(CODING_ID);return rpc('profiles.update',{profileId:CODING_ID,expectedRevision:r.revision,profile:{...r.profile,workerInstructions:text},settings:{...r.settings,...settings},assignments});};
  expect((await rows()).map(r=>[r.projectId,r.assignment,r.open,r.revision])).toEqual([['project','inherit',true,0],['second','inherit',true,0]]);
  await save('One',[{projectId:'second',assignment:'on',revision:0}]);
  expect(lib.effective(CODING_ID,'second').connected).toBe(true);expect(lib.effective(CODING_ID,'project').connected).toBe(false);
  await expect(save('Two',[{projectId:'project',assignment:'on',revision:0},{projectId:'second',assignment:'off',revision:0}])).rejects.toThrow('revision_conflict');
  expect(lib.get(CODING_ID).profile.workerInstructions).toBe('One');expect(lib.effective(CODING_ID,'project').connected).toBe(false);
  await expect(save('Two',[{projectId:'gone',assignment:'on',revision:0}])).rejects.toThrow();
  // A project model that is gone blocks connecting there, but not disconnecting.
  await rpc('profiles.saveOverride',{profileId:CODING_ID,projectId:'second',expectedRevision:1,patch:{assignment:'on'}});
  host.db.prepare('UPDATE profile_overrides SET patch_json=? WHERE project_id=?').run(JSON.stringify({assignment:'on',selection:{...selected,model:'removed'}}),'second');
  await expect(save('Two',[])).rejects.toThrow('worker_selection_invalid');
  await save('Two',[{projectId:'second',assignment:'off',revision:2}]);
  await expect(save('Three',[{projectId:'second',assignment:'on',revision:3}])).rejects.toThrow('worker_selection_invalid');
  // Back to the default leaves the other project settings in place.
  await save('Three',[{projectId:'second',assignment:'inherit',revision:3}]);
  expect(lib.overrides(CODING_ID)[0]!.patch).toEqual({selection:{...selected,model:'removed'}});
});
