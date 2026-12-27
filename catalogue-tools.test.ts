import {registerPlugin} from './server.js';
import {it,expect,afterEach,vi} from 'vitest';
import {makePluginAgentConfigurationContext,makeThreadResponse} from '@get-bb/plugin-sdk/testing';
import {readFileSync} from 'node:fs';
import {catalogueFixture,profile,selected} from './catalogue-fixture.js';
import {emptyProjectConfig,emptyGlobalConfig} from './configuration.js';
import {guidRunResultSchema} from './profile-contracts.js';
import {RESEARCH_ID} from './vendor-profiles.js';
const fixtures:Awaited<ReturnType<typeof catalogueFixture>>[]=[];
async function fixture(){const f=await catalogueFixture();fixtures.push(f);return f;}
afterEach(async()=>{for(const f of fixtures.splice(0))await f.harness.lifecycle.dispose();});
const run=(profileId='REVIEW')=>({action:'run',profileId,task:'Review this bounded source',expectedOutput:'Concise result'});
async function enable(f:Awaited<ReturnType<typeof fixture>>,id='REVIEW',settingsPatch:any={},profilePatch:any={}){
  const record=await f.harness.behavior.callRpc('profiles.create',{...profile(id),...profilePatch}) as any;
  return (await f.harness.behavior.callRpc('profiles.update',{profileId:id,expectedRevision:1,profile:record.profile,settings:{...record.settings,enabled:true,projects:{mode:'all',ids:[]},...settingsPatch}}) as any).record;
}
it('M01 M09 M11 empty configure/list and current backend catalogue require no RESEARCH and list has zero side effects',async()=>{
  const f=await fixture();const context=makePluginAgentConfigurationContext({project:{id:'project'},thread:{id:'manager',parentThreadId:null}});
  const config=await f.harness.behavior.resolveAgentConfiguration(context);
  expect(config.tools.map(t=>t.name)).not.toContain('delegate_agent');expect(config.tools.map(t=>t.name)).not.toContain('delegate_research');
  expect((await f.call({action:'list'})).items).toEqual([]);
  const role=await enable(f);expect((await f.call({action:'list'})).items.map((p:any)=>p.profileId)).toEqual([role.profile.profileId]);
  expect(f.db.prepare('SELECT COUNT(*) n FROM research_tasks').get()).toEqual({n:0});expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);expect(f.harness.inspection.pendingInteractions).toHaveLength(0);
  const result=await f.call(run());expect(guidRunResultSchema.parse(result)).toMatchObject({status:'completed',profileId:role.profile.profileId,output:'A useful text result'});
  const args=f.harness.inspection.sdk.callsTo('threads.spawn')[0][0] as any;expect(JSON.stringify(args)).not.toContain('serviceTier');
  const row=f.db.prepare('SELECT * FROM research_tasks').get() as any;const snapshot=JSON.parse(row.applied_config_json);expect(snapshot).toMatchObject({snapshotVersion:5,result_contract:'text-v2',profileId:role.profile.profileId,revision:2,scope:{profile:role.profile.profileId}});expect(snapshot.selection).not.toHaveProperty('serviceTier');
  await f.harness.behavior.setSettings({enabled:false});expect((await f.call(run())).error.code).toBe('router_disabled');
});
it('M02 denies selected scope, project Router OFF, advanced manager deny and corrupt routing without reservation',async()=>{
  const f=await fixture();await enable(f,'REVIEW',{projects:{mode:'selected',ids:['other']}});expect((await f.call(run())).error.code).toBe('profile_not_available');
  await enable(f,'OTHER');const own=emptyProjectConfig('project');own.profiles.RESEARCH.enabled=false;
  await f.harness.behavior.callRpc('project.save',own);await f.harness.behavior.callRpc('routing.save',{mode:'normal',projectIds:['project']});expect((await f.call(run('OTHER'))).error.code).toBe('caller_not_allowed');
  own.enabled=true;await f.harness.behavior.callRpc('project.save',own);expect((await f.call(run('OTHER'))).status).toBe('completed');
  own.managerAccess='selected';await f.harness.behavior.callRpc('project.save',own);await f.harness.behavior.callRpc('routing.save',{mode:'advanced',projectIds:['project']});expect((await f.call(run('OTHER'))).error.code).toBe('caller_not_allowed');
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});
it('M09 SDK rejects mixed/unknown inputs before execute and denied callers never reserve',async()=>{
  const f=await fixture();for(const input of [{...run(),cursor:'x'},{...run(),selection:selected},{action:'list',profileId:'REVIEW'},{...run(),task:3}])await expect(f.call(input)).rejects.toThrow();
  expect((await f.call(run())).error.code).toBe('profile_not_available');expect(f.db.prepare('SELECT COUNT(*) n FROM research_tasks').get()).toEqual({n:0});
});
it('M10 pages the complete byte-bounded catalogue, signs scope-bound cursors and detects revision changes',async()=>{
  const f=await fixture(),expectedIds:string[]=[];for(let i=0;i<13;i++)expectedIds.push((await enable(f,`ROLE_${String(i).padStart(2,'0')}`,{}, {managerInstructions:'漢'.repeat(2000),expectedOutput:'漢'.repeat(2000)})).profile.profileId);
  let cursor:undefined|string;const ids:string[]=[];let first:any;
  do{const page=await f.call({action:'list',...(cursor?{cursor}:{})});first??=page;expect(page.status).toBe('completed');expect(Buffer.byteLength(JSON.stringify(page),'utf8')).toBeLessThanOrEqual(65536);expect(page.items.length).toBeLessThanOrEqual(5);ids.push(...page.items.map((p:any)=>p.profileId));cursor=page.nextCursor??undefined;}while(cursor);
  expect(ids).toHaveLength(13);expect(new Set(ids).size).toBe(13);expect(ids).toEqual(expectedIds.sort());
  expect((await f.call({action:'list',cursor:first.nextCursor+'x'})).error.code).toBe('cursor_invalid');
  const foreign=JSON.parse(await f.harness.behavior.callAgentTool('delegate_agent',{action:'list',cursor:first.nextCursor},{...f.ctx,threadId:'other-manager'}) as string);expect(foreign.error.code).toBe('cursor_invalid');
  await enable(f,'ZZ_LAST');expect((await f.call({action:'list',cursor:first.nextCursor})).error.code).toBe('catalogue_changed');
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});
it('M12 enable/run tiers and environment readiness do not substitute or globally disable models',async()=>{
  const f=await fixture();for(const tier of [undefined,'default','fast']){
    const id=tier?.toUpperCase()??'OMITTED',selection={...selected,...(tier?{serviceTier:tier}:{})};await enable(f,id,{}, {selection});
    f.harness.sdk.stub('threads.events.list',async({types}:any)=>types[0]==='turn/completed'?[{type:'turn/completed',scope:{kind:'turn',turnId:'t'},seq:2,data:{status:'completed'}}]:types[0]==='client/turn/requested'?[{type:'client/turn/requested',seq:1,data:{execution:selection}}]:[]);
    expect((await f.call(run(id))).status).toBe('completed');
  }
  f.setReady(false);expect((await f.call({action:'list'})).items.every((p:any)=>!p.modelReady && p.readinessCode==='worker_catalog_unavailable')).toBe(true);
  expect((await f.call(run('OMITTED'))).error.code).toBe('worker_catalog_unavailable');expect((await f.harness.behavior.callRpc('profiles.get',{profileId:'OMITTED'}) as any).settings.enabled).toBe(true);
  f.setReady(true);f.harness.sdk.stub('providers.models',async()=>({modelLoadError:null,providers:[{id:selected.providerId,available:true}],models:[{model:selected.model,supportedReasoningEfforts:[{reasoningEffort:'low'}],supportedServiceTiers:[]}]}));
  expect((await f.call(run('FAST'))).error.code).toBe('worker_selection_invalid');expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(3);
});
it('M13 M15 consent revalidates scope/model/revision and native decline cannot dispatch',async()=>{
  const f=await fixture();let record=await enable(f,'REVIEW',{consentMode:'EXPLICIT_REQUIRED'});
  const pending=f.call(run());await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
  record=(await f.harness.behavior.callRpc('profiles.update',{profileId:'REVIEW',expectedRevision:record.revision,profile:{...record.profile,name:'Changed'},settings:record.settings}) as any).record;
  f.harness.behavior.submitInteraction(f.harness.inspection.pendingInteractions[0].id,true);expect((await pending).error.code).toBe('configuration_changed');
  const declined=f.call(run());await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));f.harness.behavior.submitInteraction(f.harness.inspection.pendingInteractions[0].id,false);expect((await declined).error.code).toBe('delegation_not_authorized');
  const accepted=f.call(run());await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));f.harness.behavior.submitInteraction(f.harness.inspection.pendingInteractions[0].id,true);expect((await accepted).status).toBe('completed');
  expect(JSON.parse((f.db.prepare('SELECT consent_json FROM research_tasks').get() as any).consent_json)).toMatchObject({mode:'EXPLICIT_REQUIRED',source:'bb.ui.requestInput'});expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});
