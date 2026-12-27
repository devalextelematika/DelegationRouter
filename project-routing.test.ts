import type { BbPluginApi } from '@get-bb/plugin-sdk';
import {projectConfigSchema,globalConfigSchema} from './configuration.js';
import {defaultManagerPolicies,composeManagerInstructions,managerPoliciesSchema,RC5_COMMON_INSTRUCTIONS,RC6_COMMON_INSTRUCTIONS,upgradeManagerPolicies} from './manager-policies.js';
import {describe,it,expect,afterEach,vi} from 'vitest';
import {createFakePluginHost,makeThreadResponse,makePluginAgentConfigurationContext} from '@get-bb/plugin-sdk/testing';
import {registerPlugin as registerActualPlugin} from './server.js';
import {RESEARCH_ID} from './vendor-profiles.js';
import {legacyProjectConfig as emptyProjectConfig,legacyGlobalConfig as emptyGlobalConfig,PROJECT_READ_LIMITATION,type LegacyProjectConfig as ProjectConfig} from './legacy-configuration.js';

const projectA='project-a',projectB='project-b';
const task={task:'Bounded research',expectedOutput:'References and facts'};
// These regression fixtures approve the native consent result; native pending forms are tested separately.
async function registerPlugin(bb:BbPluginApi){bb.ui.requestInput=async()=>({outcome:'submitted',value:true});return registerActualPlugin(bb);}
const hosts:ReturnType<typeof createFakePluginHost>[]=[];
afterEach(async()=>{for(const h of hosts.splice(0))await h.harness.lifecycle.dispose();});

function configFor(projectId:string):ProjectConfig{
  const c=emptyProjectConfig(projectId);
  return {...c,enabled:true,managerAccess:'selected',allowedManagers:[`manager-${projectId}`],experimentId:'same-experiment',selection:{providerId:projectId===projectA?'codex':'provider-b',model:projectId===projectA?'model-a':'model-b',reasoningLevel:projectId===projectA?'low':'medium'}};
}
async function fixture(options:{holdA?:Promise<void>;beforeLoad?:(db:ReturnType<ReturnType<typeof createFakePluginHost>['bb']['storage']['database']>)=>void;beforeRegister?:(host:ReturnType<typeof createFakePluginHost>)=>Promise<void>}={}){
  const requests=new Map<string,any>();const spawns:any[]=[];
  const host=createFakePluginHost({pluginId:'delegation-router',sdk:{
    projects:{get:async({projectId}:any)=>{if(![projectA,projectB].includes(projectId))throw new Error('project missing');return {id:projectId};},defaultExecutionOptions:async()=>null},
    environments:{get:async({environmentId}:any)=>{
      const projectId=environmentId.endsWith(projectA)?projectA:environmentId.endsWith(projectB)?projectB:null;
      if(!projectId)throw new Error('environment missing');
      return {id:environmentId,projectId,status:'ready',hostId:'test-host',path:`C:\\${projectId}\\${environmentId.startsWith('worker-')?'worker':'manager'}`};
    }},
    providers:{models:async({environmentId,projectId,providerId}:any)=>{
      const p=projectId??(environmentId?.endsWith(projectA)?projectA:projectB),c=configFor(p);
      return {modelLoadError:null,providers:[{id:c.selection!.providerId,available:true}],models:providerId===c.selection!.providerId?[{model:c.selection!.model,supportedReasoningEfforts:[{reasoningEffort:c.selection!.reasoningLevel}]}]:[]};
    }},
    files:{listPaths:async()=>({truncated:false,paths:[]})},
    threads:{
      get:async({threadId}:any)=>{
        if(threadId.startsWith('manager-')){const p=threadId.slice(8);return makeThreadResponse({id:threadId,projectId:p,parentThreadId:null,environmentId:`manager-env-${p}`});}
        const request=requests.get(threadId);if(!request)throw new Error('thread missing');
        return makeThreadResponse({id:threadId,projectId:request.projectId,parentThreadId:request.parentThreadId,environmentId:request.environment.environmentId,providerId:request.providerId});
      },
      spawn:async(request:any)=>{spawns.push(request);const id=`worker-thread-${request.projectId}`;requests.set(id,request);if(request.projectId===projectA && options.holdA)await options.holdA;return makeThreadResponse({id});},
      interactions:{list:async()=>[]},
      wait:async()=>({matched:true}),output:async()=>({output:JSON.stringify({findings:['checked'],references:['source'],uncertainties:[]})}),
      events:{list:async({threadId,types}:any)=>{
        if(types[0]==='turn/completed')return [{type:'turn/completed',scope:{kind:'turn',turnId:'turn-fixture'},seq:2,data:{status:'completed'}}];
        if(types[0]==='client/turn/requested'){const r=requests.get(threadId);return [{type:'client/turn/requested',seq:1,data:{execution:{model:r.model,reasoningLevel:r.reasoningLevel,serviceTier:r.serviceTier??'default'}}}];}
        return [];
      }},
    },
  } as any});
  hosts.push(host);options.beforeLoad?.(host.bb.storage.database());await options.beforeRegister?.(host);
  const plugin=await registerPlugin(host.bb);await host.harness.behavior.setSettings({enabled:true});
  const save=async(c:ProjectConfig)=>host.harness.behavior.callRpc('project.save',c);
  await save(configFor(projectA));await save(configFor(projectB));
  await host.harness.behavior.callRpc('routing.save',{mode:'advanced',projectIds:[projectA,projectB]});
  const call=async(projectId=projectA,threadId=`manager-${projectId}`,input:unknown=task)=>JSON.parse(await host.harness.behavior.callAgentTool('delegate_research',input,{projectId,threadId}) as string);
  return {...host,plugin,save,call,spawns};
}

