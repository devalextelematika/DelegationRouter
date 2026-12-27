import { afterEach, expect, it, vi } from 'vitest';
import { makeThreadResponse } from '@get-bb/plugin-sdk/testing';
import { catalogueFixture, profile, selected } from './catalogue-fixture.js';
import { createModelFallback, failureReason, RETRY_AFTER } from './model-fallback.js';
import { UnifiedLibrary } from './unified-library.js';
import { CODING_ID } from './vendor-profiles.js';

const spare = { providerId: 'spare-provider', model: 'spare-model', reasoningLevel: 'high' };
const HOUR = 3_600_000;
const fixtures: Awaited<ReturnType<typeof catalogueFixture>>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const f of fixtures.splice(0)) await f.harness.lifecycle.dispose();
});
type Window = { label: string; usedPercent: number; resetsAt: string | null; model?: string };
/** An enabled profile, two providers and adjustable limits. */
async function setup({ fallback = spare as typeof spare | null, consentMode = 'PREAUTHORIZED' } = {}) {
  const f = await catalogueFixture();
  fixtures.push(f);
  const limits: Record<string, Window[]> = {},
    gone = new Set<string>();
  f.harness.sdk.stub('projects.list', async () => [{ id: 'project', name: 'Demo' }] as any);
  f.harness.sdk.stub('system.usageLimits', async ({ providerId }: any) =>
    ({
      [providerId]: {
        status: 'ok', accountEmail: null, planLabel: null,
        windows: limits[providerId] ?? [{ label: 'Weekly', usedPercent: 5, resetsAt: null }],
      },
    }) as any);
  f.harness.sdk.stub('providers.models', async ({ providerId }: any) => {
    const { model, reasoningLevel } = providerId === spare.providerId ? spare : selected;
    return {
      modelLoadError: null,
      providers: [{ id: providerId, available: true }],
      models: gone.has(model) ? [] : [{ model, defaultReasoningEffort: reasoningLevel, supportedReasoningEfforts: [{ reasoningEffort: reasoningLevel }] }],
    } as any;
  });
  let used: any = selected;
  f.harness.sdk.stub('threads.spawn', async ({ providerId, model, reasoningLevel }: any) => {
    used = { providerId, model, reasoningLevel };
    return makeThreadResponse({ id: 'worker' });
  });
  f.harness.sdk.stub('threads.get', async ({ threadId }: any) =>
    makeThreadResponse({
      id: threadId, projectId: 'project', parentThreadId: threadId === 'worker' ? 'manager' : null,
      environmentId: 'env', providerId: used.providerId, status: 'idle', updatedAt: 1,
    }));
  f.harness.sdk.stub('threads.events.list', async ({ types }: any) =>
    (types[0] === 'turn/completed'
      ? [{ type: 'turn/completed', scope: { kind: 'turn', turnId: 'turn' }, seq: 2, data: { status: 'completed' } }]
      : types[0] === 'client/turn/requested'
        ? [{ type: 'client/turn/requested', seq: 1, data: { requestId: 'request', execution: used } }]
        : []) as any);
  const rpc = (method: string, input: unknown) => f.harness.behavior.callRpc(method, input) as Promise<any>;
  const created = await rpc('profiles.create', profile('REVIEW'));
  const { record } = await rpc('profiles.update', {
    profileId: 'REVIEW', expectedRevision: 1, profile: created.profile,
    settings: { ...created.settings, enabled: true, consentMode, projects: { mode: 'all', ids: [] } },
    ...(fallback ? { fallback } : {}),
  });
  let n = 0;
  const run = () => f.call({ action: 'run', profileId: 'REVIEW', task: `Review ${++n}`, expectedOutput: 'Result' });
  const fail = (patch: Record<string, unknown>) =>
    f.harness.behavior.emitThreadEvent('turn.failed', {
      threadId: 'worker', requestId: 'request', turnId: 'turn', errorInfo: null, inputAccepted: true,
      rateLimits: null, attemptNumber: 1, originPluginId: null, ...patch,
    } as any);
  const usageCalls = () => f.harness.inspection.sdk.callsTo('system.usageLimits').length;
  return { ...f, limits, gone, rpc, record, run, fail, usageCalls };
}
const error = (category: string) => ({ category, httpStatusCode: null, providerCode: null });
const blocked = (resetsAtMs: number | null, kind = 'subscription-window') => ({
  kind, status: 'blocked', providerId: 'test-provider', overageReason: null, overageStatus: null, reachedReason: null,
  windows: [{ label: 'Weekly', providerKey: 'weekly', status: 'blocked', resetsAtMs }],
});

