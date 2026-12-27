import type { BbPluginApi } from '@get-bb/plugin-sdk';
import {projectConfigSchema,globalConfigSchema} from './configuration.js';
import { describe, it, expect, afterEach } from 'vitest';
import { createFakePluginHost, makePluginAgentConfigurationContext, makeThreadResponse } from '@get-bb/plugin-sdk/testing';
import { registerPlugin as registerActualPlugin } from './server.js';
import {legacyProjectConfig as emptyProjectConfig,type LegacyProjectConfig as ProjectConfig} from './legacy-configuration.js';

const project='proj_fixture', root='thr_manager', child='thr_child', workerEnv='env_worker';
const policy={...emptyProjectConfig(project),managerAccess:'selected' as const,enabled:true,allowedManagers:[root],experimentId:'experiment-1'};
const selection={providerId:'codex',model:'gpt-6-luna',reasoningLevel:'low'};
const catalog=()=>({modelLoadError:null,providers:[{id:'codex',available:true}],models:['gpt-6-luna','another-model'].map(model=>({model,supportedReasoningEfforts:[{reasoningEffort:'low'}],supportedServiceTiers:[{id:'fast'}]}))});
const task={task:'Inspect docs',expectedOutput:'Verified facts',scope:'CLI'};
// These regression fixtures approve the native consent result; native pending forms are tested separately.
async function registerPlugin(bb:BbPluginApi){bb.ui.requestInput=async()=>({outcome:'submitted',value:true});return registerActualPlugin(bb);}
const hosts: ReturnType<typeof createFakePluginHost>[]=[];
afterEach(async()=>{for(const h of hosts.splice(0)) await h.harness.lifecycle.dispose();});

async function fixture(options:{model?:string; fallback?:boolean; rawFallback?:string; noSelection?:boolean; outputText?:string; failSpawn?:boolean; failOutput?:boolean; failMetadata?:boolean; onSpawn?:()=>Promise<void>; paths?:string[]}={}) {
  let spawnCount=0; let failOutput=options.failOutput??false;
  const host=createFakePluginHost({pluginId:'delegation-router',sdk:{
    threads:{
      get:async ({threadId}:any)=>{if(options.failMetadata) throw new Error('metadata unavailable');return makeThreadResponse({id:threadId,projectId:project,parentThreadId:threadId===root?null:root,environmentId:'env_manager',providerId:'codex'});},
      spawn:async ()=>{spawnCount++; if(options.onSpawn) await options.onSpawn(); if(options.failSpawn) throw new Error('unknown'); return makeThreadResponse({id:child,projectId:project,parentThreadId:root,environmentId:'env_manager'});},
      interactions:{list:async()=>[]},
      wait:async ()=>({matched:true}),
      output:async ()=>{if(failOutput) throw new Error('temporary');return {output:options.outputText??JSON.stringify({findings:['Fact'],references:['bb help'],uncertainties:['None']})};},
      events:{list:async ({types}:any)=>types[0]==='turn/completed'?[{type:'turn/completed',scope:{kind:'turn',turnId:'turn-fixture'},seq:2,data:{status:'completed'}}]:types[0]==='client/turn/requested'?[{type:'client/turn/requested',seq:1,data:{execution:{model:options.model??'gpt-6-luna',reasoningLevel:'low'}}}]:types[0]==='provider/modelFallback'?(options.fallback?[{type:'provider/modelFallback',data:{}}]:[]):types[0]==='provider/unhandled'?(options.rawFallback?[{type:'provider/unhandled',data:{rawEvent:{method:'sdk/message',params:{message:{subtype:options.rawFallback}}}}}]:[]):[{type:'thread/tokenUsage/updated',data:{tokenUsage:{total:{totalTokens:10}}}}]},
    },
    projects:{get:async ()=>({id:project}),defaultExecutionOptions:async ()=>({...selection,serviceTier:'default'})},
    providers:{models:async ()=>catalog()},
    environments:{get:async ({environmentId}:any)=>({id:environmentId,projectId:project,status:'ready',path:environmentId===workerEnv?'C:\\fixture\\worker':'C:\\fixture\\manager',hostId:'host-test'})},
    files:{listPaths:async ()=>({truncated:false,paths:(options.paths??[]).map(path=>({path,kind:'file'}))})},
  } as any});
  hosts.push(host); const plugin=await registerPlugin(host.bb);
  await host.harness.behavior.setSettings({enabled:true});
  let savedPolicy:ProjectConfig={...policy,enabled:!options.noSelection,selection:options.noSelection?null:selection};
  const save=async(patch:Partial<ProjectConfig>)=>{const next={...savedPolicy,...patch};await host.harness.behavior.callRpc('project.save',next);savedPolicy=next;};
  await save({});
  await host.harness.behavior.callRpc('routing.save',{mode:'advanced',projectIds:[project]});
  const call=async (input:unknown=task,threadId=root)=>JSON.parse(await host.harness.behavior.callAgentTool('delegate_research',input,{threadId,projectId:project}) as string);
  return {...host,plugin,call,save,spawnCount:()=>spawnCount,operationId:()=>(host.bb.storage.database().prepare('SELECT task_id FROM research_tasks ORDER BY rowid DESC LIMIT 1').get() as {task_id:string}).task_id,allowOutput:()=>{failOutput=false;}};
}

