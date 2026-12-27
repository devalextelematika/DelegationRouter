import { afterEach, expect, it, vi } from 'vitest';
import { catalogueFixture, profile } from './catalogue-fixture.js';
import type { StatCatalogue } from './project-access.js';
import { readStatRuns } from './stats-ledger.js';
import type { StatRun } from './stats-model.js';

const fixtures: Awaited<ReturnType<typeof catalogueFixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.harness.lifecycle.dispose();
});
async function fixture() {
  const f = await catalogueFixture();
  fixtures.push(f);
  const add = (id: string, columns: Record<string, string | number | null> = {}) => {
    const row = {
      task_id: id,
      manager_id: 'manager',
      worker_id: 'worker',
      project_id: 'project',
      state: 'reserved',
      execution_state: 'finished',
      result_state: 'valid',
      reconciliation_required: 0,
      created_at: '2026-01-01 10:00:00',
      updated_at: '2026-01-01 10:00:00',
      profile: 'REVIEW',
      ...columns,
    };
    const names = Object.keys(row);
    f.db
      .prepare(`INSERT INTO research_tasks(${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`)
      .run(...Object.values(row));
  };
  const rpc = (method: string, input: unknown = null, kind?: 'plugin') =>
    f.harness.behavior.callRpc(method, input, kind && { experimental_caller: { kind, pluginId: 'other' } }) as Promise<any>;
  const runs = async () => (await rpc('stats.runs')) as { runs: StatRun[]; truncated: boolean };
  return { ...f, add, rpc, runs };
}
const START = Date.UTC(2026, 0, 1, 10);
const evidence = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({ outcome: 'completed', turnId: 't', terminalSeq: 2, requestSeq: 1, updatedAt: START + 5000, ...patch });

it('returns the recorded facts without any text', async () => {
  const f = await fixture();
  f.add('full', {
    model: 'gpt',
    reasoning_level: 'low',
    completion_evidence_json: evidence({ singleTurn: true }),
    applied_config_json: JSON.stringify({
      profile: { name: 'Reviewer', workerInstructions: 'SECRET instructions' },
      task: 'SECRET task',
      modelFallback: { from: { model: 'claude' }, reason: 'limit' },
    }),
    cached_result_json: JSON.stringify({
      output: 'SECRET answer',
      tokenUsage: { totalTokens: 1100, inputTokens: 1000, cachedInputTokens: 700, outputTokens: 100, reasoningOutputTokens: 5 },
    }),
  });
  f.add('foreign text', { result_state: 'error', diagnostic: 'provider said: SECRET', completion_evidence_json: evidence() });
  const answer = await f.runs();
  expect(answer.truncated).toBe(false);
  expect(answer.runs.find((run) => run.id === 'full')).toEqual({
    id: 'full',
    managerId: 'manager',
    workerId: 'worker',
    profileId: 'review',
    name: 'Reviewer',
    projectId: 'project',
    model: 'gpt',
    reasoning: 'low',
    fallback: true,
    created: START,
    finished: START + 5000,
    outcome: 'done',
    answer: 'accepted',
    reason: null,
    attention: false,
    tokens: { fresh: 400, output: 100, cache: 700 },
  });
  expect(answer.runs.find((run) => run.id === 'foreign text')).toMatchObject({ reason: 'other', answer: 'rejected', attention: true });
  expect(JSON.stringify(answer)).not.toContain('SECRET');
});

it('names the outcome and the answer of every recorded state', async () => {
  const f = await fixture();
  const cases: [string, Record<string, string | null>, StatRun['outcome'], StatRun['answer'], string | null][] = [
    ['done', { completion_evidence_json: evidence() }, 'done', 'accepted', null],
    ['before rc.2', { completion_evidence_json: evidence({ outcome: undefined }) }, 'done', 'accepted', null],
    ['unread', { completion_evidence_json: evidence(), result_state: 'pending' }, 'done', 'unread', null],
    ['rejected', { completion_evidence_json: evidence(), result_state: 'error', diagnostic: 'worker_model_mismatch' }, 'done', 'rejected', 'worker_model_mismatch'],
    ['failed', { completion_evidence_json: evidence({ outcome: 'failed' }), result_state: 'error', diagnostic: 'Worker failed' }, 'failed', null, null],
    ['stopped', { completion_evidence_json: evidence({ outcome: 'interrupted' }), result_state: 'pending' }, 'stopped', 'unread', null],
    ['other status', { completion_evidence_json: evidence({ outcome: 'x' }) }, 'unknown', 'accepted', null],
    ['no evidence', {}, 'unknown', 'accepted', null],
    ['damaged', { completion_evidence_json: '{', applied_config_json: '{', cached_result_json: '{' }, 'unknown', 'accepted', null],
    ['running', { execution_state: 'running', result_state: 'pending' }, 'running', null, null],
    ['starting', { execution_state: 'starting', result_state: 'pending' }, 'running', null, null],
    ['lost', { execution_state: 'unknown', result_state: 'pending', diagnostic: 'Spawn outcome unknown' }, 'unknown', null, 'Spawn outcome unknown'],
    ['legacy', { execution_state: 'legacy_unresolved', result_state: 'pending' }, 'unknown', null, null],
    ['refused', { worker_id: null, execution_state: 'not_started', result_state: 'error', diagnostic: 'Confirmed pre-dispatch refusal: profile_capacity_reached' }, 'unconfirmed', null, 'profile_capacity_reached'],
  ];
  for (const [id, columns] of cases) f.add(id, columns);
  const found = new Map((await f.runs()).runs.map((run) => [run.id, run]));
  expect(cases.map(([id]) => [id, found.get(id)!.outcome, found.get(id)!.answer, found.get(id)!.reason])).toEqual(
    cases.map(([id, , outcome, answer, reason]) => [id, outcome, answer, reason]),
  );
  expect(found.get('running')!.finished).toBeNull();
  expect(found.get('damaged')).toMatchObject({ name: 'REVIEW', tokens: null, fallback: false, finished: null });
});