it('M04 M15 uncertain spawn keeps capacity and never retries or switches model',async()=>{
  const f=await fixture();await enable(f);f.setSpawnError();expect((await f.call(run())).error.code).toBe('spawn_uncertain');expect((await f.call(run())).error.code).toBe('profile_capacity_reached');expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});
it.each(['scope','model','consent','revision'])('M13 changed %s before reservation fails closed after native consent',async field=>{
  const f=await fixture();const record=await enable(f,'REVIEW',{consentMode:'EXPLICIT_REQUIRED'});
  const pending=f.call(run());await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
  await f.harness.behavior.callRpc('profiles.update',{profileId:'REVIEW',expectedRevision:record.revision,profile:field==='model'?{...record.profile,selection:{...selected,serviceTier:'fast'}}:field==='revision'?{...record.profile,name:'Changed revision'}:record.profile,settings:{...record.settings,...(field==='scope'?{projects:{mode:'selected',ids:['other']}}:{}),...(field==='consent'?{consentMode:'PREAUTHORIZED'}:{})}});
  f.harness.behavior.submitInteraction(f.harness.inspection.pendingInteractions[0].id,true);expect((await pending).error.code).toBe('configuration_changed');expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);expect(f.db.prepare('SELECT COUNT(*) n FROM research_tasks').get()).toEqual({n:0});
});
it('M13 copies configuration before the first await and rejects configuration changes during validation',async()=>{
  const f=await fixture();const record=await enable(f);let changed=false;
  f.harness.sdk.stub('providers.models',async()=>{
    if(!changed){changed=true;await f.harness.behavior.callRpc('profiles.update',{profileId:'REVIEW',expectedRevision:record.revision,profile:{...record.profile,name:'Mutated during validation'},settings:{...record.settings,enabled:false}});}
    return {modelLoadError:null,providers:[{id:selected.providerId,available:true}],models:[{model:selected.model,supportedReasoningEfforts:[{reasoningEffort:'low'}]}]};
  });
  expect((await f.call(run())).error.code).toBe('configuration_changed');expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});
it('M13 rechecks Manager environment before reservation',async()=>{
  const f=await fixture();await enable(f);let reads=0;
  f.harness.sdk.stub('threads.get',async({threadId}:any)=>makeThreadResponse({id:threadId,projectId:'project',parentThreadId:null,environmentId:++reads===1?'env':'env-moved'}));
  expect((await f.call(run())).error.code).toBe('configuration_changed');expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);expect(f.db.prepare('SELECT COUNT(*) n FROM research_tasks').get()).toEqual({n:0});
});
it('M06 M13 operation snapshot and decoder survive profile OFF/edit after reservation and restart',async()=>{
  const f=await fixture();const record=await enable(f);
  f.harness.sdk.stub('threads.spawn',async()=>{await f.harness.behavior.callRpc('profiles.update',{profileId:'REVIEW',expectedRevision:record.revision,profile:{...record.profile,selection:null,workerInstructions:'New instruction'},settings:{...record.settings,enabled:false}});return makeThreadResponse({id:'worker'});});
  expect((await f.call(run())).status).toBe('completed');const row=f.db.prepare('SELECT * FROM research_tasks').get() as any;
  expect(JSON.parse(row.applied_config_json)).toMatchObject({selection:selected,profile:{workerInstructions:record.profile.workerInstructions},revision:record.revision,result_contract:'text-v2'});
  await f.harness.behavior.setSettings({enabled:false});expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:row.task_id}) as string)).toMatchObject({status:'completed',output:'A useful text result'});
});
it('M04 both public RESEARCH tools contend atomically while custom profiles remain independent',async()=>{
  const f=await fixture();const own=emptyProjectConfig('project');own.enabled=true;own.profiles.RESEARCH.selection=selected;await f.harness.behavior.callRpc('project.save',own);await f.harness.behavior.callRpc('routing.save',{mode:'normal',projectIds:['project']});await enable(f);
  let release!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;});let waiting=false;
  let terminal=false;
  f.harness.sdk.stub('threads.events.list',async({types}:any)=>types[0]==='turn/completed'?(terminal?[{type:'turn/completed',scope:{kind:'turn',turnId:'t'},seq:2,data:{status:'completed'}}]:[]):types[0]==='client/turn/requested'?[{type:'client/turn/requested',seq:1,data:{execution:selected}}]:[]);
  f.harness.sdk.stub('threads.wait',async()=>{waiting=true;await hold;return {matched:true};});
  f.setOutput('{"findings":["fact"],"references":[],"uncertainties":[]}');const legacy=f.harness.behavior.callAgentTool('delegate_research',{task:'task',expectedOutput:'facts'},f.ctx);
  await vi.waitFor(()=>expect(waiting).toBe(true));expect((await f.call(run('RESEARCH'))).error.code).toBe('profile_capacity_reached');
  expect((f.db.prepare('SELECT COUNT(*) n FROM research_tasks WHERE profile=?').get(RESEARCH_ID) as any).n).toBe(1);terminal=true;release();await legacy;expect((await f.call(run())).status).toBe('completed');
});
it('M12 A-ready and B-unavailable are checked in their actual environments and do not disable the profile',async()=>{
  const f=await fixture(),role=await enable(f);
  f.harness.sdk.stub('threads.get',async({threadId}:any)=>makeThreadResponse({id:threadId,projectId:threadId==='manager-b'?'project-b':'project',parentThreadId:threadId==='worker'?'manager':null,environmentId:threadId==='manager-b'?'env-b':'env',providerId:selected.providerId,status:'idle',updatedAt:1}));
  f.harness.sdk.stub('environments.get',async({environmentId}:any)=>({id:environmentId,projectId:environmentId==='env-b'?'project-b':'project',status:'ready',hostId:'host',path:'C:/fixture'}));
  f.harness.sdk.stub('providers.models',async({environmentId}:any)=>({modelLoadError:environmentId==='env-b'?'Unavailable in B':null,providers:[{id:selected.providerId,available:true}],models:[{model:selected.model,supportedReasoningEfforts:[{reasoningEffort:'low'}]}]}));
  expect((await f.call(run())).status).toBe('completed');const ctx={...f.ctx,projectId:'project-b',threadId:'manager-b'};
  const b=JSON.parse(await f.harness.behavior.callAgentTool('delegate_agent',run(),ctx) as string);expect(b.error.code).toBe('worker_catalog_unavailable');
  const list=JSON.parse(await f.harness.behavior.callAgentTool('delegate_agent',{action:'list'},ctx) as string);expect(list.items[0]).toMatchObject({profileId:role.profile.profileId,modelReady:false,readinessCode:'worker_catalog_unavailable'});expect((await f.harness.behavior.callRpc('profiles.get',{profileId:'REVIEW'}) as any).settings.enabled).toBe(true);expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});