describe('delegation router',()=>{
  it('registers tool; only configured root receives it',async()=>{
    const f=await fixture(); expect(f.harness.registrations.agentTools.map(x=>x.name)).toEqual(['delegate_research','delegate_agent']);
    const context=makePluginAgentConfigurationContext({thread:{id:root,parentThreadId:null},project:{id:project},environment:{id:'env_manager'}});
    expect((await f.harness.behavior.resolveAgentConfiguration(context)).tools.map(t=>t.name)).toEqual(['delegate_research','delegate_agent']);
    const w=makePluginAgentConfigurationContext({thread:{id:child,parentThreadId:root},project:{id:project},environment:{id:workerEnv}});
    expect((await f.harness.behavior.resolveAgentConfiguration(w)).tools).toEqual([]);
  });
  it('root delegates using fixed route and returns bounded contract',async()=>{
    const f=await fixture(); const result=await f.call(); expect(result).toMatchObject({status:'completed',workerThreadId:child,model:'gpt-6-luna',reasoning:'low',findings:['Fact'],references:['bb help'],uncertainties:['None'],truncated:false});
    expect(f.spawnCount()).toBe(1); const args=f.harness.inspection.sdk.callsTo('threads.spawn')[0][0] as any;
    expect(args).toMatchObject({projectId:project,parentThreadId:root,providerId:'codex',model:'gpt-6-luna',reasoningLevel:'low',environment:{type:'reuse',environmentId:'env_manager'}});
  });
  it('denies child, unknown and spoofed model arguments',async()=>{
    const f=await fixture(); expect((await f.call(task,child)).error.code).toBe('role_or_workspace_denied');
    expect((await f.call(task,'thr_unknown')).error.code).toBe('role_or_workspace_denied');
    await expect(f.call({...task,parentThreadId:root})).rejects.toThrow(); expect(f.spawnCount()).toBe(0);
  });
  it('allows an intentional identical task after confirmed completion',async()=>{const f=await fixture(); await f.call(); expect((await f.call()).status).toBe('completed'); expect(f.spawnCount()).toBe(2);});
  it('fails closed if manager metadata cannot be fetched',async()=>{const f=await fixture({failMetadata:true});expect((await f.call()).error.code).toBe('role_or_workspace_denied');expect(f.spawnCount()).toBe(0);});
  it('never spawns before a worker selection is saved',async()=>{const f=await fixture({noSelection:true});expect((await f.call()).error.code).toBe('role_or_workspace_denied');expect(f.spawnCount()).toBe(0);});
  it.each(['missing','wrong-project','not-ready'])('denies an invalid actual Manager environment: %s',async(kind)=>{
    const f=await fixture();f.harness.sdk.stub('environments.get',async()=>{
      if(kind==='missing')throw new Error('missing');
      return {id:'env_manager',projectId:kind==='wrong-project'?'other':project,status:kind==='not-ready'?'error':'ready',path:'C:/fixture/manager',hostId:'host-test'} as any;
    });
    expect((await f.call()).status).toBe('error');expect(f.spawnCount()).toBe(0);
  });
  it.each(['throw','reported','empty','provider-disabled'])('denies catalogue failure %s without reserving or spawning',async(kind)=>{
    const f=await fixture(); f.harness.sdk.stub('providers.models',async()=>{
      if(kind==='throw') throw new Error('catalog offline');
      return {...catalog(),...(kind==='reported'?{modelLoadError:{code:'failed',providerId:'codex',detail:null}}:kind==='empty'?{models:[]}:{providers:[{id:'codex',available:false}]})} as any;
    });
    expect((await f.call()).status).toBe('error'); expect(f.spawnCount()).toBe(0);
    expect(f.bb.storage.database().prepare('SELECT COUNT(*) AS n FROM research_tasks').get()).toEqual({n:0});
  });
  it.each([{model:'unknown-model'},{reasoningLevel:'invalid'},{serviceTier:'unsupported'}])('rejects invalid saved execution %j',async(patch)=>{
    const f=await fixture(); await expect(f.save({selection:{...selection,...patch}})).rejects.toThrow();expect(f.spawnCount()).toBe(0);
  });
  it('does not accept whitespace-only execution fields',async()=>{const f=await fixture();await expect(f.save({selection:{...selection,model:' '}})).rejects.toThrow();expect(f.spawnCount()).toBe(0);});
  it('allows sequential tasks without a lifetime experiment budget',async()=>{const f=await fixture();expect((await f.call()).status).toBe('completed');expect((await f.call({...task,task:'A different task'})).status).toBe('completed');expect(f.spawnCount()).toBe(2);});
  it('serializes parallel tasks before spawn',async()=>{
    let release!:()=>void; const gate=new Promise<void>(r=>{release=r;}); const f=await fixture({onSpawn:()=>gate});
    const a=f.call(); while(f.spawnCount()===0) await new Promise(r=>setTimeout(r,1));
    const b=await f.call({...task,task:'Other task'}); expect(b.error.code).toBe('profile_capacity_reached'); release(); expect((await a).status).toBe('completed'); expect(f.spawnCount()).toBe(1);
  });
  it('reports wrong model but releases the confirmed-finished execution',async()=>{const f=await fixture({model:'wrong'}); expect((await f.call()).error.code).toBe('worker_unverified'); expect((await f.call({...task,task:'Other'})).error.code).toBe('worker_unverified');expect(f.spawnCount()).toBe(2);});
  it('fails closed on provider fallback',async()=>{const f=await fixture({fallback:true}); expect((await f.call()).error.message).toBe('worker_model_fallback');});
  it.each(['model_fallback','model_refusal_fallback'])('rejects raw SDK fallback event %s',async(subtype)=>{const f=await fixture({rawFallback:subtype});expect((await f.call()).error.message).toBe('worker_model_fallback');});
  it('caps returned findings and reports truncation',async()=>{const f=await fixture({outputText:JSON.stringify({findings:['x'.repeat(9000)],references:['ref'],uncertainties:[]})}); const r=await f.call(); expect(r.findings[0]).toHaveLength(6000);expect(r.truncated).toBe(true);});
  it('does not retry uncertain spawn',async()=>{const f=await fixture({failSpawn:true}); expect((await f.call()).error.code).toBe('spawn_uncertain'); expect((await f.call()).error.code).toBe('profile_capacity_reached'); expect(f.spawnCount()).toBe(1);});
  it('cannot recover a reservation with unknown worker ID',async()=>{
    const f=await fixture({failSpawn:true}); await f.call();
    const r=await f.plugin.recoverRecorded(f.operationId(),{threadId:root,projectId:project,signal:new AbortController().signal});
    expect(r.error?.code).toBe('recovery_unavailable');expect(f.spawnCount()).toBe(1);
  });
  it('result read failure does not hold the slot of a confirmed-finished worker',async()=>{
    const f=await fixture({failOutput:true});await f.call();await f.save({experimentId:'experiment-2'});
    expect((await f.call({...task,task:'other'})).error.code).toBe('worker_unverified');expect(f.spawnCount()).toBe(2);
  });
  it('does not collect output after a wait timeout',async()=>{
    const f=await fixture();f.harness.sdk.stub('threads.wait',async()=>({matched:false}) as any);
    expect((await f.call()).error.message).toContain('taskId');expect(f.harness.inspection.sdk.callsTo('threads.output')).toHaveLength(0);expect(f.spawnCount()).toBe(1);
  });
  it('recovers only a recorded worker without spawning',async()=>{
    const f=await fixture(); f.harness.sdk.stub('threads.wait',async()=>({matched:false}) as any);expect((await f.call()).error.code).toBe('worker_pending');
    const result=await f.plugin.recoverRecorded(f.operationId(),{threadId:root,projectId:project,signal:new AbortController().signal});
    expect(result.status).toBe('completed'); expect(f.spawnCount()).toBe(1);
  });
  it('uses the actual Manager environment with existing instructions while denying child delegation',async()=>{const f=await fixture({paths:['.bb/AGENTS.md']});expect((await f.call()).status).toBe('completed');expect(f.harness.inspection.sdk.callsTo('threads.spawn')[0][0]).toMatchObject({environment:{type:'reuse',environmentId:'env_manager'}});expect((await f.call(task,child)).status).toBe('error');expect(f.spawnCount()).toBe(1);});
  it('default OFF has no accessible tool or core SDK side effects',async()=>{
    const host=createFakePluginHost({pluginId:'default-deny'}); hosts.push(host); await registerPlugin(host.bb);
    const context=makePluginAgentConfigurationContext({thread:{id:root,parentThreadId:null},project:{id:project},environment:{id:'env_manager'}});
    expect((await host.harness.behavior.resolveAgentConfiguration(context)).tools).toEqual([]);
    const r=JSON.parse(await host.harness.behavior.callAgentTool('delegate_research',task,{threadId:root,projectId:project}) as string);expect(r.error.code).toBe('role_or_workspace_denied');
    expect(host.harness.inspection.sdk.calls).toHaveLength(0);
  });
  it('disabling hides the tool and denies stale sessions',async()=>{
    const f=await fixture(); await f.harness.behavior.setSettings({enabled:false});
    const context=makePluginAgentConfigurationContext({thread:{id:root,parentThreadId:null},project:{id:project},environment:{id:'env_manager'}});
    expect((await f.harness.behavior.resolveAgentConfiguration(context)).tools).toEqual([]);
    expect((await f.call()).error.code).toBe('role_or_workspace_denied'); expect(f.spawnCount()).toBe(0);
  });
  it('keeps history and selection across reload without restoring one-shot restrictions',async()=>{
    const f=await fixture(); expect((await f.call()).status).toBe('completed');
    await f.harness.behavior.setSettings({enabled:false});
    const reloaded=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);}); hosts.push(reloaded);
    await reloaded.harness.behavior.setSettings({enabled:true});
    expect(await reloaded.harness.behavior.callRpc('project.get',{projectId:project})).toMatchObject({config:{profiles:{RESEARCH:{selection}}}});
    const r=JSON.parse(await reloaded.harness.behavior.callAgentTool('delegate_research',{...task,task:'different'},{threadId:root,projectId:project}) as string);
    expect(r.status).toBe('completed'); expect(f.spawnCount()).toBe(2);
  });
  it('cannot delegate after clearing the project model when there is no global model',async()=>{
    const f=await fixture();await f.save({enabled:false,selection:null});
    expect((await f.call()).error.code).toBe('role_or_workspace_denied');expect(f.spawnCount()).toBe(0);
  });
  it('uses the user-saved worker model independently of the manager',async()=>{
    const f=await fixture({model:'another-model'});
    await f.save({selection:{providerId:'codex',model:'another-model',reasoningLevel:'low'}});
    expect((await f.call()).model).toBe('another-model');
    expect(f.harness.inspection.sdk.callsTo('threads.spawn')[0][0]).toMatchObject({model:'another-model',providerId:'codex',reasoningLevel:'low',executionInputSources:{providerId:'explicit',model:'explicit',reasoningLevel:'explicit'}});
  });
  it('recovers using the spawn snapshot after selection changes',async()=>{
    const f=await fixture();f.harness.sdk.stub('threads.wait',async()=>({matched:false}) as any); expect((await f.call()).error.code).toBe('worker_pending');
    await f.save({selection:{providerId:'codex',model:'another-model',reasoningLevel:'low'}});
    f.harness.sdk.stub('providers.models',async()=>{throw new Error('catalog offline during recovery');});
    f.allowOutput(); const result=await f.plugin.recoverRecorded(f.operationId(),{threadId:root,projectId:project,signal:new AbortController().signal});
    expect(result).toMatchObject({status:'completed',model:'gpt-6-luna'}); expect(f.spawnCount()).toBe(1);
  });
});