it('changes nothing for a profile without a fallback model', async () => {
  const f = await setup({ fallback: null });
  f.limits['test-provider'] = [{ label: 'Weekly', usedPercent: 100, resetsAt: new Date(Date.now() + HOUR).toISOString() }];
  expect((await f.run()).model).toBe('test-model');
  expect(f.usageCalls()).toBe(0);
  expect((await f.rpc('runs.page', { offset: 0, attention: false }))[0].fallback).toBeNull();
  expect((await f.rpc('profiles.list', {})).items.some((item: any) => item.fallback)).toBe(false);
});
it('starts the fallback model while the limit is used up, shows it everywhere and returns to the base model', async () => {
  const f = await setup();
  expect((await f.rpc('profiles.list', {})).items.filter((item: any) => item.fallback)).toMatchObject([
    { profileId: f.record.profile.profileId, fallback: spare },
  ]);
  expect((await f.run()).model).toBe('test-model');
  const reset = Date.now() + HOUR;
  f.limits['test-provider'] = [
    { label: 'Session', usedPercent: 100, resetsAt: new Date(reset).toISOString() },
    { label: 'Weekly', usedPercent: 40, resetsAt: new Date(reset + HOUR).toISOString() },
  ];
  const result = await f.run();
  expect(result).toMatchObject({ status: 'completed', model: 'spare-model', reasoning: 'high' });
  expect(result.modelEvidence).toContain('base test-model unavailable: limit');
  expect(f.harness.inspection.sdk.callsTo('threads.spawn').at(-1)![0]).toMatchObject(spare);
  const used = { model: 'test-model', reason: 'limit' };
  const page = await f.rpc('runs.page', { offset: 0, attention: false });
  expect(page.map((run: any) => run.fallback).filter(Boolean)).toEqual([used]);
  expect((await f.rpc('activity.runs', { managerId: 'manager' })).runs.map((run: any) => run.fallback).filter(Boolean)).toEqual([used]);
  const status = async () => (await f.rpc('profiles.status', null)).find((s: any) => s.profileId === f.record.profile.profileId);
  expect((await status()).fallback).toEqual({ reason: 'limit', until: reset });
  expect(await f.rpc('profiles.fallback', { profileId: 'REVIEW' })).toEqual({ selection: spare, active: { reason: 'limit', until: reset } });
  f.limits['test-provider'] = [{ label: 'Session', usedPercent: 3, resetsAt: new Date(reset).toISOString() }];
  const again = await f.run();
  expect(again.model).toBe('test-model');
  expect(again.modelEvidence).not.toContain('fallback model');
  expect((await status()).fallback).toBeUndefined();
});
it('ignores a used-up window of another model', async () => {
  const f = await setup();
  const resetsAt = new Date(Date.now() + HOUR).toISOString();
  f.limits['test-provider'] = [
    { label: 'Weekly', usedPercent: 10, resetsAt },
    { label: 'Other', usedPercent: 100, resetsAt, model: 'other' },
  ];
  expect((await f.run()).model).toBe('test-model');
});
it('remembers a failed turn until the reset, also after a reload', async () => {
  const f = await setup();
  await f.run();
  const reset = Date.now() + 5 * HOUR,
    base = { ...selected };
  await f.fail({ errorInfo: error('rate-limit'), rateLimits: blocked(reset) });
  expect((await f.run()).model).toBe('spare-model');
  const reloaded = createModelFallback(f.bb, f.db);
  expect(await reloaded.unavailable(base)).toEqual({ reason: 'limit', until: reset });
  vi.useFakeTimers({ toFake: ['Date'], now: reset + 1 });
  expect(await reloaded.unavailable(base)).toBeNull();
  expect((await f.run()).model).toBe('test-model');
});
it('returns before the reset only when fresh limits allow it, and not sooner than half an hour', async () => {
  const f = await setup();
  await f.run();
  const now = Date.now();
  await f.fail({ errorInfo: error('rate-limit'), rateLimits: blocked(now + 24 * HOUR) });
  expect((await f.run()).model).toBe('spare-model');
  vi.useFakeTimers({ toFake: ['Date'], now: now + RETRY_AFTER + 60_000 });
  f.limits['test-provider'] = [{ label: 'Weekly', usedPercent: 100, resetsAt: new Date(now + 24 * HOUR).toISOString() }];
  expect((await f.run()).model).toBe('spare-model');
  delete f.limits['test-provider'];
  expect((await f.run()).model).toBe('test-model');
});
it('switches on a lost connection only after BB gives up repeating the turn', async () => {
  const f = await setup();
  await f.run();
  let kind = 'retry';
  f.harness.sdk.stub('plugins.callRpc', async () => ({ requestId: 'request', decision: { kind } }) as any);
  await f.fail({ errorInfo: error('overloaded') });
  expect((await f.run()).model).toBe('test-model');
  kind = 'decline';
  const before = Date.now();
  await f.fail({ errorInfo: error('overloaded') });
  expect((await f.run()).model).toBe('spare-model');
  const { active } = await f.rpc('profiles.fallback', { profileId: 'REVIEW' });
  expect(active.reason).toBe('failure');
  expect(active.until).toBeGreaterThanOrEqual(before + RETRY_AFTER);
});
it('uses the fallback model when the base model is gone from BB, and keeps the refusal when both are', async () => {
  const f = await setup();
  f.gone.add('test-model');
  expect((await f.call({ action: 'list' })).items[0]).toMatchObject({ modelReady: true, readinessCode: null });
  expect((await f.run()).model).toBe('spare-model');
  expect((await f.rpc('runs.page', { offset: 0, attention: false }))[0].fallback.reason).toBe('missing');
  f.gone.add('spare-model');
  expect((await f.call({ action: 'list' })).items[0]).toMatchObject({ modelReady: false, readinessCode: 'worker_selection_invalid' });
  expect((await f.run()).error.code).toBe('worker_selection_invalid');
});
it('starts the base model as before when neither model has a free limit', async () => {
  const f = await setup();
  const full = [{ label: 'Weekly', usedPercent: 100, resetsAt: null }];
  Object.assign(f.limits, { 'test-provider': full, 'spare-provider': full });
  expect((await f.rpc('profiles.fallback', { profileId: 'REVIEW' })).active).toBeNull();
  expect((await f.rpc('profiles.status', null)).some((status: any) => status.fallback)).toBe(false);
  expect((await f.run()).model).toBe('test-model');
});
it('works on the base model when BB cannot tell the limits', async () => {
  const f = await setup();
  f.harness.sdk.stub('system.usageLimits', async () => { throw new Error('offline'); });
  expect((await f.run()).model).toBe('test-model');
});
it('tells failures of the model from failures of the task', () => {
  const reason = (category: string | null, rateLimits: any = null) =>
    failureReason({ errorInfo: category === null ? null : (error(category) as any), rateLimits });
  expect(reason('rate-limit')).toBe('limit');
  expect(reason(null, blocked(null))).toBe('limit');
  expect(reason('rate-limit', blocked(null, 'credits'))).toBe('credits');
  expect(reason('billing')).toBe('credits');
  expect(reason('unauthorized')).toBe('login');
  expect(reason('connection-failed')).toBe('failure');
  for (const category of ['bad-request', 'context-window-exceeded', 'policy', 'max-turns', 'sandbox', 'unknown', null])
    expect(reason(category)).toBeNull();
});
it('shows both models before a launch that needs permission', async () => {
  const f = await setup({ consentMode: 'EXPLICIT_REQUIRED' });
  f.limits['test-provider'] = [{ label: 'Weekly', usedPercent: 100, resetsAt: null }];
  const launch = f.run();
  await vi.waitFor(() => expect(f.harness.inspection.pendingInteractions).toHaveLength(1));
  const [request] = f.harness.inspection.pendingInteractions;
  expect(request!.payload).toMatchObject({ model: 'spare-model', baseModel: 'test-model', fallbackReason: 'limit' });
  f.harness.behavior.submitInteraction(request!.id, true);
  expect((await launch).model).toBe('spare-model');
});
it('keeps the fallback model with the profile and takes the starting model from another provider', async () => {
  const f = await setup();
  const library = new UnifiedLibrary(f.db, null, new Map()),
    id = f.record.profile.profileId;
  // An update that says nothing about the fallback model keeps it, and a refused one writes nothing.
  await f.rpc('profiles.update', { profileId: id, expectedRevision: 2, profile: f.record.profile, settings: f.record.settings });
  await expect(
    f.rpc('profiles.update', { profileId: id, expectedRevision: 2, profile: f.record.profile, settings: f.record.settings, fallback: null }),
  ).rejects.toThrow('revision_conflict');
  expect(library.fallbackModel(id)).toEqual(spare);
  expect(library.fallbackModel(library.cloneProfile(id, 3).profile.profileId)).toEqual(spare);
  expect(JSON.stringify(library.export(id))).not.toContain('spare-model');
  await f.rpc('profiles.update', { profileId: id, expectedRevision: 3, profile: f.record.profile, settings: f.record.settings, fallback: null });
  expect(library.fallbackModel(id)).toBeNull();
  const coder = library.get(CODING_ID);
  await f.rpc('profiles.update', { profileId: CODING_ID, expectedRevision: coder.revision, profile: coder.profile, settings: coder.settings, fallback: spare });
  library.deleteProfile(CODING_ID, coder.revision + 1);
  library.restore(CODING_ID, coder.revision + 2);
  expect(library.fallbackModel(CODING_ID)).toBeNull();
  f.harness.sdk.stub('providers.list', async () => [selected, spare].map(({ providerId }) => ({ id: providerId, available: true })) as any);
  expect((await f.rpc('profiles.modelSeed', {})).model).toBe('test-model');
  expect((await f.rpc('profiles.modelSeed', { avoidProvider: 'test-provider' })).model).toBe('spare-model');
  expect((await f.rpc('profiles.modelSeed', { avoidProvider: 'spare-provider' })).model).toBe('test-model');
});