it('M16 SDK session exposure boundary is source evidence only and pinned dependencies stay unchanged',async()=>{
  const sdk=readFileSync(new URL('./node_modules/@get-bb/plugin-sdk/bundled-types/bb-plugin-sdk.d.ts',import.meta.url),'utf8');expect(sdk).toContain('Tools take effect when the provider session is next started or resumed');
  const pkg=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8')),lock=JSON.parse(readFileSync(new URL('./package-lock.json',import.meta.url),'utf8'));expect(pkg.devDependencies['@get-bb/plugin-sdk']).toBe('0.6.255');expect(lock.packages['node_modules/@get-bb/plugin-sdk'].version).toBe('0.6.255');
  const f=await fixture();expect(f.harness.registrations.agentTools.map(t=>t.name)).toEqual(['delegate_research','delegate_agent']);expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});
it('M03 M04 general and legacy RESEARCH share one identity while retaining common/project overrides and old JSON transport',async()=>{
  const f=await fixture();const common=emptyGlobalConfig();common.fallbackEnabled=true;common.profiles.RESEARCH={...common.profiles.RESEARCH,selection:selected,consentMode:'PREAUTHORIZED'};
  await f.harness.behavior.callRpc('global.save',common);const own=emptyProjectConfig('project');own.enabled=true;own.profiles.RESEARCH={...own.profiles.RESEARCH,selection:selected,workerInstructions:'Personal override'};await f.harness.behavior.callRpc('project.save',own);await f.harness.behavior.callRpc('routing.save',{mode:'normal',projectIds:['project']});
  f.setOutput('{"findings":["fact"],"references":[],"uncertainties":[]}');
  const legacy=JSON.parse(await f.harness.behavior.callAgentTool('delegate_research',{task:'task',expectedOutput:'facts'},f.ctx) as string);expect(legacy).toMatchObject({status:'completed',findings:['fact']});expect(legacy).not.toHaveProperty('profileId');
  expect((await f.call(run('RESEARCH')))).toMatchObject({status:'completed',profileId:RESEARCH_ID,output:'{"findings":["fact"],"references":[],"uncertainties":[]}'});
  const rows=f.db.prepare('SELECT profile,result_contract,applied_config_json FROM research_tasks').all() as any[];expect(rows.map(r=>r.result_contract)).toEqual(['legacy-research-v1','text-v2']);expect(rows.every(r=>JSON.parse(r.applied_config_json).profile.workerInstructions==='Personal override')).toBe(true);
});

it('starts in background, polls active work, reuses the verified cached result',async()=>{
  const f=await fixture();await enable(f);
  let active=true;
  f.harness.sdk.stub('threads.get',async({threadId}:any)=>makeThreadResponse({
    id:threadId,projectId:'project',parentThreadId:threadId==='worker'?'manager':null,
    environmentId:'env',providerId:selected.providerId,status:active && threadId==='worker'?'active':'idle',updatedAt:1
  }));
  const ticket=await f.call({...run(),action:'start'});
  expect(ticket).toMatchObject({status:'pending',taskId:expect.any(String),workerThreadId:'worker'});
  expect(f.harness.inspection.sdk.callsTo('threads.wait')).toHaveLength(0);
  const poll={action:'status',taskId:ticket.taskId};
  expect(await f.call(poll)).toEqual(ticket);
  expect(await f.call(run())).toEqual(ticket);
  expect(f.db.prepare('SELECT execution_state FROM research_tasks').get()).toEqual({execution_state:'running'});
  active=false;
  const result=await f.call(poll);
  expect(result).toMatchObject({status:'completed',output:'A useful text result'});
  f.setOutput('changed');
  expect(await f.call(poll)).toEqual(result);
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
  expect(f.harness.inspection.sdk.callsTo('threads.output')).toHaveLength(1);
});
it('does not disclose results to another manager or after revocation',async()=>{
  const f=await fixture();await enable(f);
  const {taskId}=await f.call({...run(),action:'start'});
  const poll={action:'status',taskId};
  const foreign=await f.harness.behavior.callAgentTool('delegate_agent',poll,{...f.ctx,threadId:'other'});
  expect(JSON.parse(foreign as string).error.code).toBe('task_unavailable');
  expect((await f.call({...poll,taskId:'missing'})).error.code).toBe('task_unavailable');
  await f.harness.behavior.setSettings({enabled:false});
  expect((await f.call(poll)).error.code).toBe('task_unavailable');
  expect(f.harness.inspection.sdk.callsTo('threads.output')).toHaveLength(0);
});
it.each([0,301,86400])('profile waitSeconds %i persists and expiry is recoverable',async seconds=>{
  const f=await fixture();const role=await enable(f);
  await f.harness.behavior.callRpc('profiles.update',{profileId:role.profile.profileId,expectedRevision:2,
    profile:{...role.profile,waitSeconds:seconds},settings:role.settings});
  f.harness.sdk.stub('threads.wait',async()=>({matched:false}));
  const ticket=await f.call(run());
  expect(ticket.status).toBe('pending');
  const waits=f.harness.inspection.sdk.callsTo('threads.wait');
  expect(waits).toHaveLength(Number(seconds>0));
  expect(waits.reduce((sum,[args]:any)=>sum+args.timeoutMs,0)).toBeLessThanOrEqual(45000);
  expect((await f.call({action:'status',taskId:ticket.taskId})).status).toBe('completed');
});
it('prevents duplicate active dispatch even when two slots are available',async()=>{
  const f=await fixture();await enable(f,'REVIEW',{}, {maxConcurrentWorkers:2});
  f.harness.sdk.stub('threads.events.list',async()=>[]);
  const ticket=await f.call({...run(),action:'start'});
  expect(await f.call({...run(),action:'start'})).toEqual(ticket);
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});
it('rejects invalid background actions before dispatch',async()=>{
  const f=await fixture();
  for(const input of [{action:'status'}, {...run(),action:'status',taskId:'x'}, {...run(),taskId:'x'}, {action:'start'}])
    await expect(f.call(input)).rejects.toThrow();
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});

