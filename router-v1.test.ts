import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakePluginHost, makeThreadResponse } from '@get-bb/plugin-sdk/testing';
import { registerPlugin } from './server.js';
import { emptyProjectConfig,emptyGlobalConfig,effectiveResearch,projectConfigSchema,globalConfigSchema,currentProjectConfigSchema,currentGlobalConfigSchema,routingSettingsSchema } from './configuration.js';
import { z } from 'zod';
import { legacyProjectConfig,legacyGlobalConfig } from './legacy-configuration.js';
import { Worker } from 'node:worker_threads';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,sep } from 'node:path';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';

const hosts:ReturnType<typeof createFakePluginHost>[]=[];
afterEach(async()=>{for(const host of hosts.splice(0))await host.harness.lifecycle.dispose();});
const task={task:'Inspect a bounded source fragment',expectedOutput:'Facts and references'};
const selection={providerId:'test-provider',model:'test-model',reasoningLevel:'low'};

async function fixture(options:{limit?:number;wait?:()=>Promise<{matched:boolean}>;beforeLoad?:(host:ReturnType<typeof createFakePluginHost>)=>Promise<void>|void}={}){
  let output='{"findings":["fact"],"references":["source"],"uncertainties":[]}';
  const workers=new Map<string,{manager:string;terminal:boolean;queued:number;pending:boolean;updatedAt:number}>();
  const host=createFakePluginHost({pluginId:'delegation-router',sdk:{
    projects:{get:async({projectId}:any)=>({id:projectId})},
    environments:{get:async()=>({id:'env',projectId:'project',status:'ready',hostId:'host',path:'C:/fixture'})},
    providers:{models:async()=>({modelLoadError:null,providers:[{id:selection.providerId,available:true}],models:[{model:selection.model,supportedReasoningEfforts:[{reasoningEffort:'low'}],supportedServiceTiers:[{id:'fast'}]}]})},
    threads:{
      get:async({threadId}:any)=>{
        const row=workers.get(threadId);
        if(row)return makeThreadResponse({id:threadId,projectId:'project',parentThreadId:row.manager,environmentId:'env',providerId:selection.providerId,status:row.terminal?'idle':'active',queuedMessageCount:row.queued,updatedAt:row.updatedAt});
        if(!['manager-a','manager-b'].includes(threadId))throw new Error('Unknown Manager');
        return makeThreadResponse({id:threadId,projectId:'project',parentThreadId:null,environmentId:'env'});
      },
      spawn:async(args:any)=>{const id=`worker-${workers.size+1}`;workers.set(id,{manager:args.parentThreadId,terminal:true,queued:0,pending:false,updatedAt:1});return makeThreadResponse({id});},
      wait:options.wait??(async()=>({matched:true})),
      output:async()=>({output}),
      interactions:{list:async({threadId}:any)=>workers.get(threadId)?.pending?[{id:'pending-fixture'}]:[]},
      events:{list:async({threadId,types}:any)=>{
        if(types[0]==='turn/completed')return workers.get(threadId)?.terminal?[{type:'turn/completed',scope:{kind:'turn',turnId:'turn-worker'},seq:2,data:{status:'completed'}}]:[];
        if(types[0]==='client/turn/requested')return [{type:'client/turn/requested',seq:1,data:{execution:selection}}];
        return [];
      }},
    },
  } as any});
  hosts.push(host);await options.beforeLoad?.(host);
  const plugin=await registerPlugin(host.bb);await host.harness.behavior.setSettings({enabled:true});
  const config=emptyProjectConfig('project');config.enabled=true;config.profiles.RESEARCH={...config.profiles.RESEARCH,selection,maxConcurrentWorkers:options.limit??1,consentMode:'EXPLICIT_REQUIRED'};
  await host.harness.behavior.callRpc('project.save',config);
  await host.harness.behavior.callRpc('routing.save',{mode:'normal',projectIds:['project']});
  const start=(manager='manager-a',input:unknown=task,signal=new AbortController().signal)=>host.harness.behavior.callAgentTool('delegate_research',input,{threadId:manager,projectId:'project',signal}).then(value=>JSON.parse(value as string));
  const approve=async(promise:ReturnType<typeof start>,value=true)=>{
    let done=false;void promise.finally(()=>{done=true;});
    await vi.waitFor(()=>expect(done||host.harness.inspection.pendingInteractions.length>0).toBe(true));
    const pending=host.harness.inspection.pendingInteractions[0];
    if(pending)host.harness.behavior.submitInteraction(pending.id,value);
    return promise;
  };
  const call=(manager='manager-a',input:unknown=task)=>approve(start(manager,input));
  return {...host,plugin,config,workers,start,approve,call,setOutput:(value:string)=>{output=value;}};
}

