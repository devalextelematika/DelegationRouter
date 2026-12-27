import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { makePluginAgentConfigurationContext } from '@get-bb/plugin-sdk/testing';
import { catalogueFixture, profile } from './catalogue-fixture.js';

/**
 * What the model sees must not depend on the activity map. The golden file was
 * recorded on rc.6 and re-recorded in rc.9 for new delegation rules. Delete it only for an intended
 * change of the delegation texts: the next run records a new one and fails.
 */
const GOLDEN = 'examples/activity-isolation.golden.json';
type Fixture = Awaited<ReturnType<typeof catalogueFixture>>;
const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.harness.lifecycle.dispose();
});

function stable(value: unknown) {
  const ids = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(value)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => {
        if (!ids.has(id)) ids.set(id, `<id-${ids.size + 1}>`);
        return ids.get(id)!;
      })
      // A hash over random profile ids.
      .replace(/("catalogueRevision":")[0-9a-f]{64}"/g, '$1<hash>"')
      // The Worker title carries the first characters of the task id.
      .replace(/("title":"[A-Z]+ )[0-9a-f-]{12}"/gi, '$1<id>"')
      .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, '<time>'),
  );
}

async function capture(patch?: { activityMap: boolean }, prepare: (f: Fixture) => void = () => {}) {
  const f = await catalogueFixture();
  fixtures.push(f);
  if (patch) await f.harness.behavior.callRpc('router.set', patch);
  prepare(f);
  const created = (await f.harness.behavior.callRpc('profiles.create', profile('REVIEW'))) as any;
  await f.harness.behavior.callRpc('profiles.update', {
    profileId: 'REVIEW',
    expectedRevision: 1,
    profile: created.profile,
    settings: { ...created.settings, enabled: true, projects: { mode: 'all', ids: [] } },
  });
  const context = makePluginAgentConfigurationContext({
    project: { id: 'project' },
    thread: { id: 'manager', parentThreadId: null },
  });
  const configuration = await f.harness.behavior.resolveAgentConfiguration(context);
  const task = { profileId: 'REVIEW', task: 'Review this bounded source', expectedOutput: 'Concise result' };
  const answers = {
    list: await f.call({ action: 'list' }),
    run: await f.call({ action: 'run', ...task }),
    start: await f.call({ action: 'start', ...task, task: 'Another bounded task' }),
  };
  const status = await f.call({ action: 'status', taskId: (answers.start as any).taskId });
  return stable({
    configuration,
    tools: f.harness.registrations.agentTools.map(({ name, description, instructions, presentation, inputSchema }) => ({
      name,
      description,
      instructions,
      presentation,
      inputSchema,
    })),
    spawns: f.harness.inspection.sdk.callsTo('threads.spawn'),
    answers: { ...answers, status },
  });
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

it('keeps every text the model sees identical to the recorded text', async () => {
  const current = await capture();
  if (!existsSync(GOLDEN)) {
    writeFileSync(GOLDEN, JSON.stringify(current, null, 1) + '\n');
    throw new Error('Golden file was missing and has been recorded. Review it and run again.');
  }
  expect(current).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
});
it('repeats the capture byte for byte with the map on and off', async () => {
  const before = digest(await capture());
  expect(digest(await capture({ activityMap: true }))).toBe(before);
  expect(digest(await capture({ activityMap: false }))).toBe(before);
});
it('starts, waits, reports and returns results while the map cannot read the ledger', async () => {
  const before = digest(await capture());
  let broken: Fixture | undefined;
  const during = await capture(undefined, (f) => {
    broken = f;
    const { prepare } = f.db;
    vi.spyOn(f.db, 'prepare').mockImplementation(function (this: typeof f.db, sql: string) {
      // Only the query of the map asks for this column.
      if (sql.includes('created_ms')) throw new Error('damaged');
      return prepare.call(this, sql);
    } as never);
  });
  await expect(
    broken!.harness.behavior.callRpc('activity.runs', { managerId: 'manager' }),
  ).rejects.toThrow('damaged');
  expect(digest(during)).toBe(before);
});

const sources = readdirSync('.').filter((name) => /\.tsx?$/.test(name) && !/(\.test\.tsx?|-fixture\.ts)$/.test(name));
const source = (name: string) => readFileSync(name, 'utf8');
const mapSources = sources.filter((name) => name.startsWith('activity-'));
/** Members used after `owner.`, over all files of the map. */
const members = (owner: RegExp) => [
  ...new Set(mapSources.flatMap((name) => [...source(name).matchAll(owner)].map((match) => match[1]))),
];

it('lets the map only read', () => {
  expect(mapSources).toHaveLength(14);
  expect(members(/\b(?:sdk|client!?)\.((?:\w+\.)*\w+)\(/g).sort()).toEqual([
    'subscribe',
    'threads.events.list',
  ]);
  expect(members(/\brpc\.call\(\s*'([^']+)'/g)).toEqual(['activity.runs']);
  expect(members(/\brpc\.(\w+)/g)).toEqual(['call']);
  for (const name of mapSources)
    expect(source(name), name).not.toMatch(
      /\b(?:fetch|XMLHttpRequest|localStorage|sessionStorage|indexedDB|sendBeacon|dangerouslySetInnerHTML)\b|\b(?:INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE)\s+(?:INTO|TABLE|FROM|INDEX|\w+ SET)\b|\.spawn\(|\.exec\(['"`]/,
    );
});
it('keeps delegation independent of the map', () => {
  const users = sources
    .filter((name) => !mapSources.includes(name))
    .flatMap((name) => [...source(name).matchAll(/from '(\.\/activity-[^']+)'/g)].map((match) => [name, match[1]]));
  // The interface registers the map, the server only answers what was recorded.
  expect(users).toEqual([
    ['app.tsx', './activity-slots.js'],
    ['server.ts', './activity-ledger.js'],
  ]);
  expect(source('server.ts').match(/readManagerRuns/g)).toHaveLength(2);
  expect(source('server.ts').match(/activityMap/g)).toHaveLength(2);
});