it('recovers original tasks after deletion and respects revocation without another spawn',async()=>{
  const f=await fixture(),record=await enable(f);
  const ticket=await f.call({...run(),action:'start'});
  await f.harness.behavior.callRpc('profiles.delete',{profileId:record.profile.profileId,expectedRevision:record.revision});
  const list=()=>f.call({action:'tasks'});
  expect((await list()).items).toMatchObject([{taskId:ticket.taskId,issued:false}]);
  await f.harness.behavior.setSettings({enabled:false});
  expect((await list()).items).toEqual([]);
  const read=()=>f.call({action:'status',taskId:ticket.taskId});
  expect((await read()).status).toBe('error');
  await f.harness.behavior.setSettings({enabled:true});
  expect((await read()).output).toBe('A useful text result');
  expect((await list()).items[0].issued).toBe(true);
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});
it('does not cache a transient read error or start another Worker',async()=>{
  const f=await fixture();await enable(f);
  const ticket=await f.call({...run(),action:'start'});
  f.harness.sdk.stub('threads.output',async()=>{throw new Error('offline');});
  const poll=()=>f.call({action:'status',taskId:ticket.taskId});
  expect((await poll()).status).toBe('error');
  f.harness.sdk.stub('threads.output',async()=>({output:'recovered'}) as any);
  expect((await poll()).output).toBe('recovered');
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});
it.each(['failed','interrupted'])('confirms %s and frees capacity without reading output',async status=>{
  const f=await fixture();await enable(f);
  const ticket=await f.call({...run(),action:'start'});
  f.harness.sdk.stub('threads.events.list',async({types}:any)=>(types[0]==='turn/completed'?[{type:'turn/completed',seq:2,scope:{kind:'turn',turnId:'one'},data:{status}}]:[{type:'client/turn/requested',seq:1,data:{execution:selected}}]) as any);
  expect(await f.harness.behavior.callRpc('runs.check',{id:ticket.taskId})).toBe(true);
  expect((await f.call({action:'tasks'})).items[0]).toMatchObject({state:'finished',issued:false});
  expect((await f.call({action:'status',taskId:ticket.taskId})).error.code).toBe('worker_'+status);
  expect(f.harness.inspection.sdk.callsTo('threads.output')).toHaveLength(0);
});
it('protects preferences, access and diagnostics from plugin callers',async()=>{
  const f=await fixture();
  for(const [method,input] of Object.entries({'router.set':{enabled:false},'runs.page':{offset:0,attention:false},'runs.check':{id:'one'},'routing.get':null,'global.get':null,'policies.get':null,'policies.defaults':null}))
    await expect(f.harness.behavior.callRpc(method,input,{experimental_caller:{kind:'plugin',pluginId:'other'}})).rejects.toThrow(/client/);
  expect((await f.call({action:'list'})).status).toBe('completed');
});
it('BB timeout leaves a recoverable task and never replays execution',async()=>{
  const f=await fixture();await enable(f);
  f.harness.sdk.stub('threads.wait',async()=>{throw Object.assign(new Error('timeout'),{name:'ThreadWaitTimeoutError'});});
  const ticket=await f.call(run());
  expect(ticket.status).toBe('pending');
  expect((await f.call({action:'status',taskId:ticket.taskId})).status).toBe('completed');
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});

it('recovers complete verified long text by page and rejects replaced output',async()=>{
  const f=await fixture();await enable(f);
  const output='abc'.repeat(2200);f.setOutput(output);
  const {taskId}=await f.call({...run(),action:'start',task:'t'.repeat(8000)});
  expect((await f.call({action:'status',taskId})).truncated).toBe(true);
  const read=(offset:number)=>f.call({action:'output',taskId,offset});
  const first=await read(0),last=await read(first.nextOffset);
  expect(first.output+last.output).toBe(output);
  expect(last.nextOffset).toBeNull();
  f.setOutput(output+'new');
  expect((await read(0)).error.code).toBe('task_unavailable');
});
it('settles idempotently on BB events but never reads before request',async()=>{
  const f=await fixture();await enable(f);
  const {taskId}=await f.call({...run(),action:'start'});
  const thread=makeThreadResponse({id:'worker',projectId:'project',parentThreadId:'manager',environmentId:'env'});
  for(let i=0;i<2;i++)await f.harness.behavior.emitThreadEvent('thread.idle',{thread,lastAssistantText:null});
  const [item]=(await f.call({action:'tasks'})).items;
  expect(item).toMatchObject({taskId,state:'finished',issued:false});
  expect(f.harness.inspection.sdk.callsTo('threads.output')).toHaveLength(0);
  expect((await f.call({action:'status',taskId})).status).toBe('completed');
});