describe('v1 Manager capacity and native consent',()=>{
  it('waits for native per-call consent; decline and spoofed grant never spawn',async()=>{
    const f=await fixture();const promise=f.start();
    await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
    expect(f.harness.inspection.pendingInteractions[0].rendererId).toBe('research-consent');
    expect(f.workers.size).toBe(0);expect(f.bb.storage.database().prepare('SELECT COUNT(*) AS n FROM research_tasks').get()).toEqual({n:0});
    expect((await f.approve(promise,false)).error.code).toBe('delegation_not_authorized');
    await expect(f.start('manager-a',{...task,approved:true})).rejects.toThrow();expect(f.workers.size).toBe(0);
  });
  it('rechecks OFF after approval and reserves no slot for a revoked call',async()=>{
    const f=await fixture(),promise=f.start();
    await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
    await f.harness.behavior.setSettings({enabled:false});
    expect((await f.approve(promise)).error.code).toBe('configuration_changed');expect(f.workers.size).toBe(0);
  });
  it('native interaction cancellation cannot authorize dispatch',async()=>{
    const f=await fixture(),promise=f.start();await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
    f.harness.behavior.cancelInteraction(f.harness.inspection.pendingInteractions[0].id);expect((await promise).error.code).toBe('delegation_not_authorized');expect(f.workers.size).toBe(0);
  });
  it('releases a reservation on a proven failure before calling spawn',async()=>{
    const f=await fixture();f.bb.storage.database().exec("CREATE TRIGGER fixture_refuse_start BEFORE UPDATE ON research_tasks WHEN NEW.execution_state='starting' BEGIN SELECT RAISE(ABORT,'fixture pre-dispatch failure'); END;");
    expect((await f.call()).error.code).toBe('not_started');expect(f.workers.size).toBe(0);
    expect(f.bb.storage.database().prepare('SELECT execution_state FROM research_tasks').get()).toEqual({execution_state:'not_started'});
    f.bb.storage.database().exec('DROP TRIGGER fixture_refuse_start');expect((await f.call()).status).toBe('completed');
  });
  it('supports three intentional identical sequential tasks with distinct operation IDs',async()=>{
    const f=await fixture();for(let i=0;i<3;i++)expect((await f.call()).status).toBe('completed');
    const rows=f.bb.storage.database().prepare('SELECT task_id,consent_json FROM research_tasks').all() as any[];
    expect(new Set(rows.map(row=>row.task_id)).size).toBe(3);expect(rows.every(row=>JSON.parse(row.consent_json).mode==='EXPLICIT_REQUIRED')).toBe(true);
  });
  it('preauthorized profile spawns without native consent and records the standing approval',async()=>{
    const f=await fixture();delete f.config.profiles.RESEARCH.consentMode;
    await f.harness.behavior.callRpc('project.save',f.config);
    expect(await f.start()).toMatchObject({status:'completed'});
    expect(f.harness.inspection.pendingInteractions).toHaveLength(0);
    const rows=f.bb.storage.database().prepare('SELECT consent_json FROM research_tasks').all() as any[];
    expect(rows).toHaveLength(1);expect(JSON.parse(rows[0].consent_json)).toMatchObject({mode:'PREAUTHORIZED',source:'profile-preauthorization',approved:true});
  });
  it('project without its own consent mode inherits EXPLICIT_REQUIRED from common settings',async()=>{
    const f=await fixture();const common=emptyGlobalConfig();
    common.profiles.RESEARCH={...common.profiles.RESEARCH,selection,maxConcurrentWorkers:1,consentMode:'EXPLICIT_REQUIRED'};
    await f.harness.behavior.callRpc('global.save',common);
    delete f.config.profiles.RESEARCH.consentMode;
    await f.harness.behavior.callRpc('project.save',f.config);
    const promise=f.start();
    await vi.waitFor(()=>expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
    expect(f.workers.size).toBe(0);
    expect(await f.approve(promise)).toMatchObject({status:'completed'});
  });
  it('one Manager shares capacity across requests; another Manager in the same project is independent',async()=>{
    let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
    const f=await fixture({wait:async()=>{await gate;return {matched:true};}});
    const a=f.approve(f.start());await vi.waitFor(()=>expect(f.workers.size).toBe(1));
    f.workers.get('worker-1')!.terminal=false;
    expect((await f.call('manager-a',{...task,task:'New user request in same Manager'})).error.code).toBe('profile_capacity_reached');
    const b=f.approve(f.start('manager-b'));await vi.waitFor(()=>expect(f.workers.size).toBe(2));
    f.workers.get('worker-1')!.terminal=true;release();expect((await a).status).toBe('completed');expect((await b).status).toBe('completed');
  });
  it('admits four concurrent Workers for two Managers at profile limit two in the same project',async()=>{
    let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});const f=await fixture({limit:2,wait:async()=>{await gate;return {matched:true};}}),pending:Array<Promise<any>>=[];
    try{
      for(const manager of ['manager-a','manager-a','manager-b','manager-b']){
        pending.push(f.approve(f.start(manager)));const count=pending.length;await vi.waitFor(()=>expect(f.workers.size).toBe(count));f.workers.get(`worker-${count}`)!.terminal=false;
      }
      expect((await f.call('manager-a')).error.code).toBe('profile_capacity_reached');expect((await f.call('manager-b')).error.code).toBe('profile_capacity_reached');expect(f.workers.size).toBe(4);
    }finally{for(const worker of f.workers.values())worker.terminal=true;release();await Promise.all(pending);}
  });
  it('limit two allows two reservations; lowering to one keeps existing Workers and denies new ones',async()=>{
    let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
    const f=await fixture({limit:2,wait:async()=>{await gate;return {matched:true};}});
    const a=f.approve(f.start());await vi.waitFor(()=>expect(f.workers.size).toBe(1));f.workers.get('worker-1')!.terminal=false;
    const b=f.approve(f.start());await vi.waitFor(()=>expect(f.workers.size).toBe(2));f.workers.get('worker-2')!.terminal=false;
    const lower={...f.config,profiles:{...f.config.profiles,RESEARCH:{...f.config.profiles.RESEARCH,maxConcurrentWorkers:1}}};await f.harness.behavior.callRpc('project.save',lower);
    expect((await f.call()).error.code).toBe('profile_capacity_reached');expect(f.workers.size).toBe(2);
    for(const worker of f.workers.values())worker.terminal=true;release();await Promise.all([a,b]);
  });
  it.each(['pending','queued','missing-terminal'])('keeps the slot and avoids output reads when completion is ambiguous: %s',async kind=>{
    const f=await fixture();f.harness.sdk.stub('threads.spawn',async()=>{f.workers.set('worker-1',{manager:'manager-a',terminal:kind!=='missing-terminal',queued:kind==='queued'?1:0,pending:kind==='pending',updatedAt:1});return makeThreadResponse({id:'worker-1'});});
    expect((await f.call()).error.code).toBe(kind==='missing-terminal'?'worker_pending':'worker_unverified');
    expect(f.harness.inspection.sdk.callsTo('threads.output')).toHaveLength(0);
    expect((await f.call()).error.code).toBe('profile_capacity_reached');
  });
  it('reads fenced research JSON through the legacy result contract',async()=>{
    const f=await fixture();f.setOutput('```json\n{"findings":["ok"],"references":[],"uncertainties":[]}\n```');
    expect((await f.call()).status).toBe('completed');
  });
  it('invalid JSON releases execution capacity and cached recovery preserves the result error at OFF',async()=>{
    const f=await fixture();f.setOutput('invalid json');expect((await f.call()).error.code).toBe('worker_unverified');
    const [row]=await f.harness.behavior.callRpc('runs.list',null) as any[];expect(row.executionState).toBe('finished');expect(row.resultState).toBe('error');
    await f.harness.behavior.setSettings({enabled:false});
    const cached=await f.harness.behavior.callRpc('runs.reconcile',{id:row.id});expect(JSON.parse(cached as string).error.code).toBe('worker_unverified');expect(f.workers.size).toBe(1);
    await f.harness.behavior.setSettings({enabled:true});f.setOutput('{"findings":[],"references":[],"uncertainties":[]}');expect((await f.call()).status).toBe('completed');
  });
  it('reload preserves an unresolved slot, OFF reconciliation confirms completion without spawn',async()=>{
    const f=await fixture({wait:async()=>({matched:false})});expect((await f.call()).error.code).toBe('worker_pending');f.workers.get('worker-1')!.terminal=false;
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);await next.harness.behavior.setSettings({enabled:false});
    const [row]=await next.harness.behavior.callRpc('runs.list',null) as any[];expect(row.executionState).toBe('running');
    expect(JSON.parse(await next.harness.behavior.callRpc('runs.reconcile',{id:row.id}) as string).error.code).toBe('worker_unverified');
    f.workers.get('worker-1')!.terminal=true;expect(JSON.parse(await next.harness.behavior.callRpc('runs.reconcile',{id:row.id}) as string).status).toBe('completed');
    expect(f.workers.size).toBe(1);expect(next.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
    await expect(next.harness.behavior.callRpc('runs.reconcile',{id:row.id},{experimental_caller:{kind:'plugin',pluginId:'untrusted'}})).rejects.toThrow();
  });
  it('unknown spawn reserves capacity without automatic retry',async()=>{
    const f=await fixture();f.harness.sdk.stub('threads.spawn',async()=>{throw new Error('Lost response');});
    expect((await f.call()).error.code).toBe('spawn_uncertain');expect((await f.call()).error.code).toBe('profile_capacity_reached');expect(f.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(1);
  });
  it('recovery refuses contradictory recorded ownership',async()=>{
    const f=await fixture({wait:async()=>({matched:false})});await f.call();
    const [row]=await f.harness.behavior.callRpc('runs.list',null) as any[];
    f.harness.sdk.stub('threads.get',async({threadId}:any)=>makeThreadResponse({id:threadId,projectId:threadId==='worker-1'?'other':'project',parentThreadId:threadId==='worker-1'?'manager-a':null,environmentId:'env'}));
    expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:row.id}) as string).status).toBe('error');
    expect((await f.harness.behavior.callRpc('runs.list',null) as any[])[0].executionState).toBe('unknown');
  });
  it('classifies a verified active legacy Worker into its original Manager capacity',async()=>{
    const f=await fixture({limit:2,wait:async()=>({matched:false})});await f.call();f.workers.get('worker-1')!.terminal=false;
    f.bb.storage.database().exec("UPDATE research_tasks SET execution_state='legacy_unresolved',applied_config_json=NULL,profile='RESEARCH'");
    expect((await f.call()).error.code).toBe('worker_pending');expect(f.workers.size).toBe(2);
    expect(f.bb.storage.database().prepare("SELECT manager_id,execution_state FROM research_tasks WHERE worker_id='worker-1'").get()).toEqual({manager_id:'manager-a',execution_state:'running'});
  });
  it('recovers a confirmed-finished legacy Worker without replacing its original IDs or timestamps',async()=>{
    const f=await fixture({wait:async()=>({matched:false})});await f.call();const [row]=await f.harness.behavior.callRpc('runs.list',null) as any[];
    f.bb.storage.database().prepare("UPDATE research_tasks SET execution_state='legacy_unresolved',applied_config_json=NULL,profile='RESEARCH',created_at='legacy-created',updated_at='legacy-updated' WHERE task_id=?").run(row.id);
    expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:row.id}) as string).status).toBe('completed');
    expect(f.bb.storage.database().prepare('SELECT task_id,worker_id,created_at,updated_at,execution_state FROM research_tasks WHERE task_id=?').get(row.id)).toEqual({task_id:row.id,worker_id:'worker-1',created_at:'legacy-created',updated_at:'legacy-updated',execution_state:'finished'});
  });
  it('preserves corrupted cache as evidence and returns a bounded error envelope',async()=>{
    const f=await fixture();await f.call();const [row]=await f.harness.behavior.callRpc('runs.list',null) as any[];
    f.bb.storage.database().prepare('UPDATE research_tasks SET cached_result_json=? WHERE task_id=?').run('{broken',row.id);
    expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:row.id}) as string).error.code).toBe('cached_result_invalid');
    expect(f.bb.storage.database().prepare('SELECT cached_result_json,execution_state FROM research_tasks WHERE task_id=?').get(row.id)).toEqual({cached_result_json:'{broken',execution_state:'finished'});
  });
});

