import {it,expect,afterEach} from 'vitest';
import {catalogueFixture,snapshot,selected} from './catalogue-fixture.js';
import {migrateV4,operationContract} from './catalogue-storage.js';
import {reserveResearch,researchAvailability} from './research-ledger.js';
import {registerPlugin} from './server.js';
const fixtures:Awaited<ReturnType<typeof catalogueFixture>>[]=[];
async function fixture(){const f=await catalogueFixture();fixtures.push(f);return f;}
afterEach(async()=>{for(const f of fixtures.splice(0))await f.harness.lifecycle.dispose();});
const reserve=(f:Awaited<ReturnType<typeof fixture>>,id='REVIEW',contract:'text-v1'|'legacy-research-v1'='text-v1')=>reserveResearch(f.db,{managerId:'manager',projectId:'project',environmentId:'env',limit:1,snapshot:snapshot(id,contract),profileId:id,resultContract:contract,...selected});
it('M05 preserves every v3 field byte-for-byte and migrates idempotently without a column default',async()=>{
  const f=await fixture();reserve(f);f.db.exec("UPDATE research_tasks SET task_id='old',cached_result_json=' raw invalid cache ',completion_evidence_json='evidence',consent_json='consent',execution_state='legacy_unresolved'; ALTER TABLE research_tasks DROP COLUMN result_contract; DROP TABLE delegation_profiles; PRAGMA user_version=3;");
  const before=f.db.prepare('SELECT * FROM research_tasks').get() as any;migrateV4(f.db);migrateV4(f.db);
  const {result_contract,...after}=f.db.prepare('SELECT * FROM research_tasks').get() as any;
  expect(after).toEqual(before);expect(result_contract).toBe('legacy-research-v1');expect(f.db.pragma('user_version',{simple:true})).toBe(4);
  expect((f.db.prepare('PRAGMA table_info(research_tasks)').all() as any[]).find(c=>c.name==='result_contract').dflt_value).toBe(null);
  f.db.pragma('user_version=5');expect(()=>migrateV4(f.db)).toThrow('unsupported_ledger_version');
});
it('M04 shares RESEARCH capacity, isolates other profiles and retains unknown occupancy',async()=>{
  const f=await fixture();expect(reserve(f,'RESEARCH','legacy-research-v1').ok).toBe(true);expect(reserve(f,'RESEARCH').ok).toBe(false);expect(reserve(f).ok).toBe(true);
  f.db.exec("UPDATE research_tasks SET execution_state='unknown'");expect(researchAvailability(f.db,'manager',1,'REVIEW')).toMatchObject({ok:false,occupancy:1});
});
it('M06 M07 recovers both contracts after restart with no dependency on live profile and retains corrupt caches',async()=>{
  const f=await fixture();let r=reserve(f);if(!r.ok)throw new Error('reserve');f.db.prepare("UPDATE research_tasks SET worker_id='worker',execution_state='running' WHERE task_id=?").run(r.id);
  const next=await f.harness.lifecycle.reload(async bb=>{await registerPlugin(bb);});Object.assign(f,next,{db:next.bb.storage.database()});
  expect(f.db.prepare('SELECT execution_state FROM research_tasks').get()).toEqual({execution_state:'running'});
  const text=JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:r.id}) as string);expect(text).toMatchObject({status:'completed',profileId:'REVIEW',output:'A useful text result'});
  r=reserve(f,'RESEARCH','legacy-research-v1');if(!r.ok)throw new Error('reserve');f.db.prepare("UPDATE research_tasks SET worker_id='worker',execution_state='running' WHERE task_id=?").run(r.id);
  f.setOutput('{"findings":["fact"],"references":[],"uncertainties":[]}');expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:r.id}) as string)).toMatchObject({status:'completed',findings:['fact']});
  f.db.prepare("UPDATE research_tasks SET cached_result_json='corrupt' WHERE task_id=?").run(r.id);expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:r.id}) as string).error.code).toBe('cached_result_invalid');expect((f.db.prepare('SELECT cached_result_json FROM research_tasks WHERE task_id=?').get(r.id) as any).cached_result_json).toBe('corrupt');
});
it('M07 invalid discriminator or snapshot blocks admissions without guessing or releasing',async()=>{
  const f=await fixture();const r=reserve(f);if(!r.ok)throw new Error('reserve');
  for(const contract of [null,'unknown']){f.db.prepare('UPDATE research_tasks SET result_contract=?').run(contract);expect(researchAvailability(f.db,'manager',2,'OTHER').ok).toBe(false);expect(operationContract(f.db.prepare('SELECT * FROM research_tasks').get() as any)).toBe(null);}
  f.db.exec("UPDATE research_tasks SET result_contract='text-v1',applied_config_json='{}'");expect(researchAvailability(f.db,'manager',2,'OTHER').ok).toBe(false);
});
it('M05 failed v3 migration rolls back schema and does not open catalogue storage',async()=>{
  const f=await fixture();reserve(f);f.db.exec("ALTER TABLE research_tasks DROP COLUMN result_contract; DROP TABLE delegation_profiles; PRAGMA user_version=3; CREATE TRIGGER migration_refused BEFORE UPDATE ON research_tasks BEGIN SELECT RAISE(ABORT,'fixture migration failure'); END;");
  expect(()=>migrateV4(f.db)).toThrow('fixture migration failure');expect(f.db.pragma('user_version',{simple:true})).toBe(3);expect((f.db.prepare('PRAGMA table_info(research_tasks)').all() as any[]).some(c=>c.name==='result_contract')).toBe(false);
});
it('M07 text corrupt cache is preserved and missing contract cannot choose a decoder',async()=>{
  const f=await fixture();const r=reserve(f);if(!r.ok)throw new Error('reserve');f.db.exec("UPDATE research_tasks SET worker_id='worker',execution_state='finished',cached_result_json='corrupt text cache'");
  expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:r.id}) as string).error.code).toBe('cached_result_invalid');
  f.db.exec('UPDATE research_tasks SET result_contract=NULL');expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:r.id}) as string).error.code).toBe('cached_result_invalid');expect((f.db.prepare('SELECT cached_result_json FROM research_tasks').get() as any).cached_result_json).toBe('corrupt text cache');
});
it('M08 oversized serialized token usage returns result_too_large after finished without occupying a slot',async()=>{
  const f=await fixture();const r=reserve(f);if(!r.ok)throw new Error('reserve');f.db.exec("UPDATE research_tasks SET worker_id='worker',execution_state='running'");
  f.harness.sdk.stub('threads.events.list',async({types}:any)=>types[0]==='turn/completed'?[{type:'turn/completed',scope:{kind:'turn',turnId:'t'},seq:2,data:{status:'completed'}}]:types[0]==='client/turn/requested'?[{type:'client/turn/requested',seq:1,data:{execution:selected}}]:types[0]==='thread/tokenUsage/updated'?[{type:'thread/tokenUsage/updated',data:{tokenUsage:{total:{unexpected:'x'.repeat(60000)}}}}]:[]);
  expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:r.id}) as string).error.code).toBe('result_too_large');expect(researchAvailability(f.db,'manager',1,'REVIEW').ok).toBe(true);
});
it('M07 M08 cache uses the normative UTF16 bound independently of the list UTF8 page budget',async()=>{
  const f=await fixture();const r=reserve(f);if(!r.ok)throw new Error('reserve');f.db.exec("UPDATE research_tasks SET worker_id='worker',execution_state='running'");
  f.harness.sdk.stub('threads.events.list',async({types}:any)=>types[0]==='turn/completed'?[{type:'turn/completed',scope:{kind:'turn',turnId:'t'},seq:2,data:{status:'completed'}}]:types[0]==='client/turn/requested'?[{type:'client/turn/requested',seq:1,data:{execution:selected}}]:types[0]==='thread/tokenUsage/updated'?[{type:'thread/tokenUsage/updated',data:{tokenUsage:{total:{opaque:'漢'.repeat(23000)}}}}]:[]);
  for(let i=0;i<2;i++)expect(JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:r.id}) as string).status).toBe('completed');
  const raw=(f.db.prepare('SELECT cached_result_json FROM research_tasks').get() as any).cached_result_json;expect(raw.length).toBeLessThan(60000);expect(Buffer.byteLength(raw,'utf8')).toBeGreaterThan(65536);
});
it.each(['','x'.repeat(30001),'x'.repeat(6500)])('M08 text empty/oversize/truncation finishes lifecycle independently of output',async output=>{
  const f=await fixture();const r=reserve(f);if(!r.ok)throw new Error('reserve');f.db.prepare("UPDATE research_tasks SET worker_id='worker',execution_state='running'").run();f.setOutput(output);
  const result=JSON.parse(await f.harness.behavior.callRpc('runs.reconcile',{id:r.id}) as string);
  if(output.length>=6500)expect(result).toMatchObject({status:'completed',truncated:true,output:'x'.repeat(6000)});else expect(result.error.code).toBe('worker_output_invalid');
  expect(researchAvailability(f.db,'manager',1,'REVIEW').ok).toBe(true);
});