describe('project-aware routing',()=>{
  it('persists independent models and dispatches both with the context project and explicit provenance',async()=>{
    const f=await fixture();expect((await f.call()).status).toBe('completed');expect((await f.call(projectB)).status).toBe('completed');
    expect(f.spawns).toHaveLength(2);
    for(const p of [projectA,projectB]){const c=configFor(p);expect(f.spawns.find(x=>x.projectId===p)).toMatchObject({projectId:p,parentThreadId:`manager-${p}`,environment:{type:'reuse',environmentId:`manager-env-${p}`},...c.selection,executionInputSources:{providerId:'explicit',model:'explicit',reasoningLevel:'explicit'}});}
    const rows=f.bb.storage.database().prepare('SELECT project_id,experiment_id,workspace_mode,profile FROM research_tasks ORDER BY project_id').all();
    expect(rows).toEqual([projectA,projectB].map(project_id=>({project_id,experiment_id:null,workspace_mode:'INDEPENDENT',profile:RESEARCH_ID})));
    expect((await f.call()).status).toBe('completed');
    expect((await f.call(projectA,`manager-${projectA}`,{...task,task:'different'})).status).toBe('completed');
  });
  it('keeps different projects active independently',async()=>{
    let release!:()=>void;const held=new Promise<void>(r=>{release=r;});const f=await fixture({holdA:held});
    const a=f.call();await vi.waitFor(()=>expect(f.spawns).toHaveLength(1));
    try {expect((await f.call(projectB)).status).toBe('completed');expect(f.spawns).toHaveLength(2);}finally{release();}
    expect((await a).status).toBe('completed');
  });
  it('rejects caller/context project mismatch and model-supplied project IDs',async()=>{
    const f=await fixture();await expect(f.save({...configFor(projectB),allowedManagers:[`manager-${projectA}`]})).rejects.toThrow();expect((await f.call(projectB,`manager-${projectA}`)).status).toBe('error');
    await expect(f.call(projectA,undefined,{...task,projectId:projectB})).rejects.toThrow();expect(f.spawns).toHaveLength(0);
  });
  it('rejects cross-project or missing environments and leaves other project configuration unchanged',async()=>{
    const f=await fixture();await expect(f.save({...configFor(projectA),workerEnvironmentId:`worker-${projectB}`} as any)).rejects.toThrow();
    await expect(f.save({...configFor(projectA),workerEnvironmentId:''} as any)).rejects.toThrow();
    const b:any=await f.harness.behavior.callRpc('project.get',{projectId:projectB});expect(b.config).toEqual(projectConfigSchema.parse(configFor(projectB)));expect(f.spawns).toHaveLength(0);
  });
  it('persists project configurations and spent budgets across reload',async()=>{
    const f=await fixture();await f.call();const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    for(const projectId of [projectA,projectB]){expect(await next.harness.behavior.callRpc('project.get',{projectId})).toMatchObject({config:projectConfigSchema.parse(configFor(projectId))});}
    const result=JSON.parse(await next.harness.behavior.callAgentTool('delegate_research',{...task,task:'new'},{projectId:projectA,threadId:`manager-${projectA}`}) as string);
    expect(result.status).toBe('completed');expect(f.spawns).toHaveLength(2);
  });
  it('cannot let a Worker delegate even if its ID is put on an allowlist',async()=>{
    const f=await fixture();await f.call();const child=`worker-thread-${projectA}`;
    await expect(f.save({...configFor(projectA),allowedManagers:[child]})).rejects.toThrow();expect((await f.call(projectA,child)).status).toBe('error');expect(f.spawns).toHaveLength(1);
    const ctx=makePluginAgentConfigurationContext({project:{id:projectA},thread:{id:child,parentThreadId:`manager-${projectA}`},environment:{id:`worker-${projectA}`}});
    expect((await f.harness.behavior.resolveAgentConfiguration(ctx)).tools).toEqual([]);
  });
  it('isolates project OFF and respects global OFF',async()=>{
    const f=await fixture();await f.save({...configFor(projectA),enabled:false});expect((await f.call()).status).toBe('error');expect((await f.call(projectB)).status).toBe('completed');
    await f.harness.behavior.setSettings({enabled:false});expect((await f.call()).status).toBe('error');expect(f.spawns).toHaveLength(1);
  });
  it('stores inactive profiles but refuses activating or executing them',async()=>{
    const f=await fixture();const c=configFor(projectA);
    await expect(f.save({...c,profiles:{...c.profiles,CODING:{enabled:true,accessMode:'ISOLATED_WORKSPACE'}}} as any)).rejects.toThrow();
    for(const profile of ['CODING','EVIDENCE'])expect((await f.call(projectA,undefined,{...task,profile})).error.code).toBe('profile_inactive');expect(f.spawns).toHaveLength(0);
  });
  it('does not advertise PROJECT_READ as a writable shared-workspace sandbox',async()=>{
    const f=await fixture();const c=configFor(projectA);c.profiles.RESEARCH.accessMode='PROJECT_READ';
    await expect(f.save(c)).rejects.toThrow();await f.save({...c,enabled:false});
    const r:any=await f.harness.behavior.callRpc('project.get',{projectId:projectA});expect(r.limitations).toContain(PROJECT_READ_LIMITATION);expect(f.spawns).toHaveLength(0);
  });
  it('fails closed on a persisted enabled PROJECT_READ configuration without probing a catalogue',async()=>{
    const f=await fixture();const c=configFor(projectA);c.profiles.RESEARCH.accessMode='PROJECT_READ';
    // v5 profile_overrides is authoritative; the preserved v4 payload is not.
    const db=f.bb.storage.database();const patch=JSON.parse((db.prepare('SELECT patch_json FROM profile_overrides WHERE profile_id=? AND project_id=?').get(RESEARCH_ID,projectA) as any).patch_json);patch.accessMode='PROJECT_READ';
    db.prepare('UPDATE profile_overrides SET patch_json=? WHERE profile_id=? AND project_id=?').run(JSON.stringify(patch),RESEARCH_ID,projectA);
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    const r=JSON.parse(await next.harness.behavior.callAgentTool('delegate_research',task,{projectId:projectA,threadId:`manager-${projectA}`}) as string);
    expect(r.error.code).toBe('project_read_unavailable');expect(next.harness.inspection.sdk.callsTo('providers.models')).toHaveLength(0);expect(f.spawns).toHaveLength(0);
  });
  it('preserves old spent project budgets while migrating old global indexes',async()=>{
    const f=await fixture({beforeLoad:db=>{db.exec(`CREATE TABLE research_tasks(task_id TEXT PRIMARY KEY,manager_id TEXT NOT NULL,state TEXT NOT NULL,worker_id TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,experiment_id TEXT,project_id TEXT);
      CREATE UNIQUE INDEX one_open_research ON research_tasks((1)) WHERE state<>'completed'; CREATE UNIQUE INDEX one_spawn_per_experiment ON research_tasks(experiment_id) WHERE experiment_id IS NOT NULL;`);
      db.prepare("INSERT INTO research_tasks VALUES ('old','old-manager','completed','old-worker','old','old','same-experiment',?)").run(projectA);
    }});
    expect((await f.call()).status).toBe('completed');expect((await f.call(projectB)).status).toBe('completed');
    expect(f.bb.storage.database().prepare("SELECT worker_id FROM research_tasks WHERE task_id='old'").get()).toEqual({worker_id:'old-worker'});
  });
  it('never guesses the project of unidentified legacy reservations',async()=>{
    const f=await fixture({beforeLoad:db=>{db.exec("CREATE TABLE research_tasks(task_id TEXT PRIMARY KEY,manager_id TEXT NOT NULL,state TEXT NOT NULL,worker_id TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); INSERT INTO research_tasks VALUES ('old','unknown','reserved',NULL,'old','old')");}});
    expect((await f.call()).error.code).toBe('legacy_reconciliation_required');expect(f.spawns).toHaveLength(0);
  });
  it('removes obsolete lifetime unique indexes while retaining the ledger',async()=>{
    const f=await fixture();await f.call();
    expect(()=>f.bb.storage.database().prepare("INSERT INTO research_tasks(task_id,manager_id,state,created_at,updated_at,project_id,experiment_id) VALUES ('duplicate-row','manager','completed','x','x',?,?)").run(projectA,'same-experiment')).not.toThrow();
  });
  it('fails closed on a corrupt project configuration',async()=>{
    const f=await fixture();
    f.bb.storage.database().prepare('UPDATE project_configurations SET config_json=? WHERE project_id=?').run('broken-json',projectA);
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    const r=JSON.parse(await next.harness.behavior.callAgentTool('delegate_research',task,{projectId:projectA,threadId:`manager-${projectA}`}) as string);
    expect(r.status).toBe('error');await expect(next.harness.behavior.callRpc('project.get',{projectId:projectA})).rejects.toThrow();expect(f.spawns).toHaveLength(0);
  });
  it('uses POSIX paths without converting them to the server Windows namespace',async()=>{
    const f=await fixture();f.harness.sdk.stub('environments.get',async({environmentId}:any)=>({id:environmentId,projectId:projectA,status:'ready',hostId:'linux-host',path:environmentId.startsWith('worker-')?'/srv/project/worker':'/srv/project/manager'}) as any);
    expect((await f.call()).status).toBe('completed');
    expect(f.harness.inspection.sdk.callsTo('environments.get')[0][0]).toMatchObject({environmentId:`manager-env-${projectA}`});
  });
});