/** The Worker chat after a failed turn: its requests, newest first, and what BB says about the thread. */
function failedChat(f: Awaited<ReturnType<typeof setup>>, requests: [string, string][], thread: Record<string, unknown> = {}) {
  f.harness.sdk.stub('threads.get', async ({ threadId }: any) =>
    makeThreadResponse({ id: threadId, projectId: 'project', environmentId: 'env', providerId: 'test-provider', status: 'error', ...thread } as any));
  f.harness.sdk.stub('threads.events.list', async () =>
    requests.map(([requestId, model], i) => ({ type: 'client/turn/requested', seq: 9 - i, data: { requestId, execution: { ...selected, model } } })) as any);
}
it('blames the model the failed turn ran on, also for a late event, and nobody without proof', async () => {
  const f = await setup();
  await f.run();
  const memory = createModelFallback(f.bb, f.db),
    other = { ...selected, model: 'other' };
  const known = async () => [await memory.unavailable({ ...selected }), await memory.unavailable(other)].map((outage) => outage?.reason ?? null);
  const limit = (requestId: string) => f.fail({ requestId, errorInfo: error('rate-limit'), rateLimits: blocked(Date.now() + HOUR) });
  failedChat(f, [['b', 'other'], ['a', 'test-model']]);
  await limit('gone');
  expect(await known()).toEqual([null, null]);
  await limit('b');
  expect(await known()).toEqual([null, 'limit']);
  await limit('a');
  expect(await known()).toEqual(['limit', 'limit']);
});
it('records nothing when the chat has moved to another provider', async () => {
  const f = await setup();
  await f.run();
  failedChat(f, [['request', 'test-model']], { providerId: 'elsewhere' });
  await f.fail({ errorInfo: error('billing') });
  expect(await createModelFallback(f.bb, f.db).unavailable({ ...selected })).toBeNull();
});
it('asks again when the decision about repeating could not be read', async () => {
  const f = await setup();
  await f.run();
  let asked = 0;
  f.harness.sdk.stub('plugins.callRpc', async () => {
    if (++asked === 1) throw new Error('timeout');
    return { requestId: asked === 2 ? 'earlier' : 'request', decision: { kind: 'retry' } } as any;
  });
  await f.fail({ errorInfo: error('overloaded') });
  expect(asked).toBe(3);
  expect((await f.run()).model).toBe('test-model');
});
it.each([
  ['a repeat is queued', { failedTurn: { inputAccepted: true, retryQueued: true, turnRequestId: 'request' } }, null],
  ['the thread works again', { status: 'active' }, null],
  ['the failure is final', {}, 'failure'],
])('without any decision looks at the thread: %s', async (_name, thread, reason) => {
  const f = await setup();
  await f.run();
  failedChat(f, [['request', 'test-model']], thread);
  f.harness.sdk.stub('plugins.callRpc', async () => { throw new Error('no such plugin'); });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const failed = f.fail({ errorInfo: error('overloaded') });
  await vi.advanceTimersByTimeAsync(61_000);
  await failed;
  expect((await createModelFallback(f.bb, f.db).unavailable({ ...selected }))?.reason ?? null).toBe(reason);
});
it.each(['settings', 'catalogue', 'missing'])('names the exact reason of a launch on the fallback model: %s', async (reason) => {
  const f = await setup();
  f.harness.sdk.stub('providers.models', async ({ providerId }: any) => {
    const base = providerId !== spare.providerId;
    if (base && reason === 'catalogue') throw new Error('network');
    return {
      modelLoadError: null,
      providers: [{ id: providerId, available: !(base && reason === 'missing') }],
      models: [{ model: base ? 'test-model' : 'spare-model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }],
    } as any;
  });
  const result = await f.run();
  expect(result.model).toBe('spare-model');
  expect(result.modelEvidence).toContain(`base test-model unavailable: ${reason}`);
  expect((await f.rpc('runs.page', { offset: 0, attention: false }))[0].fallback).toEqual({ model: 'test-model', reason });
});