describe('v1 configuration and migration',()=>{
  it('inherits model as one tuple and supports independent profile field overrides',()=>{
    const common=emptyGlobalConfig();common.fallbackEnabled=true;common.profiles.RESEARCH={...common.profiles.RESEARCH,selection:{...selection,serviceTier:'fast'},maxConcurrentWorkers:3,workerInstructions:'Common text'};
    const own=emptyProjectConfig('p');expect(effectiveResearch(own,common)).toMatchObject({selection:{...selection,serviceTier:'fast'},maxConcurrentWorkers:3,workerInstructions:'Common text'});
    own.profiles.RESEARCH.selection={...selection,model:'personal'};own.profiles.RESEARCH.workerInstructions='';
    expect(effectiveResearch(own,common).selection).toEqual({...selection,model:'personal'});expect(effectiveResearch(own,common).workerInstructions).toBe('');
    common.fallbackEnabled=false;own.profiles.RESEARCH.selection=null;expect(effectiveResearch(own,common).selection).toBeNull();
    for(const limit of [0,-1,1.5,NaN])expect(projectConfigSchema.safeParse({...own,profiles:{...own.profiles,RESEARCH:{...own.profiles.RESEARCH,maxConcurrentWorkers:limit}}}).success).toBe(false);
  });
  it('migrates legacy settings without losing tier, explicit OFF, access or old Experiment ID',()=>{
    const old=legacyProjectConfig('p');old.selection={...selection,serviceTier:'fast'};old.allowedManagers=['manager-a'];old.managerAccess='selected';old.experimentId='historical';
    const current=projectConfigSchema.parse(old);expect(current).toMatchObject({enabled:false,managerAccess:'selected',allowedManagers:['manager-a'],legacyExperimentId:'historical',profiles:{RESEARCH:{selection:{...selection,serviceTier:'fast'},maxConcurrentWorkers:1}}});
    expect(projectConfigSchema.parse(current)).toEqual(current);
    expect(globalConfigSchema.parse(legacyGlobalConfig()).fallbackEnabled).toBe(false);
    expect(projectConfigSchema.safeParse({...old,maxActiveWorkers:0}).success).toBe(false);
  });
  it('preserves raw configuration and legacy IDs across repeated migration',async()=>{
    const old={...legacyProjectConfig('project'),selection};
    const f=await fixture({beforeLoad:host=>{const db=host.bb.storage.database();db.exec('CREATE TABLE project_configurations(project_id TEXT PRIMARY KEY,config_json TEXT NOT NULL); CREATE TABLE research_tasks(task_id TEXT PRIMARY KEY,manager_id TEXT NOT NULL,state TEXT NOT NULL,worker_id TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)');db.prepare('INSERT INTO project_configurations VALUES (?,?)').run('project',JSON.stringify(old));db.exec("INSERT INTO research_tasks VALUES ('old-id','manager-a','completed','old-worker','old-created','old-updated')");}});
    const db=f.bb.storage.database();expect(JSON.parse((db.prepare("SELECT raw_json FROM configuration_backups WHERE key='project:project'").get() as any).raw_json)).toEqual(old);
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(next.bb.storage.database().prepare("SELECT task_id,worker_id,created_at,updated_at FROM research_tasks WHERE task_id='old-id'").get()).toEqual({task_id:'old-id',worker_id:'old-worker',created_at:'old-created',updated_at:'old-updated'});
  });
  it('does not broaden access after invalid project data or an interrupted KV migration',async()=>{
    const f=await fixture();await f.bb.storage.kv.set('migration-v3',{stage:'prepared'});
    expect((await f.call()).error.code).toBe('migration_not_ready');expect(f.workers.size).toBe(0);
  });
  it('retains the original KV configuration after a write failure and resumes staging idempotently',async()=>{
    const f=await fixture();const raw={...legacyGlobalConfig(),selection};await f.bb.storage.kv.set('global-configuration',raw);
    await expect(f.harness.lifecycle.reload(async bb=>{
      const original=bb.storage.kv.set.bind(bb.storage.kv);
      bb.storage.kv.set=async(key,value)=>{if(key==='global-configuration')throw new Error('fixture interrupted migration');return original(key,value);};
      await registerPlugin(bb);
    })).rejects.toThrow('fixture interrupted migration');
    expect(await f.bb.storage.kv.get('backup-v2:global-configuration')).toEqual(raw);
    expect((await f.call()).error.code).toBe('migration_not_ready');
    const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});hosts.push(next);
    expect(await next.bb.storage.kv.get('migration-v3')).toMatchObject({stage:'ready'});
    // A v5 library is not reimported from a subsequently edited legacy KV mirror.
    expect(await next.harness.behavior.callRpc('global.get',null)).toMatchObject({profiles:{RESEARCH:{selection:null}},fallbackEnabled:false});
  });
  it('keeps published JSON schemas aligned with canonical runtime configuration',()=>{
    for(const [name,schema] of [['project-configuration',currentProjectConfigSchema],['global-configuration',currentGlobalConfigSchema],['routing-settings-configuration',routingSettingsSchema]] as const){
      expect(JSON.parse(readFileSync(new URL(`./${name}.schema.json`,import.meta.url),'utf8'))).toEqual(z.toJSONSchema(schema));
    }
  });
  it('validates composed effective profile instructions at save time',async()=>{
    const f=await fixture();const tooLong={...f.config,profiles:{...f.config.profiles,RESEARCH:{...f.config.profiles.RESEARCH,managerInstructions:'x'.repeat(2000),expectedOutput:'y'.repeat(2000)}}};
    await expect(f.harness.behavior.callRpc('project.save',tooLong)).rejects.toThrow(/4000/);expect(f.workers.size).toBe(0);
  });
  it('persists explicit profile OFF without requiring an executable model or permitting a spawn',async()=>{
    const f=await fixture();const off={...f.config,profiles:{...f.config.profiles,RESEARCH:{...f.config.profiles.RESEARCH,enabled:false,selection:null}}};
    await f.harness.behavior.callRpc('project.save',off);expect((await f.call()).error.code).toBe('role_or_workspace_denied');expect(f.harness.inspection.pendingInteractions).toHaveLength(0);expect(f.workers.size).toBe(0);
    expect(await f.harness.behavior.callRpc('project.get',{projectId:'project'})).toMatchObject({config:{enabled:true,profiles:{RESEARCH:{enabled:false,selection:null}}}});
  });
});