describe('settings validation without model requests',()=>{
  it('validates saved model configuration against the environment catalogue without spawning or reserving',async()=>{
    const f=await fixture();
    expect(await f.save(configFor(projectA))).toEqual({saved:true,modelValidated:true});
    await expect(f.save({...configFor(projectA),selection:{...configFor(projectA).selection!,model:'missing-model'}})).rejects.toThrow(/Worker model/);
    expect((await f.harness.behavior.callRpc('project.get',{projectId:projectA}) as any).config).toEqual(projectConfigSchema.parse(configFor(projectA)));
    expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
    expect(f.bb.storage.database().prepare('SELECT COUNT(*) AS n FROM research_tasks').get()).toEqual({n:0});
  });
  it('preserves the saved configuration after a catalogue outage',async()=>{
    const f=await fixture();f.harness.sdk.stub('providers.models',async()=>{throw new Error('offline');});
    await expect(f.save({...configFor(projectA),experimentId:'changed'})).rejects.toThrow(/catalogue validation failed/);
    expect((await f.harness.behavior.callRpc('project.get',{projectId:projectA}) as any).config.legacyExperimentId).toBe('same-experiment');
    expect(f.spawns).toHaveLength(0);
  });
  it('returns a specific refusal for incomplete enabled settings and allows a disabled blank draft',async()=>{
    const f=await fixture();
    await expect(f.save({...configFor(projectA),allowedManagers:[]})).rejects.toThrow(/Allowed Manager thread IDs/);
    expect(await f.save({...configFor(projectA),experimentId:''})).toMatchObject({saved:true});
    expect(await f.save(emptyProjectConfig(projectA))).toEqual({saved:true,modelValidated:false});
    expect(f.spawns).toHaveLength(0);
  });
  it('bootstraps a project model from BB without persisting or choosing an environment',async()=>{
    const f=await fixture();f.harness.sdk.stub('providers.list',async()=>[{id:'native',available:true}] as any);
    f.harness.sdk.stub('providers.models',async()=>({modelLoadError:null,providers:[{id:'native',available:true}],models:[{model:'native-default',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]}) as any);
    expect(await f.harness.behavior.callRpc('project.modelSeed',{projectId:projectA})).toEqual({providerId:'native',model:'native-default',reasoningLevel:'low'});
    expect((await f.harness.behavior.callRpc('project.get',{projectId:projectA}) as any).config.profiles.RESEARCH.selection).toEqual(configFor(projectA).selection);
    expect(f.harness.inspection.sdk.callsTo('environments.list')).toHaveLength(0);expect(f.spawns).toHaveLength(0);
  });
  it('fails closed on an empty or failed picker catalogue',async()=>{
    const f=await fixture();f.harness.sdk.stub('providers.list',async()=>[{id:'native',available:true}] as any);
    f.harness.sdk.stub('providers.models',async()=>({modelLoadError:null,providers:[{id:'native',available:true}],models:[]}) as any);
    await expect(f.harness.behavior.callRpc('project.modelSeed',{projectId:projectA})).rejects.toThrow(/empty catalogue/);
    f.harness.sdk.stub('providers.models',async()=>{throw new Error('offline');});
    await expect(f.harness.behavior.callRpc('project.modelSeed',{projectId:projectA})).rejects.toThrow(/cannot initialize/);
    expect(f.spawns).toHaveLength(0);
  });
});


describe('global RESEARCH model and project overrides',()=>{
  async function globalFixture(){
    const f=await fixture();
    await f.harness.behavior.callRpc('project.remove',{projectId:projectA});
    await f.harness.behavior.callRpc('project.remove',{projectId:projectB});
    // Catalogue validates the global role model without an environment, then the actual caller environment at dispatch.
    f.harness.sdk.stub('providers.models',async()=>({modelLoadError:null,providers:[{id:'codex',available:true},{id:'provider-b',available:true}],models:[{model:'global-model',supportedReasoningEfforts:[{reasoningEffort:'low'}]},{model:'model-a',supportedReasoningEfforts:[{reasoningEffort:'low'}]},{model:'model-b',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}]}) as any);
    await f.harness.behavior.callRpc('global.save',{...emptyGlobalConfig(),fallbackEnabled:true,allowAllRootManagers:true,experimentId:'global-exp',selection:{providerId:'codex',model:'global-model',reasoningLevel:'low'}});
    return f;
  }
  it('uses the global role model for unconfigured projects in each actual Manager environment',async()=>{
    const f=await globalFixture();expect((await f.call()).status).toBe('completed');expect((await f.call(projectB)).status).toBe('completed');
    for(const p of [projectA,projectB])expect(f.spawns.find(x=>x.projectId===p)).toMatchObject({model:'global-model',reasoningLevel:'low',environment:{type:'reuse',environmentId:`manager-env-${p}`}});
    expect(f.harness.inspection.sdk.callsTo('environments.list')).toHaveLength(0);
    expect(f.harness.inspection.sdk.callsTo('providers.models').some(call=>(call[0] as any).environmentId===`manager-env-${projectA}`)).toBe(true);
  });
  it('prefers project model, allows model inheritance and returns to global after override removal without resetting budget',async()=>{
    const f=await globalFixture();await f.save(configFor(projectA));expect((await f.call()).model).toBe('model-a');
    await f.harness.behavior.callRpc('project.remove',{projectId:projectA});expect((await f.call(projectA,undefined,{...task,task:'different'})).status).toBe('completed');
    // Distinct experiment IDs allow one launch each; removing a configuration never erases the spent rows.
    expect(f.bb.storage.database().prepare('SELECT count(*) AS n FROM research_tasks WHERE project_id=?').get(projectA)).toEqual({n:2});
    await f.save({...configFor(projectB),selection:null});expect((await f.call(projectB)).model).toBe('global-model');
  });
  it('keeps explicit project OFF effective even when global role defaults are enabled',async()=>{
    const f=await globalFixture();await f.save({...configFor(projectA),enabled:false});expect((await f.call()).status).toBe('error');expect(f.spawns).toHaveLength(0);
    await f.harness.behavior.callRpc('project.remove',{projectId:projectA});expect((await f.call()).status).toBe('completed');
  });
  it('persists global role model across reload and never lets child threads use global authorization',async()=>{
    const f=await globalFixture();await f.call();const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(await next.harness.behavior.callRpc('global.get',null)).toMatchObject({profiles:{RESEARCH:{selection:{model:'global-model'}}}});
    const ctx=makePluginAgentConfigurationContext({project:{id:projectA},thread:{id:`worker-thread-${projectA}`,parentThreadId:`manager-${projectA}`},environment:{id:`manager-env-${projectA}`}});
    expect((await next.harness.behavior.resolveAgentConfiguration(ctx)).tools).toEqual([]);
    const childResult=JSON.parse(await next.harness.behavior.callAgentTool('delegate_research',task,{projectId:projectA,threadId:`worker-thread-${projectA}`}) as string);expect(childResult.status).toBe('error');expect(f.spawns).toHaveLength(1);
  });
});


describe('Normal / Advanced and persistent personal configurations',()=>{
  const setRouting=(f:Awaited<ReturnType<typeof fixture>>,mode:'normal'|'advanced',projectIds=[projectA,projectB])=>f.harness.behavior.callRpc('routing.save',{mode,projectIds});
  async function commonFixture(){
    const f=await fixture();
    f.harness.sdk.stub('providers.models',async()=>({modelLoadError:null,providers:[{id:'codex',available:true},{id:'provider-b',available:true}],models:[{model:'common-model',supportedReasoningEfforts:[{reasoningEffort:'low'}]},{model:'model-a',supportedReasoningEfforts:[{reasoningEffort:'low'}]},{model:'model-b',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}]}) as any);
    await f.harness.behavior.callRpc('global.save',{...emptyGlobalConfig(),fallbackEnabled:true,allowAllRootManagers:true,experimentId:'common-exp',selection:{providerId:'codex',model:'common-model',reasoningLevel:'low'}});
    return f;
  }
  it('Normal authorizes all roots despite a retained selected-thread restriction; Advanced restores it',async()=>{
    const f=await fixture();await setRouting(f,'normal');await f.save({...configFor(projectA),managerAccess:'selected',allowedManagers:[]});
    expect((await f.call()).status).toBe('completed');
    await setRouting(f,'advanced');expect((await f.call()).error.code).toBe('role_or_workspace_denied');
    await setRouting(f,'normal');
    const context=makePluginAgentConfigurationContext({project:{id:projectA},thread:{id:`manager-${projectA}`,parentThreadId:null},environment:{id:`manager-env-${projectA}`}});
    expect((await f.harness.behavior.resolveAgentConfiguration(context)).tools.map(t=>t.name)).toContain('delegate_research');
    expect((await f.harness.behavior.callRpc('project.get',{projectId:projectA}) as any).config).toMatchObject({managerAccess:'selected',allowedManagers:[]});
  });
  it('personal settings always override common fallback, regardless of its enabled state',async()=>{
    const f=await commonFixture();await setRouting(f,'normal',[projectA]);
    expect((await f.call()).model).toBe('model-a');
    expect((await f.call(projectB)).model).toBe('common-model');
  });
  it('with fallback off only explicitly configured projects can delegate',async()=>{
    const f=await commonFixture();await setRouting(f,'normal',[projectA]);
    const common:any=await f.harness.behavior.callRpc('global.get',null);
    await f.harness.behavior.callRpc('global.save',{...common,fallbackEnabled:false});
    expect((await f.call(projectB)).error.code).toBe('role_or_workspace_denied');expect(f.spawns).toHaveLength(0);
    expect((await f.call()).model).toBe('model-a');
    const saved:any=await f.harness.behavior.callRpc('global.get',null);expect(saved.selection).toEqual(common.selection);
  });
  it('retains personal projects, thread restrictions, models and ledger across mode switches and reload',async()=>{
    const f=await commonFixture();await setRouting(f,'advanced',[projectA]);await f.call();
    await setRouting(f,'normal',[projectA]);await setRouting(f,'advanced',[projectA]);
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(await next.harness.behavior.callRpc('routing.get',null)).toEqual({mode:'advanced',projectIds:[projectA]});
    expect(await next.harness.behavior.callRpc('project.get',{projectId:projectA})).toMatchObject({config:{allowedManagers:[`manager-${projectA}`],profiles:{RESEARCH:{selection:{model:'model-a'}}}}});
    expect(next.bb.storage.database().prepare('SELECT count(*) AS n FROM research_tasks').get()).toEqual({n:1});
  });
  it('uses the common model as fallback for a listed project without a model',async()=>{
    const f=await commonFixture();await setRouting(f,'normal');await f.save({...configFor(projectA),selection:null});
    expect((await f.call()).model).toBe('common-model');expect(f.spawns[0].environment).toEqual({type:'reuse',environmentId:`manager-env-${projectA}`});
  });
  it('permits sequential launches across mode changes without an Experiment ID',async()=>{
    const f=await fixture();await setRouting(f,'normal');await f.save({...configFor(projectA),experimentId:''});
    expect((await f.call()).status).toBe('completed');expect((await f.call(projectA,undefined,{...task,task:'second task'})).status).toBe('completed');
    expect(f.bb.storage.database().prepare('SELECT experiment_id FROM research_tasks').get()).toEqual({experiment_id:null});
    await setRouting(f,'advanced');expect((await f.call(projectA,undefined,{...task,task:'after mode switch'})).status).toBe('completed');
  });
  it('searches project names and thread titles while excluding children and cross-project hits',async()=>{
    const f=await fixture();f.harness.sdk.stub('projects.list',async()=>[{id:projectA,name:'Alpha'},{id:projectB,name:'Beta'}] as any);
    expect(await f.harness.behavior.callRpc('projects.search',{query:'alp'})).toEqual([{id:projectA,name:'Alpha'}]);
    f.harness.sdk.stub('threads.search',async()=>({active:{results:[{thread:{id:'root-a',title:'API investigation',projectId:projectA,parentThreadId:null}},{thread:{id:'child',title:'API child',projectId:projectA,parentThreadId:'root-a'}},{thread:{id:'root-b',title:'API elsewhere',projectId:projectB,parentThreadId:null}}],total:3},archived:{results:[],total:0}}) as any);
    expect(await f.harness.behavior.callRpc('threads.search',{query:'API',projectId:projectA})).toEqual([{id:'root-a',name:'API investigation',projectId:projectA}]);
  });
  it('still denies recursive delegation in Normal mode',async()=>{
    const f=await commonFixture();await setRouting(f,'normal');await f.call();
    expect((await f.call(projectA,`worker-thread-${projectA}`)).error.code).toBe('role_or_workspace_denied');expect(f.spawns).toHaveLength(1);
  });
});


describe('adding individual project configurations',()=>{
  it('creates a disabled draft without model discovery or spawn and never resets an existing configuration',async()=>{
    const f=await fixture();const before=f.harness.inspection.sdk.callsTo('providers.models').length;
    expect(await f.harness.behavior.callRpc('project.draft',{projectId:projectA})).toEqual({created:false});
    expect(await f.harness.behavior.callRpc('project.get',{projectId:projectA})).toMatchObject({config:projectConfigSchema.parse(configFor(projectA))});
    f.harness.sdk.stub('projects.get',async({projectId}:any)=>({id:projectId}) as any);
    expect(await f.harness.behavior.callRpc('project.draft',{projectId:'new-project'})).toEqual({created:true});
    expect(await f.harness.behavior.callRpc('project.get',{projectId:'new-project'})).toMatchObject({config:{enabled:false,profiles:{RESEARCH:{selection:null}}},inherited:false});
    expect(f.harness.inspection.sdk.callsTo('providers.models')).toHaveLength(before);expect(f.spawns).toHaveLength(0);
  });
  it('returns named per-project model summaries without changing common settings or the ledger',async()=>{
    const f=await fixture();f.harness.sdk.stub('projects.list',async()=>[{id:projectA,name:'Alpha project'},{id:projectB,name:'Beta project'}] as any);
    expect(await f.harness.behavior.callRpc('projects.settings',{ids:[projectA,projectB]})).toMatchObject([{id:projectA,name:'Alpha project',modelSource:'project',selection:{model:'model-a'}},{id:projectB,name:'Beta project',modelSource:'project',selection:{model:'model-b'}}]);
    expect(f.bb.storage.database().prepare('SELECT count(*) AS n FROM research_tasks').get()).toEqual({n:0});
    expect(f.spawns).toHaveLength(0);
  });
});


describe('common model availability without an extra enable flag',()=>{
  it('hides the empty catalogue when neither a common nor a personal model is configured',async()=>{
    const f=await fixture();await f.harness.behavior.callRpc('routing.save',{mode:'normal',projectIds:[]});
    const context=makePluginAgentConfigurationContext({project:{id:projectA},thread:{id:`manager-${projectA}`,parentThreadId:null},environment:{id:`manager-env-${projectA}`}});
    expect((await f.harness.behavior.resolveAgentConfiguration(context)).tools.map(t=>t.name)).toEqual([]);
    const before=f.harness.inspection.sdk.callsTo('providers.models').length;
    expect((await f.call()).error.code).toBe('role_or_workspace_denied');
    expect(f.harness.inspection.sdk.callsTo('providers.models')).toHaveLength(before);expect(f.spawns).toHaveLength(0);
  });
  it('uses an existing saved common model even if its removed old enable flag was false',async()=>{
    const f=await fixture({beforeRegister:async host=>{await host.bb.storage.kv.set('global-configuration',{...emptyGlobalConfig(),enabled:false,fallbackEnabled:true,selection:configFor(projectA).selection});}});await f.harness.behavior.callRpc('routing.save',{mode:'normal',projectIds:[]});
    await f.bb.storage.kv.set('global-configuration',{...emptyGlobalConfig(),enabled:false,fallbackEnabled:true,selection:configFor(projectA).selection});
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(await next.harness.behavior.callRpc('global.get',null)).not.toHaveProperty('enabled');
    const result=JSON.parse(await next.harness.behavior.callAgentTool('delegate_research',task,{projectId:projectA,threadId:`manager-${projectA}`}) as string);
    expect(result.status).toBe('completed');expect(result.model).toBe('model-a');expect(f.spawns).toHaveLength(1);
    await next.harness.behavior.setSettings({enabled:false});
    const denied=JSON.parse(await next.harness.behavior.callAgentTool('delegate_research',{...task,task:'after disabling plugin'},{projectId:projectA,threadId:`manager-${projectA}`}) as string);
    expect(denied.error.code).toBe('role_or_workspace_denied');expect(f.spawns).toHaveLength(1);
  });
  it('clearing the common selection returns unconfigured projects to standard BB behavior without a spawn',async()=>{
    const f=await fixture();await f.harness.behavior.callRpc('routing.save',{mode:'normal',projectIds:[]});
    await f.harness.behavior.callRpc('global.save',{...emptyGlobalConfig(),selection:null});
    expect((await f.call()).error.code).toBe('role_or_workspace_denied');expect(f.spawns).toHaveLength(0);
  });
});


describe('fallback precedence and explicit exclusions',()=>{
  it('refuses an enabled personal project without its own model while fallback is off',async()=>{
    const f=await fixture();await expect(f.save({...configFor(projectA),selection:null})).rejects.toThrow(/personal Research model/);expect(f.spawns).toHaveLength(0);
  });
  it('enabling fallback requires a configured model and disabling it preserves model settings without catalogue access',async()=>{
    const f=await fixture();await expect(f.harness.behavior.callRpc('global.save',{...emptyGlobalConfig(),fallbackEnabled:true})).rejects.toThrow(/Choose a common Research model/);
    f.harness.sdk.stub('providers.models',async()=>({modelLoadError:null,providers:[{id:'codex',available:true}],models:[{model:'model-a',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]}) as any);
    const common={...emptyGlobalConfig(),fallbackEnabled:true,selection:configFor(projectA).selection};
    await f.harness.behavior.callRpc('global.save',common);
    f.harness.sdk.stub('providers.models',async()=>{throw new Error('catalogue offline');});
    expect(await f.harness.behavior.callRpc('global.save',{...common,fallbackEnabled:false})).toMatchObject({saved:true,modelValidated:false});
    expect(await f.harness.behavior.callRpc('global.get',null)).toMatchObject({fallbackEnabled:false,profiles:{RESEARCH:{selection:common.selection}}});expect(f.spawns).toHaveLength(0);
  });
  it('retains old selected-project settings without silently enabling fallback for other projects',async()=>{
    const {fallbackEnabled:ignored,...initialCommon}=emptyGlobalConfig();
    const f=await fixture({beforeRegister:async host=>{await host.bb.storage.kv.set('global-configuration',{...initialCommon,selection:configFor(projectA).selection});}});
    await f.bb.storage.kv.set('routing-settings',{mode:'normal',projectScope:'selected',projectIds:[projectA]});
    const {fallbackEnabled,...oldCommon}=emptyGlobalConfig();await f.bb.storage.kv.set('global-configuration',{...oldCommon,selection:configFor(projectA).selection});
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(await next.harness.behavior.callRpc('routing.get',null)).toEqual({mode:'normal',projectIds:[projectA]});
    expect(await next.harness.behavior.callRpc('global.get',null)).toMatchObject({fallbackEnabled:false,profiles:{RESEARCH:{selection:configFor(projectA).selection}}});
    const denied=JSON.parse(await next.harness.behavior.callAgentTool('delegate_research',task,{projectId:projectB,threadId:`manager-${projectB}`}) as string);expect(denied.error.code).toBe('role_or_workspace_denied');expect(f.spawns).toHaveLength(0);
  });
});

describe('configurable Manager policies via native SDK',()=>{
  const context=(projectId=projectA,threadId=`manager-${projectId}`,parentThreadId:string|null=null)=>makePluginAgentConfigurationContext({project:{id:projectId},thread:{id:threadId,parentThreadId},environment:{id:`manager-env-${projectId}`}});
  it('supplies both stored policies and tool to the authorized root only',async()=>{
    const f=await fixture();const resolved=await f.harness.behavior.resolveAgentConfiguration(context());
    expect(resolved.instructions).toBe(composeManagerInstructions(defaultManagerPolicies()));expect(resolved.tools.map(t=>t.name)).toEqual(['delegate_research','delegate_agent']);
    expect((await f.harness.behavior.resolveAgentConfiguration(context('unconfigured'))).tools.map(t=>t.name)).toEqual([]);
    for(const c of [context(projectA,'unknown'),context(projectA,'worker',`manager-${projectA}`)]){
      const result=await f.harness.behavior.resolveAgentConfiguration(c);expect(result.tools).toEqual([]);expect(result.instructions).toBeNull();
    }
    await f.harness.behavior.setSettings({enabled:false});const off=await f.harness.behavior.resolveAgentConfiguration(context());expect(off.instructions).toBeNull();expect(off.tools).toEqual([]);expect(f.spawns).toHaveLength(0);
  });
  it('uses edits immediately at next resolution and persists them across SDK reload',async()=>{
    const f=await fixture();const p=defaultManagerPolicies();p.commonManagerInstructions='Custom common';p.research.managerInstructions='Custom research';
    await f.harness.behavior.callRpc('policies.save',p);
    expect((await f.harness.behavior.resolveAgentConfiguration(context())).instructions).toBe(composeManagerInstructions(p));
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(await next.harness.behavior.callRpc('policies.get',null)).toEqual(p);
    expect((await next.harness.behavior.resolveAgentConfiguration(context())).instructions).toBe(composeManagerInstructions(p));
    expect(await next.harness.behavior.callRpc('policies.defaults',null)).toEqual(defaultManagerPolicies());
    expect(await next.harness.behavior.callRpc('policies.get',null)).toEqual(p);
  });
  it('replaces only an untouched earlier common text on load and keeps any user edit',async()=>{
    const f=await fixture();const old={...defaultManagerPolicies(),commonManagerInstructions:RC5_COMMON_INSTRUCTIONS};old.research.exclusions='My exclusions';
    await f.bb.storage.kv.set('manager-policies',old);
    let next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(await next.harness.behavior.callRpc('policies.get',null)).toEqual({...old,commonManagerInstructions:defaultManagerPolicies().commonManagerInstructions});
    const edited={...old,commonManagerInstructions:RC5_COMMON_INSTRUCTIONS+' Mine.'};await next.bb.storage.kv.set('manager-policies',edited);
    next=await next.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(await next.harness.behavior.callRpc('policies.get',null)).toEqual(edited);
    expect(upgradeManagerPolicies({...old,commonManagerInstructions:RC6_COMMON_INSTRUCTIONS}).commonManagerInstructions).toBe(defaultManagerPolicies().commonManagerInstructions);
    // A combination over the BB limit is left as it was rather than breaking the policy.
    const long={...old,research:{...old.research,managerInstructions:'x'.repeat(1)}};
    const room=4000-composeManagerInstructions(long).length;long.research.managerInstructions='x'.repeat(Math.min(2000,room+1));long.research.exclusions+='y'.repeat(4000-composeManagerInstructions(long).length);
    expect(composeManagerInstructions(long)).toHaveLength(4000);
    expect(defaultManagerPolicies().commonManagerInstructions.length).toBeGreaterThan(RC5_COMMON_INSTRUCTIONS.length);expect(upgradeManagerPolicies(long)).toBe(long);
  });
  it('disabled profile blocks both configuration and direct invocation without reserving budget',async()=>{
    const f=await fixture();const p=defaultManagerPolicies();p.research.enabled=false;await f.harness.behavior.callRpc('policies.save',p);
    const result=await f.harness.behavior.resolveAgentConfiguration(context());expect(result.instructions).toBeNull();expect(result.tools.map(t=>t.name)).toEqual([]);
    expect((await f.call()).error.code).toBe('policy_disabled');expect(f.spawns).toHaveLength(0);expect(f.bb.storage.database().prepare('SELECT count(*) n FROM research_tasks').get()).toEqual({n:0});
  });
  it('corrupt persisted policies fail closed and can be repaired with explicit save',async()=>{
    const f=await fixture();await f.bb.storage.kv.set('manager-policies',{broken:true});
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    const result=await next.harness.behavior.resolveAgentConfiguration(context());expect(result.instructions).toBeNull();expect(result.tools).toEqual([]);
    await expect(next.harness.behavior.callRpc('policies.get',null)).rejects.toThrow(/invalid/);
    await next.harness.behavior.callRpc('policies.save',defaultManagerPolicies());expect((await next.harness.behavior.resolveAgentConfiguration(context())).tools.map(t=>t.name)).toEqual(['delegate_research','delegate_agent']);
  });
  it('rejects oversized, blank and unknown profiles rather than silently truncating',()=>{
    const p=defaultManagerPolicies();expect(managerPoliciesSchema.safeParse(p).success).toBe(true);
    expect(managerPoliciesSchema.safeParse({...p,commonManagerInstructions:''}).success).toBe(false);
    expect(managerPoliciesSchema.safeParse({...p,research:{...p.research,profileId:'CODING'}}).success).toBe(false);
    expect(managerPoliciesSchema.safeParse({...p,commonManagerInstructions:'x'.repeat(2000),research:{...p.research,managerInstructions:'x'.repeat(2000)}}).success).toBe(false);
  });
});