it('paginates old unresolved records independently and never creates Workers from diagnostics',async()=>{
  const f=await fixture();await enable(f);
  await f.call({...run(),action:'start'});
  f.db.exec("UPDATE research_tasks SET execution_state='unknown',reconciliation_required=1,created_at='2001-01-01 01:00:00'");
  for(let i=0;i<22;i++)f.db.prepare("INSERT INTO research_tasks(task_id,manager_id,project_id,state,execution_state,result_state,created_at,updated_at,profile,reconciliation_required) VALUES (?, 'manager','project','reserved','finished','valid',datetime('now'),datetime('now'),'RESEARCH',0)").run('other-'+i);
  const page=(offset:number,attention=false)=>f.harness.behavior.callRpc('runs.page',{offset,attention}) as Promise<any[]>;
  expect(await page(0)).toHaveLength(21);
  expect((await page(20)).at(-1).state).toBe('unknown');
  expect(await page(0,true)).toHaveLength(1);
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
});
it('names the Manager chat of each run, archived chats included, and keeps the journal without BB',async()=>{
  const f=await fixture();await enable(f);await f.call({...run(),action:'start'});
  const add=(id:string,manager:string)=>f.db.prepare("INSERT INTO research_tasks(task_id,manager_id,project_id,state,execution_state,result_state,created_at,updated_at,profile,reconciliation_required) VALUES (?,?,'project','reserved','finished','valid',datetime('now'),datetime('now'),'RESEARCH',0)").run(id,manager);
  add('old','archived-manager');add('lost','deleted-manager');
  const titles=async()=>Object.fromEntries((await f.harness.behavior.callRpc('runs.page',{offset:0,attention:false}) as any[]).map(row=>[row.managerId,row.managerTitle]));
  const threads:any[]=[{id:'manager',title:null,titleFallback:'Order form',archived:false},{id:'archived-manager',title:'Stock check',titleFallback:null,archived:true}];
  f.harness.sdk.stub('threads.list',async({threadIds,archived}:any)=>threads.filter(t=>threadIds.includes(t.id) && t.archived===archived) as any);
  expect(await titles()).toEqual({manager:'Order form','archived-manager':'Stock check','deleted-manager':null});
  f.harness.sdk.stub('threads.list',async()=>{throw new Error('offline');});
  expect(await titles()).toEqual({manager:null,'archived-manager':null,'deleted-manager':null});
});
it('stores language separately from profiles and synchronizes the master switch',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;
  const before=await rpc.callRpc('profiles.list',{});
  await rpc.callRpc('router.set',{language:'ru'});
  await rpc.callRpc('router.set',{enabled:false});
  expect((await f.call({action:'list'})).status).toBe('error');
  expect(await rpc.callRpc('profiles.list',{})).toEqual(before);
});

it('recovers after a missed idle event on reload without dispatching',async()=>{
  const f=await fixture();await enable(f);
  const ticket=await f.call({...run(),action:'start'});
  const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});
  try{
    const rows=await next.harness.behavior.callRpc('runs.list',null) as any[];
    expect(rows[0]).toMatchObject({id:ticket.taskId,executionState:'finished',resultState:'pending'});
    await next.harness.behavior.setSettings({enabled:true});
    const result=await next.harness.behavior.callAgentTool('delegate_agent',{action:'status',taskId:ticket.taskId},f.ctx);
    expect(JSON.parse(result as string).output).toBe('A useful text result');
    expect(next.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
  }finally{await next.harness.lifecycle.dispose();}
});
it('withholds output if access is revoked during Auto and permits later retrieval',async()=>{
  const f=await fixture();await enable(f);
  f.harness.sdk.stub('threads.wait',async()=>{
    await f.harness.behavior.setSettings({enabled:false});
    return {matched:true} as any;
  });
  const result=await f.call(run());
  expect(result.status).toBe('error');
  expect(JSON.stringify(result)).not.toContain('A useful text result');
  await f.harness.behavior.setSettings({enabled:true});
  const [task]=(await f.call({action:'tasks'})).items;
  expect(task.issued).toBe(false);
  expect((await f.call({action:'status',taskId:task.taskId})).output).toBe('A useful text result');
});
it('requires explicit terminal evidence for thread.failed, with no background output read',async()=>{
  const f=await fixture();await enable(f);
  const ticket=await f.call({...run(),action:'start'});
  const thread=makeThreadResponse({id:'worker',projectId:'project',environmentId:'env',parentThreadId:'manager',status:'error',providerId:selected.providerId});
  f.harness.sdk.stub('threads.get',async({threadId}:any)=>threadId==='worker'?thread:makeThreadResponse({id:threadId,projectId:'project',environmentId:'env',parentThreadId:null}));
  let terminal=false;
  f.harness.sdk.stub('threads.events.list',async({types}:any)=>(types[0]==='turn/completed'?(terminal?[{type:'turn/completed',seq:2,scope:{kind:'turn',turnId:'one'},data:{status:'failed'}}]:[]):[{type:'client/turn/requested',seq:1,data:{execution:selected}}]) as any);
  const emit=()=>f.harness.behavior.emitThreadEvent('thread.failed',{thread,error:'test failure'});
  await emit();
  expect((await f.call({action:'tasks'})).items[0].state).toBe('running');
  terminal=true;await emit();
  expect((await f.call({action:'tasks'})).items[0]).toMatchObject({taskId:ticket.taskId,state:'finished',issued:false});
  expect(f.harness.inspection.sdk.callsTo('threads.output')).toHaveLength(0);
});

it('rejects oversized effective Researcher instructions even for disabled updates and imports',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;
  const before=await rpc.callRpc('profiles.get',{profileId:RESEARCH_ID}) as any;
  const profile={...before.profile,managerInstructions:'x'.repeat(2000),expectedOutput:'y'.repeat(2000)};
  await expect(rpc.callRpc('profiles.update',{profileId:RESEARCH_ID,profile,settings:before.settings,expectedRevision:before.revision})).rejects.toThrow(/4000/);
  await expect(rpc.callRpc('profiles.import',{mode:'update',expectedRevision:before.revision,jsonText:JSON.stringify(profile)})).rejects.toThrow(/4000/);
  expect(await rpc.callRpc('profiles.get',{profileId:RESEARCH_ID})).toEqual(before);
  await enable(f);
  expect((await f.call(run())).status).toBe('completed');
});
it('counts separator when validating appended instructions and leaves overrides intact on rejection',async()=>{
  const f=await fixture(),record=await enable(f,'REVIEW',{}, {workerInstructions:'w'.repeat(2000)});
  const profileId=record.profile.profileId;
  await expect(f.harness.behavior.callRpc('profiles.saveOverride',{profileId,projectId:'project',patch:{workerAppend:'a'.repeat(2000)},expectedRevision:0})).rejects.toThrow(/4000/);
  expect(await f.harness.behavior.callRpc('profiles.overrides',{profileId})).toEqual([]);
});