it('atomically reserves one slot across two independent SQLite connections',async()=>{
  const f=await fixture();const directory=mkdtempSync(join(tmpdir(),'router-capacity-'));const dbPath=join(directory,'fixture.sqlite');
  const require=createRequire(import.meta.url),sync=new Int32Array(new SharedArrayBuffer(8));
  const workerCode=`const {parentPort,workerData}=require('node:worker_threads'); const ts=require(workerData.ts);const sqlite=require(workerData.sqlite);const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');const cache=new Map();function load(file){if(cache.has(file))return cache.get(file);const module={exports:{}};cache.set(file,module.exports);const localRequire=id=>id.startsWith('.')?load(path.resolve(path.dirname(file),id.replace(/\\.js$/,'.ts'))):require(id);vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,require:localRequire,Buffer});cache.set(file,module.exports);return module.exports;}const ledger=load(workerData.sourcePath);const db=new sqlite(workerData.db);db.pragma('busy_timeout=5000');const sync=new Int32Array(workerData.sync);parentPort.postMessage('ready');Atomics.wait(sync,0,0);try{parentPort.postMessage(ledger.reserveResearch(db,workerData.input));}catch(e){parentPort.postMessage({error:e.message});}finally{db.close();}`;
  const threads:Worker[]=[];
  try{
    const db=new Database(dbPath);const definitions=f.bb.storage.database().prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all() as {sql:string}[];for(const row of definitions)db.exec(row.sql);db.close();
    const results=await Promise.all([0,1].map(()=>new Promise<any>((accept,reject)=>{
      const worker=new Worker(workerCode,{eval:true,workerData:{ts:require.resolve('typescript'),sqlite:require.resolve('better-sqlite3'),sourcePath:resolve('research-ledger.ts'),db:dbPath,sync:sync.buffer,input:{managerId:'manager-a',projectId:'project',environmentId:'env',limit:1,snapshot:'{}',resultContract:'legacy-research-v1',...selection}}});threads.push(worker);
      worker.on('error',reject);worker.on('message',message=>{if(message==='ready'){if(Atomics.add(sync,1,1)===1){Atomics.store(sync,0,1);Atomics.notify(sync,0,2);}}else accept(message);});worker.on('exit',code=>{if(code)reject(new Error(`Fixture thread exit ${code}`));});
    })));
    expect(results.filter(result=>result.ok)).toHaveLength(1);expect(results.filter(result=>result.code==='profile_capacity_reached')).toHaveLength(1);
    const verify=new Database(dbPath);try{expect(verify.prepare('SELECT COUNT(*) AS n FROM research_tasks').get()).toEqual({n:1});}finally{verify.close();}
  }finally{
    await Promise.all(threads.map(worker=>worker.terminate()));
    if(!resolve(directory).startsWith(resolve(tmpdir())+sep))throw new Error('Fixture cleanup outside temp directory');rmSync(directory,{recursive:true,force:true});
  }
},15000);