it('reads both time formats, sorts by time and survives a damaged one', async () => {
  const f = await fixture();
  f.add('text', { created_at: '2026-01-01 10:00:00' });
  f.add('iso', { created_at: '2026-01-01T10:00:01.500Z' });
  f.add('broken', { created_at: 'old', profile: null, project_id: null });
  const { runs } = await f.runs();
  expect(runs.map((run) => [run.id, run.created])).toEqual([
    ['iso', START + 1500],
    ['text', START],
    ['broken', null],
  ]);
  expect(runs[2]).toMatchObject({ profileId: 'unknown', projectId: null });
});

it('joins the old names of a profile and keeps the name of a deleted one', async () => {
  const f = await fixture();
  f.harness.sdk.stub('projects.list', async () => [] as any);
  const created = await f.rpc('profiles.create', profile('REVIEW')),
    id = created.profile.profileId;
  f.add('old name', { profile: 'REVIEW' });
  f.add('new name', { profile: id });
  expect((await f.runs()).runs.map((run) => run.profileId)).toEqual([id, id]);
  await f.rpc('profiles.delete', { profileId: id, expectedRevision: created.revision });
  const { profiles } = (await f.rpc('stats.catalogue')) as StatCatalogue;
  expect(profiles.find((item) => item.profileId === id)).toMatchObject({ name: 'REVIEW', deleted: true });
});

it('names the obstacle of every project with the rules of the profile list', async () => {
  const f = await fixture();
  f.harness.sdk.stub('projects.list', async () => [{ id: 'project', name: 'Shop' }, { id: 'other', name: 'Site' }] as any);
  const { profile: saved, settings, revision } = await f.rpc('profiles.create', profile('REVIEW')),
    { profileId } = saved;
  const enabled = await f.rpc('profiles.update', {
    profileId,
    expectedRevision: revision,
    profile: saved,
    settings: { ...settings, enabled: true, projects: { mode: 'selected', ids: ['project'] } },
  });
  const read = async () => {
    const all = (await f.rpc('stats.catalogue')) as StatCatalogue,
      list = (await f.rpc('profiles.status')) as any[];
    // Both answers must come from one calculation.
    for (const status of list)
      expect(all.profiles.find((item) => item.profileId === status.profileId)!.reason).toBe(status.reason);
    return { projects: all.projects, own: all.profiles.find((item) => item.profileId === profileId)! };
  };
  const { projects, own } = await read();
  expect(projects).toEqual([{ id: 'project', name: 'Shop' }, { id: 'other', name: 'Site' }]);
  expect(own).toEqual({ profileId, name: 'REVIEW', deleted: false, reason: null, blocked: { other: 'not_assigned' } });
  await f.rpc('profiles.update', {
    profileId,
    expectedRevision: enabled.record.revision,
    profile: saved,
    settings: { ...enabled.record.settings, enabled: false },
  });
  expect((await read()).own).toMatchObject({ reason: 'profile_off', blocked: {} });
});

it('returns the asked runs in the asked order with the time of the finish', async () => {
  const f = await fixture();
  f.add('a', { completion_evidence_json: evidence() });
  f.add('b', { execution_state: 'running' });
  const page = (input: unknown) => f.rpc('runs.page', input);
  expect((await page({ ids: ['b', 'gone', 'a'] })).map((run: any) => [run.id, run.finished])).toEqual([
    ['b', null],
    ['a', START + 5000],
  ]);
  expect(await page({ offset: 0, attention: false })).toHaveLength(2);
  for (const input of [{ ids: [] }, { ids: Array(21).fill('a') }, { ids: ['a'], extra: 1 }]) await expect(page(input)).rejects.toThrow();
});

it('stops at the limit and says so', async () => {
  const f = await fixture();
  for (let i = 0; i < 5; i++) f.add(`run-${i}`, { created_at: `2026-01-0${i + 1} 10:00:00` });
  expect(readStatRuns(f.db, 5)).toMatchObject({ truncated: false });
  const { runs, truncated } = readStatRuns(f.db, 3);
  expect([truncated, runs.map((run) => run.id)]).toEqual([true, ['run-4', 'run-3', 'run-2']]);
});

it('changes nothing, asks BB for nothing and refuses other plugins', async () => {
  const f = await fixture();
  f.harness.sdk.stub('projects.list', async () => [] as any);
  f.add('a', { execution_state: 'running' });
  const asked = () => Object.values(f.harness.inspection.sdk.calls ?? {}).flat().length;
  const before = (f.db.prepare('SELECT total_changes() AS n').get() as any).n,
    calls = asked(),
    prepare = vi.spyOn(f.db, 'prepare');
  await f.runs();
  expect(asked()).toBe(calls);
  await f.rpc('stats.catalogue');
  const sql = prepare.mock.calls.map(([text]) => String(text));
  prepare.mockRestore();
  expect(sql.filter((text) => !/^\s*(SELECT|WITH)\b/i.test(text))).toEqual([]);
  expect((f.db.prepare('SELECT total_changes() AS n').get() as any).n).toBe(before);
  for (const method of ['stats.runs', 'stats.catalogue']) await expect(f.rpc(method, null, 'plugin')).rejects.toThrow(/client/);
});