/** Worker event log in BB order: every message is a request, accepted by one turn. */
function worker(f:Awaited<ReturnType<typeof fixture>>){
  const log:any[]=[];const w={status:'active',log};
  const add=(type:string,data:any,turnId?:string)=>log.push({type,seq:log.length+1,scope:turnId?{kind:'turn',turnId}:{kind:'thread'},data});
  f.harness.sdk.stub('threads.get',async({threadId}:any)=>makeThreadResponse({id:threadId,projectId:'project',parentThreadId:threadId==='worker'?'manager':null,environmentId:'env',providerId:selected.providerId,status:(threadId==='worker'?w.status:'idle') as any,updatedAt:log.length}));
  f.harness.sdk.stub('threads.events.list',async({types,limit}:any)=>log.filter(e=>types.includes(e.type)).reverse().slice(0,Number(limit??100)) as any);
  f.harness.sdk.stub('threads.list',async({threadIds}:any)=>threadIds.includes('worker')?[{id:'worker',status:w.status}] as any:[]);
  const emit=(name:'thread.idle'|'thread.active')=>f.harness.behavior.emitThreadEvent(name,{thread:makeThreadResponse({id:'worker'}),lastAssistantText:null} as any);
  return Object.assign(w,{
    ask(id:string,execution:any=selected){add('client/turn/requested',{requestId:id,execution});},
    accept(id:string,turn:string){add('turn/input/accepted',{clientRequestId:id},turn);w.status='active';},
    end(turn:string,status='completed'){add('turn/completed',{status},turn);w.status='idle';},emit
  });
}
const state=(f:Awaited<ReturnType<typeof fixture>>)=>(f.db.prepare('SELECT execution_state s FROM research_tasks').get() as any).s;
it('returns the last turn after interrupt plus follow-up, the test1 sequence',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'}),status=()=>f.call({action:'status',taskId:ticket.taskId});
  w.end('t1','interrupted');await w.emit('thread.idle');expect(state(f)).toBe('finished');
  expect((await status()).error.code).toBe('worker_interrupted');
  w.ask('b');w.accept('b','t2');await w.emit('thread.active');expect(state(f)).toBe('running');
  expect((await f.call({action:'list'})).items[0].slots).toEqual({free:0,limit:1});
  expect(await status()).toEqual(ticket);
  w.end('t2');f.setOutput('Second answer');await w.emit('thread.idle');
  expect(await status()).toMatchObject({status:'completed',output:'Second answer'});
  expect((await f.call({action:'list'})).items[0].slots).toEqual({free:1,limit:1});
});
it('replaces a delivered result after a follow-up even when no thread event was seen',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'}),status=()=>f.call({action:'status',taskId:ticket.taskId});
  w.end('t1');expect((await status()).output).toBe('A useful text result');
  w.ask('b');w.accept('b','t2');expect((await status()).status).toBe('pending');
  w.end('t2');f.setOutput('Corrected');expect((await status()).output).toBe('Corrected');
});
it('accepts a message steered into the running turn',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'});w.ask('b');w.accept('b','t1');w.end('t1');
  expect((await f.call({action:'status',taskId:ticket.taskId})).status).toBe('completed');
});
it('never takes an earlier turn for the answer to a later message',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'});w.ask('b');w.end('t1');await w.emit('thread.idle');
  expect(state(f)).toBe('running');expect((await f.call({action:'status',taskId:ticket.taskId})).error.message).toBe('worker_request_after_completion');
  w.accept('b','t2');w.end('t2');expect((await f.call({action:'status',taskId:ticket.taskId})).status).toBe('completed');
});
it('keeps the verified result when the follow-up runs on another model',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'});w.end('t1');const first=await f.call({action:'status',taskId:ticket.taskId});
  w.ask('b',{...selected,model:'other'});w.accept('b','t2');w.end('t2');f.setOutput('Other');await w.emit('thread.idle');
  expect(await f.call({action:'status',taskId:ticket.taskId})).toEqual(first);
});
it.each([[['accept-edits','auto','full'],'auto'],[['accept-edits','full'],'accept-edits'],[['full'],'accept-edits'],[undefined,'accept-edits']])('starts Workers for provider modes %j as %s',async(modes,expected)=>{
  const f=await fixture();await enable(f);
  f.harness.sdk.stub('providers.models',async()=>({modelLoadError:null,providers:[{id:selected.providerId,available:true,...(modes?{capabilities:{permissionModes:modes}}:{})}],models:[{model:selected.model,supportedReasoningEfforts:[{reasoningEffort:selected.reasoningLevel}]}]}) as any);
  expect((await f.call(run())).status).toBe('completed');
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')[0][0]).toMatchObject({permissionMode:expected,executionInputSources:{permissionMode:'explicit'}});
});
it('tells the Manager not to poll and names a waiting approval',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'});expect(ticket.next).toMatch(/Do not poll.*end your turn/);
  f.harness.sdk.stub('threads.interactions.list',async()=>[{}] as any);
  const waiting=await f.call({action:'status',taskId:ticket.taskId});expect(waiting).toMatchObject({status:'pending',waitingForApproval:true});expect(waiting.next).toMatch(/Tell the user/);
  const tool=f.harness.registrations.agentTools.find(t=>t.name==='delegate_agent')!;expect(tool.description).toMatch(/free slots/);expect(tool.description).toMatch(/do not poll/);
});

