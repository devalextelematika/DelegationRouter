import { afterEach, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@get-bb/plugin-sdk/testing';
import { catalogueFixture } from './catalogue-fixture.js';
import type { ActivityRun } from './activity-types.js';
import { registerPlugin } from './server.js';

const fixtures: Awaited<ReturnType<typeof catalogueFixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.harness.lifecycle.dispose();
});

async function fixture() {
  const f = await catalogueFixture();
  fixtures.push(f);
  const add = (id: string, columns: Record<string, string | null> = {}) => {
    const row = {
      task_id: id,
      manager_id: 'manager',
      project_id: 'project',
      state: 'reserved',
      execution_state: 'finished',
      result_state: 'valid',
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
  const read = (managerId = 'manager') =>
    f.harness.behavior.callRpc('activity.runs', { managerId }) as Promise<{
      runs: ActivityRun[];
      truncated: boolean;
    }>;
  return { ...f, add, read };
}

it('returns the recorded run of the asked Manager only', async () => {
  const f = await fixture();
  f.add('own', {
    worker_id: 'worker',
    model: 'test-model',
    reasoning_level: 'low',
    service_tier: 'fast',
    applied_config_json: JSON.stringify({ profile: { name: 'Reviewer' } }),
    completion_evidence_json: '{"outcome":"completed","issued":1}',
    cached_result_json: '{"output":"text"}',
    diagnostic: 'note',
  });
  f.add('foreign', { manager_id: 'other' });
  expect(await f.read()).toEqual({
    runs: [
      {
        id: 'own',
        workerId: 'worker',
        name: 'Reviewer',
        model: 'test-model',
        reasoning: 'low',
        serviceTier: 'fast',
        fallback: null,
        createdAt: Date.UTC(2026, 0, 1, 10),
        executionState: 'finished',
        resultState: 'valid',
        issued: true,
        outcome: null,
        result: '{"output":"text"}',
        diagnostic: 'note',
      },
    ],
    truncated: false,
  });
  expect(await f.read('nobody')).toEqual({ runs: [], truncated: false });
});

it('refuses other plugins and malformed input', async () => {
  const f = await fixture();
  const call = (input: unknown, kind?: 'plugin') =>
    f.harness.behavior.callRpc(
      'activity.runs',
      input,
      kind && { experimental_caller: { kind, pluginId: 'other' } },
    );
  await expect(call({ managerId: 'manager' }, 'plugin')).rejects.toThrow(/client/);
  await expect(call({ managerId: '' })).rejects.toThrow();
  await expect(call({ managerId: 'manager', extra: 1 })).rejects.toThrow();
});

it('orders runs from the oldest, by time and then by id', async () => {
  const f = await fixture();
  f.add('c', { created_at: '2026-01-01 12:00:00' });
  // As text this ISO value would sort after every "YYYY-MM-DD HH:MM:SS" of the same day.
  f.add('iso', { created_at: '2026-01-01T09:00:00.250Z' });
  f.add('b');
  f.add('a');
  const { runs } = await f.read();
  expect(runs.map((run) => run.id)).toEqual(['iso', 'a', 'b', 'c']);
  expect(runs[0]!.createdAt).toBe(Date.UTC(2026, 0, 1, 9, 0, 0, 250));
});

it('keeps the latest 100 runs and reports older ones', async () => {
  const f = await fixture();
  const id = (n: number) => `run-${String(n).padStart(3, '0')}`;
  for (let n = 1; n <= 100; n++) f.add(id(n));
  expect(await f.read()).toMatchObject({ runs: { length: 100 }, truncated: false });
  f.add(id(101));
  const { runs, truncated } = await f.read();
  expect(truncated).toBe(true);
  expect(runs).toHaveLength(100);
  expect([runs[0]!.id, runs.at(-1)!.id]).toEqual([id(2), id(101)]);
});

it('keeps a run with an unreadable time as the oldest one', async () => {
  const f = await fixture();
  f.add('normal');
  f.add('damaged', { created_at: 'old' });
  const { runs } = await f.read();
  expect(runs.map(({ id, createdAt }) => [id, createdAt])).toEqual([
    ['damaged', 0],
    ['normal', Date.UTC(2026, 0, 1, 10)],
  ]);
});

it('limits long texts', async () => {
  const f = await fixture();
  f.add('long', { cached_result_json: 'r'.repeat(5000), diagnostic: 'd'.repeat(5000) });
  const [run] = (await f.read()).runs;
  expect(run!.result).toBe('r'.repeat(2000));
  expect(run!.diagnostic).toBe('d'.repeat(600));
});

it('reads incomplete and damaged rows', async () => {
  const f = await fixture();
  f.add('1-broken', { applied_config_json: '{broken', execution_state: 'not_started' });
  f.add('2-nameless', { applied_config_json: '{"profile":{"name":7}}' });
  f.add('3-empty', { applied_config_json: 'null', profile: null });
  const { runs } = await f.read();
  expect(runs.map((run) => run.name)).toEqual(['REVIEW', 'REVIEW', 'Unknown']);
  expect(runs[0]).toMatchObject({
    workerId: null,
    model: null,
    executionState: 'not_started',
    issued: false,
    result: null,
    diagnostic: null,
  });
});

it('neither writes to the database nor calls BB', async () => {
  const f = await fixture();
  // States that the run monitor would try to settle or reopen.
  f.add('running', { worker_id: 'worker', execution_state: 'running' });
  f.add('unknown', { worker_id: 'worker-2', execution_state: 'unknown' });
  const changes = () => f.db.prepare('SELECT total_changes() AS n').get();
  const before = { changes: changes(), calls: f.harness.inspection.sdk.calls.length };
  expect((await f.read()).runs).toHaveLength(2);
  expect({ changes: changes(), calls: f.harness.inspection.sdk.calls.length }).toEqual(before);
});

it('switches the map on by default and apart from the other settings', async () => {
  // Stored before the switch existed.
  const host = createFakePluginHost({
    pluginId: 'delegation-router',
    settings: { enabled: true, language: 'ru' },
  });
  try {
    const define = vi.spyOn(host.bb.settings, 'define');
    await registerPlugin(host.bb);
    const settings = define.mock.results[0]!.value as ReturnType<typeof host.bb.settings.define>;
    const set = (patch: unknown) => host.harness.behavior.callRpc('router.set', patch);
    expect(await settings.get()).toEqual({ enabled: true, language: 'ru', activityMap: true });
    await set({ activityMap: false });
    const saved = { enabled: true, language: 'ru', activityMap: false };
    expect(await settings.get()).toEqual(saved);
    await expect(set({ activityMap: true, enabled: false })).rejects.toThrow();
    await expect(set({ activityMap: 'yes' })).rejects.toThrow();
    expect(await settings.get()).toEqual(saved);
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

it('reads the evidence of a turn, also in the form of rc.2', async () => {
  const f = await fixture();
  const evidence = { terminalSeq: 7, updatedAt: 5000 };
  f.add('a', { completion_evidence_json: JSON.stringify(evidence) });
  f.add('b', { completion_evidence_json: JSON.stringify({ ...evidence, outcome: 'failed' }) });
  f.add('c', { completion_evidence_json: '{"outcome":"completed"}' });
  expect((await f.read()).runs.map(({ outcome }) => outcome)).toEqual([
    { status: 'completed', seq: 7, at: 5000 },
    { status: 'failed', seq: 7, at: 5000 },
    null,
  ]);
});