it('ignores obsolete global permissions and models even when old settings and KV still exist',async()=>{
  const host=createFakePluginHost({pluginId:'obsolete-settings',settings:{enabled:true,allowedProjects:project,allowedManagers:root,delegationEnabledForAll:true,experimentId:'obsolete'}});
  hosts.push(host);await host.bb.storage.kv.set('worker-selection',{environmentId:'env_manager',selection});await registerPlugin(host.bb);
  const context=makePluginAgentConfigurationContext({thread:{id:root,parentThreadId:null},project:{id:project},environment:{id:'env_manager'}});
  expect((await host.harness.behavior.resolveAgentConfiguration(context)).tools.map(t=>t.name)).toEqual([]);
  const r=JSON.parse(await host.harness.behavior.callAgentTool('delegate_research',task,{threadId:root,projectId:project}) as string);
  expect(r.error.code).toBe('role_or_workspace_denied');expect(host.harness.inspection.sdk.calls).toHaveLength(0);
  expect(await host.harness.behavior.callRpc('project.get',{projectId:project}).catch(()=>null)).toBeNull();
  await expect(host.harness.behavior.callRpc('selection',null)).rejects.toThrow();
  await expect(host.harness.behavior.callRpc('saveSelection',{environmentId:'env_manager',selection})).rejects.toThrow();
});