/** Runs `action` once, while BB answers the first event request of this type. */
function during(f:Awaited<ReturnType<typeof fixture>>,w:ReturnType<typeof worker>,type:string,action:()=>unknown){
  let done=false;
  f.harness.sdk.stub('threads.events.list',async({types,limit}:any)=>{
    const events=w.log.filter(e=>types.includes(e.type)).reverse().slice(0,Number(limit??100));
    if(!done && types[0]===type){done=true;await action();}
    return events as any;
  });
}
const evidence=(f:Awaited<ReturnType<typeof fixture>>)=>JSON.parse((f.db.prepare('SELECT completion_evidence_json e FROM research_tasks').get() as any).e);
it.each(['delegate_agent','delegate_research'])('R1 never stores one turn under the next one, %s',async tool=>{
  const f=await fixture(),legacy=tool==='delegate_research';
  if(legacy){const record=await f.harness.behavior.callRpc('profiles.get',{profileId:RESEARCH_ID}) as any;
    await f.harness.behavior.callRpc('profiles.update',{profileId:RESEARCH_ID,expectedRevision:record.revision,profile:{...record.profile,selection:selected},settings:{...record.settings,enabled:true,projects:{mode:'all',ids:[]}}});
  }else await enable(f);
  const answer=(text:string)=>f.setOutput(legacy?JSON.stringify({findings:[text],references:[],uncertainties:[]}):text);
  const w=worker(f);w.ask('a');w.accept('a','t1');answer('First');
  let taskId:string;
  if(legacy){f.harness.sdk.stub('threads.wait',async()=>({matched:false}) as any);await f.harness.behavior.callAgentTool(tool,{task:'Review',expectedOutput:'Facts'},f.ctx);taskId=(await f.call({action:'tasks'})).items[0].taskId;}
  else taskId=(await f.call({...run(),action:'start'})).taskId;
  w.end('t1');
  during(f,w,'thread/tokenUsage/updated',async()=>{w.ask('b');w.accept('b','t2');w.end('t2');answer('Corrected');await w.emit('thread.idle');});
  for(let i=0;i<2;i++){const result=await f.call({action:'status',taskId});expect(legacy?result.findings:[result.output]).toEqual(['Corrected']);}
  expect(evidence(f)).toMatchObject({turnId:'t2',issued:1});
});
it('R1 returns pending when the next turn starts while the first is read',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'}),status=()=>f.call({action:'status',taskId:ticket.taskId});w.end('t1');
  during(f,w,'thread/tokenUsage/updated',async()=>{w.ask('b');w.accept('b','t2');await w.emit('thread.active');});
  expect(await status()).toEqual(ticket);expect(state(f)).toBe('running');
  w.end('t2');f.setOutput('Corrected');expect((await status()).output).toBe('Corrected');
});
it('R2 counts a follow-up whose event was missed before list and start',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'});w.end('t1');await f.call({action:'status',taskId:ticket.taskId});
  const next=()=>f.call({...run(),task:'Another task',action:'start'}),spawns=()=>f.harness.inspection.sdk.callsTo('threads.spawn').length;
  w.ask('b');w.accept('b','t2');
  expect((await next()).error.code).toBe('profile_capacity_reached');expect(spawns()).toBe(1);
  expect((await f.call({action:'list'})).items[0].slots).toEqual({free:0,limit:1});
  w.end('t2');expect((await f.call({action:'list'})).items[0].slots).toEqual({free:1,limit:1});
  w.ask('c');w.accept('c','t3');expect((await f.call({action:'list'})).items[0].slots).toEqual({free:0,limit:1});
  w.end('t3');expect((await next()).status).toBe('pending');expect(spawns()).toBe(2);
});
it('R2 leaves the slot free for a follow-up on another model and when BB cannot list threads',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  await f.call({...run(),action:'start'});w.end('t1');await w.emit('thread.idle');
  w.ask('b',{...selected,model:'other'});w.accept('b','t2');
  expect((await f.call({action:'list'})).items[0].slots.free).toBe(1);
  f.harness.sdk.stub('threads.list',async()=>{throw new Error('offline');});
  expect((await f.call({action:'list'})).items[0].slots.free).toBe(1);
});
it('R2 takes the slot back on reload while the follow-up runs',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  await f.call({...run(),action:'start'});w.end('t1');await w.emit('thread.idle');expect(state(f)).toBe('finished');
  w.ask('b');w.accept('b','t2');
  // A reloaded fake host starts with the original stubs, so loading reads this Worker through the previous one.
  const sdk=f.bb.sdk;
  const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(new Proxy(bb,{get:(target,key)=>key==='sdk'?sdk:Reflect.get(target,key)}));});
  try{expect((await next.harness.behavior.callRpc('runs.list',null) as any[])[0].executionState).toBe('running');}
  finally{await next.harness.lifecycle.dispose();}
});
it('R2 asks BB for at most 200 threads at once and only about this Manager',async()=>{
  const f=await fixture();await enable(f);const asked:string[][]=[];
  const add=f.db.prepare("INSERT INTO research_tasks(task_id,manager_id,project_id,worker_id,state,execution_state,result_state,completion_evidence_json,created_at,updated_at,profile,reconciliation_required) VALUES (?,?,'project',?,'reserved','finished','valid','{}',datetime('now'),datetime('now'),'RESEARCH',0)");
  for(let i=0;i<201;i++)add.run('old-'+i,'manager','worker-'+i);add.run('foreign','other-manager','worker-foreign');
  f.harness.sdk.stub('threads.list',async({threadIds}:any)=>{asked.push(threadIds);return [];});
  await f.call({action:'list'});
  expect(asked.map(ids=>ids.length)).toEqual([200,1]);expect(asked.flat()).not.toContain('worker-foreign');
});
it('N1 a result marked as issued meanwhile does not lose the follow-up event',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  await f.call({...run(),action:'start'});w.end('t1');await w.emit('thread.idle');
  w.ask('b');w.accept('b','t2');
  during(f,w,'client/turn/requested',()=>f.db.exec("UPDATE research_tasks SET completion_evidence_json=json_set(completion_evidence_json,'$.issued',1)"));
  await w.emit('thread.active');expect(state(f)).toBe('running');
});
it.each(['threads.wait','threads.get','threads.events.list','threads.output'] as const)('R3 keeps the text of a %s error in the journal only',async method=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const fail=async()=>{throw new Error('SDK_MARKER_123');};
  if(method!=='threads.wait'){f.harness.sdk.stub('threads.wait',async()=>{w.end('t1');f.harness.sdk.stub(method,fail);return {matched:true} as any;});}
  else f.harness.sdk.stub(method,fail);
  const result=await f.call(run());
  expect(result.error.code).toBe('worker_unverified');expect(JSON.stringify(result)).not.toContain('SDK_MARKER');
  expect((f.db.prepare('SELECT diagnostic d FROM research_tasks').get() as any).d).toBe('SDK_MARKER_123');
});
it('R4 withholds the task list and a pending status when Router is turned off during the request',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'});
  const off=()=>f.harness.behavior.setSettings({enabled:false}),on=()=>f.harness.behavior.setSettings({enabled:true});
  const environment={id:'env',projectId:'project',status:'ready',hostId:'host',path:'C:/fixture'} as any;
  f.harness.sdk.stub('environments.get',async()=>{await off();return environment;});
  const list=await f.call({action:'tasks'});expect(list).toMatchObject({status:'error',items:[],nextCursor:null});expect(JSON.stringify(list)).not.toContain(ticket.taskId);
  f.harness.sdk.stub('environments.get',async()=>environment);await on();
  f.harness.sdk.stub('threads.interactions.list',async()=>{await off();return [];});
  const status=await f.call({action:'status',taskId:ticket.taskId});
  expect(status.error.code).toBe('task_unavailable');expect(JSON.stringify(status)).not.toContain('"worker"');
  f.harness.sdk.stub('threads.interactions.list',async()=>[]);await on();
  expect(await f.call({action:'status',taskId:ticket.taskId})).toEqual(ticket);
});
it('asks before launching an imported profile, shows what the Worker gets, and stops asking when the user allows it',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;
  f.harness.sdk.stub('projects.get',async({projectId}:any)=>({id:projectId,name:'My project'}) as any);
  const save=async(record:any,settings:any={})=>(await rpc.callRpc('profiles.update',{profileId:record.profile.profileId,expectedRevision:record.revision,profile:record.profile,settings:{...record.settings,enabled:true,projects:{mode:'all',ids:[]},...settings}}) as any).record;
  const text=JSON.stringify(profile());let imported=await rpc.callRpc('profiles.import',{jsonText:text}) as any;
  expect(imported.settings).toEqual({enabled:false,projects:{mode:'selected',ids:[]},consentMode:'EXPLICIT_REQUIRED'});
  expect((await rpc.callRpc('profiles.import',{jsonText:text,mode:'copy'}) as any).settings.consentMode).toBe('EXPLICIT_REQUIRED');
  expect((await rpc.callRpc('profiles.create',profile('OWN')) as any).settings.consentMode).toBe('PREAUTHORIZED');
  imported=await save(imported);const id=imported.profile.profileId;
  const launch=f.call(run(id));await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
  const [request]=f.harness.inspection.pendingInteractions;
  expect(request.payload).toMatchObject({projectName:'My project',permissionMode:'accept-edits',workerInstructions:profile().workerInstructions,profileOutput:'Concise review'});
  rpc.submitInteraction(request.id,true);expect((await launch).status).toBe('completed');
  expect(f.harness.inspection.sdk.callsTo('threads.spawn')[0][0]).toMatchObject({permissionMode:(request.payload as any).permissionMode});
  imported=await save(imported,{consentMode:'PREAUTHORIZED'});expect((await f.call(run(id))).status).toBe('completed');expect(f.harness.inspection.pendingInteractions).toHaveLength(0);
  const updated=await rpc.callRpc('profiles.import',{jsonText:JSON.stringify({...imported.profile,description:'New text'}),mode:'update',expectedRevision:imported.revision}) as any;
  expect(updated).toMatchObject({profile:{description:'New text'},settings:{...imported.settings,consentMode:'EXPLICIT_REQUIRED'}});
});
it('a copy keeps the launch permission of its source and starts disabled',async()=>{
  const f=await fixture(),rpc=f.harness.behavior;
  for(const [method,input,consentMode] of [['profiles.create',profile('OWN'),'PREAUTHORIZED'],['profiles.import',{jsonText:JSON.stringify(profile())},'EXPLICIT_REQUIRED']] as const){
    const source=await rpc.callRpc(method,input) as any;
    const copy=await rpc.callRpc('profiles.clone',{profileId:source.profile.profileId,expectedRevision:source.revision}) as any;
    expect(copy.settings).toEqual({enabled:false,projects:{mode:'selected',ids:[]},consentMode});
  }
});
it.each(['REVIEW','RESEARCH'])('an import over %s asks again even where the project allowed launches, and a refused import changes nothing',async kind=>{
  const f=await fixture(),rpc=f.harness.behavior;let record:any;
  if(kind==='REVIEW')record=await enable(f);
  else{record=await rpc.callRpc('profiles.get',{profileId:RESEARCH_ID});record=(await rpc.callRpc('profiles.update',{profileId:RESEARCH_ID,expectedRevision:record.revision,profile:{...record.profile,selection:selected},settings:{...record.settings,enabled:true,projects:{mode:'all',ids:[]}}}) as any).record;}
  const profileId=record.profile.profileId,overrides=()=>rpc.callRpc('profiles.overrides',{profileId}) as Promise<any[]>;
  await rpc.callRpc('profiles.saveOverride',{profileId,projectId:'project',expectedRevision:0,patch:{consentMode:'PREAUTHORIZED',maxConcurrentWorkers:2}});
  await rpc.callRpc('profiles.saveOverride',{profileId,projectId:'other',expectedRevision:0,patch:{consentMode:'EXPLICIT_REQUIRED'}});
  expect((await f.call(run(profileId))).status).toBe('completed');
  const before=await overrides(),update=(expectedRevision:number)=>rpc.callRpc('profiles.import',{mode:'update',expectedRevision,jsonText:JSON.stringify({...record.profile,workerInstructions:'Imported text'})});
  await expect(update(record.revision+5)).rejects.toThrow();expect(await overrides()).toEqual(before);
  await update(record.revision);
  const patches=Object.fromEntries((await overrides()).map(row=>[row.projectId,row.patch]));
  expect(patches).toEqual({project:{maxConcurrentWorkers:2},other:{consentMode:'EXPLICIT_REQUIRED'}});
  const launch=f.call(run(profileId));await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
  expect((f.harness.inspection.pendingInteractions[0].payload as any).workerInstructions).toBe('Imported text');
  rpc.submitInteraction(f.harness.inspection.pendingInteractions[0].id,false);expect((await launch).error.code).toBe('delegation_not_authorized');
});

/** Runs `action` when the caller is checked the second time within one request, just before the answer leaves. */
function beforeIssue(f:Awaited<ReturnType<typeof fixture>>,action:()=>unknown){
  let reads=0;
  f.harness.sdk.stub('environments.get',async()=>{if(++reads===2)await action();return {id:'env',projectId:'project',status:'ready',hostId:'host',path:'C:/fixture'} as any;});
}
it('A never hands over the answer of the previous turn when the next one starts before the hand-over',async()=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'}),status=()=>f.call({action:'status',taskId:ticket.taskId});w.end('t1');
  beforeIssue(f,async()=>{w.ask('b');w.accept('b','t2');await w.emit('thread.active');});
  expect(await status()).toEqual(ticket);expect(state(f)).toBe('running');
  w.end('t2');f.setOutput('Corrected');expect((await status()).output).toBe('Corrected');expect(evidence(f)).toMatchObject({turnId:'t2',issued:1});
});
it.each(['Corrected','A useful text result'])('A hands over the next turn that has already ended, answer %s',async answer=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'});w.end('t1');
  beforeIssue(f,async()=>{w.ask('b');w.accept('b','t2');w.end('t2');f.setOutput(answer);await w.emit('thread.idle');});
  expect((await f.call({action:'status',taskId:ticket.taskId})).output).toBe(answer);expect(evidence(f)).toMatchObject({turnId:'t2',issued:1});
});
it('A applies to delegate_research waiting for its answer and keeps its answer form',async()=>{
  const f=await fixture(),record=await f.harness.behavior.callRpc('profiles.get',{profileId:RESEARCH_ID}) as any;
  await f.harness.behavior.callRpc('profiles.update',{profileId:RESEARCH_ID,expectedRevision:record.revision,profile:{...record.profile,selection:selected},settings:{...record.settings,enabled:true,projects:{mode:'all',ids:[]}}});
  const w=worker(f);w.ask('a');w.accept('a','t1');f.setOutput('{"findings":["First"],"references":[],"uncertainties":[]}');
  const get=async()=>({id:'env',projectId:'project',status:'ready',hostId:'host',path:'C:/fixture'}) as any;
  f.harness.sdk.stub('threads.wait',async()=>{
    w.end('t1');let done=false;
    f.harness.sdk.stub('environments.get',async()=>{if(!done){done=true;w.ask('b');w.accept('b','t2');await w.emit('thread.active');}return get();});
    return {matched:true} as any;
  });
  const result=JSON.parse(await f.harness.behavior.callAgentTool('delegate_research',{task:'Review',expectedOutput:'Facts'},f.ctx) as string);
  expect(result).toMatchObject({status:'error',error:{code:'worker_pending'},findings:[]});expect(JSON.stringify(result)).not.toContain('First');
});
it.each([1,2])('E reading the answer does not change the tokens in the statistics, turns: %i',async turns=>{
  const f=await fixture();await enable(f);const w=worker(f);w.ask('a');w.accept('a','t1');
  const ticket=await f.call({...run(),action:'start'});
  const used=(n:number)=>w.log.push({type:'thread/tokenUsage/updated',seq:w.log.length+1,scope:{kind:'thread'},data:{tokenUsage:{total:{totalTokens:n,inputTokens:n-1,outputTokens:1,cachedInputTokens:0}}}});
  used(500);w.end('t1');if(turns===2){w.ask('b');w.accept('b','t2');used(100);w.end('t2');}
  await w.emit('thread.idle');
  const tokens=async()=>(await f.harness.behavior.callRpc('stats.runs',null) as any).runs[0].tokens;
  expect(await tokens()).toBeNull();
  const result=await f.call({action:'status',taskId:ticket.taskId});expect(result.tokenUsage.totalTokens).toBe(turns===1?500:100);
  // Without proof of a single turn the page counts the turns in BB itself.
  expect(await tokens()).toEqual(turns===1?{fresh:500,output:1,cache:0}:null);
});
