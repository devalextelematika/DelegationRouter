// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup } from '@testing-library/react';
import { createElement, useSyncExternalStore } from 'react';
import { renderSlot, type RenderSlotOptions } from '@get-bb/plugin-sdk/testing/app';
import { createEventReader, verifiedSilences, type EventsClient } from './activity-events.js';
import {
  activityRun,
  at,
  item,
  launch,
  liveThread,
  notice,
  request,
  threadEvents,
  turn,
  wait,
  type Draft,
} from './activity-fixture.js';
import { STATE_EVENTS } from './activity-model.js';
import { useActivityEnabled, useActivityMap } from './activity-source.js';
import type { ActivityEvent, ActivityRun, LiveThread } from './activity-types.js';

type Signal = Parameters<Parameters<NonNullable<EventsClient['subscribe']>>[0]['callback']>[0];
type SidebarState = { status: string; threads: unknown[] };

const sidebar = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const store = {
    state: { status: 'ready', threads: [] } as { status: string; threads: unknown[] },
    set(state: { status: string; threads: unknown[] }) {
      store.state = state;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
});
// The test SDK cannot change its thread list after the first render.
vi.mock('@get-bb/plugin-sdk/app', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  experimental_useSidebarThreads: () => useSyncExternalStore(sidebar.subscribe, () => sidebar.state),
}));

/** Stored BB events with the paging rules of `threads.events.list`. */
function fakeBb(threads: Record<string, Draft[]> = {}) {
  const events: Record<string, ActivityEvent[]> = {};
  for (const [id, drafts] of Object.entries(threads)) events[id] = threadEvents(id, drafts);
  const calls: Record<string, any>[] = [];
  const failing = new Set<string>();
  const callbacks = new Map<string, Set<(event: Signal) => void>>();
  const bb = {
    events,
    calls,
    failing,
    callbacks,
    active: 0,
    peak: 0,
    /** Answers wait for it. */
    gate: Promise.resolve(),
    add(id: string, drafts: Draft[]) {
      const known = (events[id] ??= []);
      const seq = known.at(-1)?.seq ?? 0;
      known.push(...threadEvents(id, drafts).map((event) => ({ ...event, seq: seq + event.seq })));
    },
    signal(id: string, change: 'events-appended' | 'history-rewritten', eventTypes?: string[]) {
      const event = { type: 'changed', entity: 'thread', id, changes: [change], metadata: { eventTypes } };
      callbacks.get(id)?.forEach((callback) => callback(event as unknown as Signal));
    },
    of: (id: string, type = 'client/turn/requested') =>
      calls.filter((call) => call.threadId === id && call.types.includes(type)),
    list: async (args: any) => {
      calls.push(args);
      if (args.limit > 100) throw new Error('limit is too large');
      bb.active += 1;
      bb.peak = Math.max(bb.peak, bb.active);
      const page = (events[args.threadId] ?? [])
        .filter(
          ({ seq, type }) =>
            args.types.includes(type) && seq > (args.afterSeq ?? 0) && seq < (args.beforeSeq ?? Infinity),
        )
        .slice(0, args.limit);
      try {
        await bb.gate;
        if (failing.has(args.threadId)) throw new Error('unreadable');
        return page as any;
      } finally {
        bb.active -= 1;
      }
    },
    subscribe: ({ threadId, callback }: any) => {
      const known = callbacks.get(threadId) ?? new Set();
      callbacks.set(threadId, known.add(callback));
      return () => known.delete(callback);
    },
  };
  const client = { threads: { events: { list: bb.list } }, subscribe: bb.subscribe };
  return Object.assign(bb, { client: client as unknown as EventsClient });
}

/** React runs its effects after every step, so a long time takes many steps. */
async function pass(ms = 0) {
  for (let left = ms; left >= 0; left -= 1000)
    await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 1000)));
}
const seqs = (events: readonly ActivityEvent[]) => events.map(({ seq }) => seq);
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ now: at(0) });
  sidebar.set({ status: 'ready', threads: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('event reader', () => {
  it('reads 250 events in three pages without gaps or repeats', async () => {
    const drafts = Array.from({ length: 250 }, (_, index) => request(index / 100, `message ${index}`));
    const bb = fakeBb({ w: drafts });
    const reader = createEventReader();
    reader.watch(bb.client, 'w', true);
    await pass();
    expect(seqs(reader.view('w')!.history.events)).toEqual(drafts.map((_, index) => index + 1));
    expect(bb.calls.map(({ afterSeq, limit }) => [afterSeq, limit])).toEqual([
      [undefined, 100],
      [100, 100],
      [200, 100],
    ]);
    expect(bb.calls.every(({ types }) => types.join() === STATE_EVENTS.join())).toBe(true);
  });

  it('stops after 20 pages and reports the missing rest', async () => {
    const bb = fakeBb({ w: Array.from({ length: 2100 }, (_, index) => request(index / 100, 'x')) });
    const reader = createEventReader();
    reader.watch(bb.client, 'w', false);
    await pass();
    expect(bb.calls).toHaveLength(20);
    expect(reader.view('w')).toMatchObject({ truncated: true, failed: false });
  });

  it('reads only new events after a relevant signal, at most once per second', async () => {
    const bb = fakeBb({ w: [launch(-1), ...turn('a', -0.5, null)] });
    const reader = createEventReader();
    reader.report('w', 'active', true);
    reader.watch(bb.client, 'w', true);
    await pass(2000);
    expect(bb.calls).toHaveLength(1);

    bb.signal('w', 'events-appended', ['item/agentMessage/delta', 'item/completed', 'item/started']);
    await pass(5000);
    expect(bb.calls).toHaveLength(1);

    bb.add('w', [request(0.1, 'more')]);
    bb.signal('w', 'events-appended', ['client/turn/requested']);
    await pass();
    expect(bb.calls).toHaveLength(2);
    expect(bb.calls[1].afterSeq).toBe(2);
    expect(seqs(reader.view('w')!.history.events)).toEqual([1, 2, 3]);

    for (let index = 0; index < 5; index += 1) bb.signal('w', 'events-appended');
    await pass(999);
    expect(bb.calls).toHaveLength(2);
    await pass(1);
    expect(bb.calls).toHaveLength(3);
    await pass(5000);
    expect(bb.calls).toHaveLength(3);
  });

  it('drops a rewritten history; a read that started before cannot write back', async () => {
    const bb = fakeBb({ w: [launch(-3), ...turn('a', -2, -1)] });
    const reader = createEventReader();
    reader.watch(bb.client, 'w', true);
    await pass(2000);
    let open!: () => void;
    bb.gate = new Promise((resolve) => (open = resolve));
    bb.signal('w', 'events-appended');
    bb.add('w', [request(0, 'removed later')]);
    bb.signal('w', 'events-appended');
    await pass(1000);
    bb.events.w = threadEvents('w', [launch(-3, 'Other task')]).map((event) => ({ ...event, seq: 9 }));
    bb.signal('w', 'history-rewritten');
    open();
    await pass(2000);
    expect(seqs(reader.view('w')!.history.events)).toEqual([9]);
    expect(bb.calls.at(-1)!.afterSeq).toBeUndefined();
  });

  it('notices a rewrite that happened while nobody watched, and otherwise keeps the cache', async () => {
    const bb = fakeBb({ w: [launch(-3), ...turn('a', -2, -1)] });
    const reader = createEventReader();
    reader.watch(bb.client, 'w', true)();
    await pass(2000);
    reader.watch(bb.client, 'w', true)();
    const release = reader.watch(bb.client, 'w', true);
    await pass(2000);
    expect(seqs(reader.view('w')!.history.events)).toEqual([1, 2, 3]);
    release();
    await pass(2000);

    const before = bb.calls.length;
    const keep = reader.watch(bb.client, 'w', true);
    await pass(2000);
    expect(bb.calls.slice(before).map(({ afterSeq }) => afterSeq)).toEqual([2]);
    keep();
    await pass(2000);

    const [edited] = threadEvents('w', [request(0, 'edited')]);
    bb.events.w = [bb.events.w[0], { ...edited, seq: 7 }];
    reader.watch(bb.client, 'w', true);
    await pass(2000);
    expect(seqs(reader.view('w')!.history.events)).toEqual([1, 7]);
  });

  it('reads four threads at once over all maps, cancels on release and asks nothing afterwards', async () => {
    const ids = Array.from({ length: 9 }, (_, index) => `w${index}`);
    const bb = fakeBb(Object.fromEntries(ids.map((id) => [id, [launch(-1)]])));
    let open!: () => void;
    bb.gate = new Promise((resolve) => (open = resolve));
    const reader = createEventReader();
    const releases = [ids.slice(0, 6), ids.slice(3)].flatMap((map) =>
      map.map((id) => reader.watch(bb.client, id, true)),
    );
    await pass(3000);
    expect(bb.calls.map(({ threadId }) => threadId)).toEqual(['w0', 'w1', 'w2', 'w3']);
    releases.forEach((release) => release());
    await pass();
    expect(bb.calls.every(({ signal }) => signal.aborted)).toBe(true);
    open();
    bb.signal('w0', 'events-appended');
    await pass(60_000);
    expect(bb.calls).toHaveLength(4);
    expect(ids.map((id) => reader.view(id))).toEqual(ids.map(() => null));

    ids.forEach((id) => reader.watch(bb.client, id, true));
    await pass(3000);
    expect(bb.peak).toBe(4);
    expect(ids.every((id) => reader.view(id)?.history.events.length === 1)).toBe(true);
  });

  it('keeps a thread watched when its map only changes the list of threads', async () => {
    const bb = fakeBb({ w: [launch(-1)] });
    const reader = createEventReader();
    const release = reader.watch(bb.client, 'w', true);
    await pass(2000);
    release();
    reader.watch(bb.client, 'w', true);
    await pass(5000);
    expect(bb.calls).toHaveLength(1);
    expect(bb.callbacks.get('w')!.size).toBe(1);
  });

  it.each([
    ['missing', undefined],
    [
      'refused',
      () => {
        throw new Error('not here');
      },
    ],
  ])('polls threads when the subscription is %s', async (_name, subscribe) => {
    const bb = fakeBb({ w: [launch(-1)], signalled: [launch(-1)] });
    const reader = createEventReader();
    reader.watch({ ...bb.client, subscribe } as EventsClient, 'w', true);
    reader.watch(bb.client, 'signalled', true);
    await pass(2000);
    bb.add('w', turn('a', 0, null));
    reader.poll(['w', 'signalled']);
    await pass();
    expect(seqs(reader.view('w')!.history.events)).toEqual([1, 2]);
    expect(bb.of('signalled')).toHaveLength(1);
    bb.add('w', [request(0.1, 'x')]);
    reader.report('w', 'idle', false);
    reader.report('w', 'active', true);
    await pass(2000);
    expect(seqs(reader.view('w')!.history.events)).toEqual([1, 2, 3]);
  });

  it('keeps the known events of a thread that cannot be read', async () => {
    const bb = fakeBb({ w: [launch(-1)] });
    const reader = createEventReader();
    reader.watch(bb.client, 'w', true);
    await pass(2000);
    bb.failing.add('w');
    bb.signal('w', 'events-appended');
    await pass();
    expect(reader.view('w')).toMatchObject({ failed: true, history: { events: [{ seq: 1 }] } });
    bb.failing.clear();
    reader.refresh(['w']);
    await pass(2000);
    expect(reader.view('w')!.failed).toBe(false);
  });
});

describe('silences', () => {
  const silences = (reader: ReturnType<typeof createEventReader>, running = true) =>
    verifiedSilences(reader.view('w')!.history, Date.now(), running).map((span) =>
      span.map((time) => Math.round((time - at(0)) / 6000) / 10),
    );

  it('never reads actions of short turns', async () => {
    const bb = fakeBb({ w: [launch(-9), ...turn('a', -8, -4), item(-6)] });
    const reader = createEventReader();
    reader.watch(bb.client, 'w', true);
    await pass(2000);
    expect(bb.of('w', 'item/started')).toEqual([]);
  });

  it('never searches the Manager thread', async () => {
    const bb = fakeBb({ m: [request(-60, 'x'), ...turn('a', -60, -1)] });
    const reader = createEventReader();
    reader.watch(bb.client, 'm', false);
    await pass(2000);
    reader.checkGaps(['m']);
    await pass(2000);
    expect(bb.calls).toHaveLength(1);
  });

  it('checks a gap between starts for other events and keeps no payload', async () => {
    const drafts = [
      launch(-61),
      ...turn('a', -60, -1),
      ...[-58, -54, -46, -36, -35, -32, -28, -24, -20, -16, -12, -8, -4].map((minute) => item(minute)),
      // Splits the gap from -46 to -36 into two short ones.
      item(-41, 'item/completed'),
    ];
    const bb = fakeBb({ w: drafts });
    const reader = createEventReader();
    reader.watch(bb.client, 'w', true);
    await pass(2000);
    expect(silences(reader, false)).toEqual([[-54, -46]]);
    const checks = bb.of('w', 'item/completed');
    expect(checks.map(({ afterSeq, beforeSeq }) => [afterSeq, beforeSeq])).toEqual([
      [4, 5],
      [5, 7],
    ]);
    for (const { types } of checks) expect(types.join()).not.toMatch(/delta|progress/i);
    const items = reader.view('w')!.history.events.filter(({ type }) => type.startsWith('item/'));
    expect(items).toHaveLength(14);
    for (const { data } of items) expect(data).toEqual({});

    const before = bb.of('w', 'item/completed').length;
    bb.signal('w', 'events-appended');
    await pass(2000);
    expect(bb.of('w', 'item/completed')).toHaveLength(before);
  });

  it('lets an open silence grow and ends it with the next event at once', async () => {
    const bb = fakeBb({ w: [launch(-1), ...turn('a', 0, null)] });
    const reader = createEventReader();
    reader.report('w', 'active', true);
    reader.watch(bb.client, 'w', true);
    await pass(6 * MINUTE);
    // Not claimed until it is checked.
    expect(silences(reader)).toEqual([]);
    reader.checkGaps(['w']);
    await pass();
    expect(silences(reader)).toEqual([[0, 6]]);

    await pass(3 * MINUTE);
    expect(silences(reader)).toEqual([[0, 9]]);
    reader.checkGaps(['w']);
    await pass(2000);
    expect(silences(reader)).toEqual([[0, 9]]);

    bb.add('w', [item(9, 'item/completed')]);
    bb.signal('w', 'events-appended', ['item/completed']);
    await pass(2000);
    // The span before the event is closed, checked and stays; nothing is open.
    expect(silences(reader)).toEqual([[0, 9]]);
    await pass(2 * MINUTE);
    expect(silences(reader)).toEqual([[0, 9]]);
  });

  it('reads the actions of a busy Worker once a minute, not with every signal', async () => {
    const starts = [-9, -6, -3].map((minute) => item(minute));
    const bb = fakeBb({ w: [launch(-21), ...turn('a', -20, null), ...starts] });
    const reader = createEventReader();
    reader.report('w', 'active', true);
    reader.watch(bb.client, 'w', true);
    await pass(2000);
    const before = bb.calls.length;
    for (let second = 0; second < 20; second += 2) {
      bb.add('w', [item(0.1 + second / 60)]);
      bb.signal('w', 'events-appended', ['item/started']);
      await pass(2000);
    }
    expect(bb.calls).toHaveLength(before);
    reader.checkGaps(['w']);
    await pass(2000);
    expect(reader.view('w')!.history.events.at(-1)!.createdAt).toBe(at(0.1 + 18 / 60));
    expect(bb.calls.length - before).toBeLessThanOrEqual(2);
  });

  it('does not take unread completions for a silence', async () => {
    const starts = [-16, -12, -8, -4].map((minute) => item(minute));
    const bb = fakeBb({ w: [launch(-21), ...turn('a', -20, null), ...starts] });
    const reader = createEventReader();
    reader.report('w', 'active', true);
    reader.watch(bb.client, 'w', true);
    await pass(2000);
    bb.add('w', [item(-1, 'item/completed')]);
    await pass(3 * MINUTE);
    expect(silences(reader)).toEqual([]);
    reader.checkGaps(['w']);
    await pass(2000);
    expect(silences(reader)).toEqual([]);
  });
});

describe('tool answers', () => {
  const answer = (minute: number, result: unknown, tool = 'mcp__bb__delegate_agent'): Draft => ({
    ...item(minute, 'item/completed'),
    data: { item: { type: 'toolCall', id: `call-${minute}`, tool, result } },
  });
  const outcome = (status: string, workerThreadId = 'w') => JSON.stringify({ status, workerThreadId });
  const search = { runId: 'r', workerId: 'w', endedAt: at(-5), noticedAt: null };
  const answersRead = (bb: ReturnType<typeof fakeBb>) => bb.of('m', 'item/completed').length;

  it('finds the first final answer after the turn and searches once', async () => {
    const bb = fakeBb({
      m: [
        request(-30, 'x'),
        ...turn('a', -30, -1),
        answer(-6, outcome('completed')),
        answer(-4, 'w is not JSON'),
        answer(-3.9, outcome('pending')),
        answer(-3.8, outcome('completed', 'other')),
        answer(-3.7, { status: 'completed', workerThreadId: 'w' }),
        answer(-3.6, outcome('completed'), 'read_thread'),
        answer(-3, outcome('completed'), 'delegate_research'),
      ],
    });
    const reader = createEventReader();
    reader.watch(bb.client, 'm', false);
    reader.findAnswers('m', [search]);
    await pass(2000);
    expect(reader.view('m')!.history.deliveries).toEqual({ r: [at(-3)] });
    expect(answersRead(bb)).toBe(1);
    reader.findAnswers('m', [search]);
    reader.refresh(['m']);
    await pass(2000);
    expect(answersRead(bb)).toBe(1);
  });

  it('looks no further than the first notice', async () => {
    const read = async (noticedAt: number) => {
      const bb = fakeBb({
        m: [
          ...turn('a', -30, -1),
          answer(-4, outcome('completed')),
          notice(-3, [{ threadId: 'w', status: 'completed' }]),
          notice(-4.5, [{ threadId: 'other', status: 'completed' }]),
        ],
      });
      const reader = createEventReader();
      reader.watch(bb.client, 'm', false);
      reader.findAnswers('m', [{ ...search, noticedAt }]);
      await pass(2000);
      return reader.view('m')!.history.deliveries;
    };
    expect(await read(at(-3))).toEqual({ r: [at(-4)] });
    expect(await read(at(-4.5))).toEqual({});
  });

  it('goes on with an early search although the Manager got another message', async () => {
    const bb = fakeBb({ m: [...turn('a', -30, null), request(-4, 'x')] });
    const reader = createEventReader();
    reader.watch(bb.client, 'm', false);
    reader.findAnswers('m', [search]);
    await pass(2000);
    bb.add('m', [answer(0.05, outcome('completed')), turn('a', -30, 0.1)[1]]);
    bb.signal('m', 'events-appended', ['turn/completed']);
    await pass(2000);
    expect(reader.view('m')!.history.deliveries).toEqual({ r: [at(0.05)] });
  });

  it('keeps the delivery of the first turn when a later one is delivered too', async () => {
    const bb = fakeBb({ m: [...turn('a', -30, -1), answer(-4, outcome('completed')), answer(-2, outcome('completed'))] });
    const reader = createEventReader();
    reader.watch(bb.client, 'm', false);
    reader.findAnswers('m', [search]);
    await pass(2000);
    reader.findAnswers('m', [{ ...search, endedAt: at(-3) }]);
    await pass(2000);
    expect(reader.view('m')!.history.deliveries).toEqual({ r: [at(-4), at(-2)] });
  });

  it('gives up after two pages', async () => {
    const calls = Array.from({ length: 250 }, (_, index) => answer(-4 + index / 100, 'x'));
    const bb = fakeBb({ m: [...turn('a', -30, -1), ...calls] });
    const reader = createEventReader();
    reader.watch(bb.client, 'm', false);
    reader.findAnswers('m', [search]);
    await pass(2000);
    reader.findAnswers('m', [search]);
    await pass(2000);
    expect(answersRead(bb)).toBe(2);
    expect(reader.view('m')!.history.deliveries).toEqual({});
  });

  it('repeats a search that came before BB stored the answer', async () => {
    const bb = fakeBb({ m: turn('a', -30, null) });
    const reader = createEventReader();
    reader.watch(bb.client, 'm', false);
    reader.findAnswers('m', [search]);
    await pass(2000);
    bb.add('m', [answer(0, outcome('completed')), turn('a', -30, 0.1)[1]]);
    bb.signal('m', 'events-appended', ['turn/completed']);
    await pass(2000);
    expect(reader.view('m')!.history.deliveries).toEqual({ r: [at(0)] });
  });
});

/** Every test has its own Manager: the cache lives as long as the page. */
let count = 0;

function scene(runs: ActivityRun[] = [], drafts: Record<string, Draft[]> = {}) {
  const managerId = `manager-${(count += 1)}`;
  const own = runs.map((run) => ({ ...run, workerId: run.workerId && `${managerId}-${run.workerId}` }));
  const bb = fakeBb(
    Object.fromEntries(
      Object.entries(drafts).map(([id, list]) => [id === 'm' ? managerId : `${managerId}-${id}`, list]),
    ),
  );
  const answers: { runs: ActivityRun[]; truncated: boolean } = { runs: own, truncated: false };
  return { managerId, bb, answers, id: (worker: string) => `${managerId}-${worker}` };
}
type Scene = ReturnType<typeof scene>;

const child = ({ managerId, id }: Scene, worker: string, patch: Partial<LiveThread> = {}) => ({
  ...liveThread(id(worker), patch),
  parentThreadId: managerId,
  originPluginId: 'delegation-router',
});
const children = (threads: unknown[], status = 'ready'): Promise<unknown> =>
  act(async () => sidebar.set({ status, threads } as SidebarState));

type ProbeProps = { managerId: string; visible?: boolean; moment?: number | null };
type Source = ReturnType<typeof useActivityMap>;

function mount(
  { managerId, bb, answers }: Scene,
  props: Partial<ProbeProps> = {},
  options: RenderSlotOptions = {},
) {
  const seen: Source[] = [];
  function Map({ managerId, visible = true, moment = null }: ProbeProps) {
    seen.push(useActivityMap({ managerId, projectId: 'project', visible, moment }));
    return null;
  }
  const Probe = (probe: ProbeProps) => (useActivityEnabled() ? createElement(Map, probe) : null);
  const slot = renderSlot({ component: Probe }, { managerId, ...props }, {
    settings: { activityMap: true },
    rpc: { 'activity.runs': async () => answers },
    sdk: { threads: { events: { list: bb.list } }, subscribe: bb.subscribe },
    ...options,
  } as RenderSlotOptions);
  return {
    slot,
    seen,
    last: () => seen.at(-1)!,
    rpcs: () => slot.inspection.rpcCalls.length,
    update: (next: Partial<ProbeProps>) =>
      act(async () => slot.lifecycle.rerender(createElement(Probe, { managerId, ...props, ...next }))),
  };
}

describe('activity map source', () => {
  const working = () =>
    scene(
      [
        activityRun('a', { workerId: 'a' }),
        activityRun('b', { workerId: 'b', executionState: 'finished' }),
      ],
      {
        m: [request(-3, 'x'), ...turn('m', -3, null)],
        a: [launch(-2), ...turn('a', -2, null)],
        b: [launch(-2), ...turn('b', -2, -1)],
      },
    );

  it('joins runs, live threads and events through read-only calls', async () => {
    const own = working();
    sidebar.set({
      status: 'ready',
      threads: [
        child(own, 'a'),
        child(own, 'b', { status: 'idle' }),
        { ...child(own, 'foreign'), parentThreadId: 'someone else' },
        { ...child(own, 'manual'), originPluginId: null },
      ],
    });
    const probe = mount(own);
    expect(probe.last().status).toBe('loading');
    await pass(2000);
    const { status, present, map, incomplete } = probe.last();
    expect({ status, incomplete }).toEqual({ status: 'ready', incomplete: false });
    expect(map).toBe(present);
    expect(present.lanes.map(({ state }) => state)).toEqual(['run', 'done']);
    expect(present.lanes[1].intervals).toMatchObject([{ from: at(-2), to: at(-1) }]);
    expect(new Set(own.bb.calls.map(({ threadId }) => threadId))).toEqual(
      new Set([own.managerId, own.id('a'), own.id('b')]),
    );
    expect(new Set(probe.slot.inspection.sdkCalls.map(({ method }) => method))).toEqual(
      new Set(['threads.events.list', 'subscribe']),
    );
    // Foreign children have no record here and must not cause repeated reading.
    await pass(20_000);
    const rpcs = probe.slot.inspection.rpcCalls.map(({ method }) => method);
    expect(rpcs).toEqual(['activity.runs', 'activity.runs']);
  });

  it.each([
    ['turned off', { settings: { activityMap: false } }, {}],
    ['without settings', { settings: undefined }, {}],
    ['hidden', {}, { visible: false }],
  ])('reads nothing while %s', async (_name, options, props) => {
    const own = working();
    sidebar.set({ status: 'ready', threads: [child(own, 'a')] });
    const probe = mount(own, props, options);
    await pass(5 * MINUTE);
    expect(probe.rpcs()).toBe(0);
    expect(probe.slot.inspection.sdkCalls).toEqual([]);
  });

  it('stops reading when it is hidden or closed and continues when it is shown', async () => {
    const own = working();
    sidebar.set({ status: 'ready', threads: [child(own, 'a')] });
    const probe = mount(own);
    await pass(2000);
    await probe.update({ visible: false });
    const [calls, rpcs] = [own.bb.calls.length, probe.rpcs()];
    own.bb.add(own.id('a'), [turn('a', -2, 0.5)[1]]);
    own.bb.signal(own.id('a'), 'events-appended');
    await children([child(own, 'a', { status: 'idle' })]);
    await pass(5 * MINUTE);
    expect([own.bb.calls.length, probe.rpcs()]).toEqual([calls, rpcs]);
    expect(probe.last().present.lanes[0].intervals.at(-1)!.open).toBe(false);

    await probe.update({ visible: true });
    await pass(2000);
    expect(probe.last().present.lanes[0].intervals).toMatchObject([{ from: at(-2), to: at(0.5) }]);
    probe.slot.lifecycle.unmount();
    await pass();
    const after = own.bb.calls.length;
    await pass(5 * MINUTE);
    expect(own.bb.calls).toHaveLength(after);
    expect([...own.bb.callbacks.values()].every((callbacks) => callbacks.size === 0)).toBe(true);
  });

  it('shares the cache between two maps of one chat', async () => {
    const own = working();
    mount(own);
    mount(own);
    await pass(2000);
    expect(own.bb.calls).toHaveLength(3);
  });

  it('reads runs again after a change of the Workers, not of their other fields', async () => {
    const own = scene([activityRun('a', { workerId: 'a' })]);
    sidebar.set({ status: 'ready', threads: [child(own, 'a')] });
    const probe = mount(own);
    await pass(2000);
    const before = probe.rpcs();
    await children([child(own, 'a')]);
    await children([child(own, 'a', { hasPendingInteraction: true })]);
    await pass(2000);
    expect(probe.rpcs()).toBe(before);
    expect(probe.last().present.lanes[0]).toMatchObject({ state: 'wait', reason: 'approval' });
    own.answers.runs = [{ ...own.answers.runs[0], executionState: 'finished' }];
    await children([child(own, 'a', { status: 'idle' })]);
    await pass(20_000);
    expect(probe.rpcs()).toBe(before + 1);
  });

  it('looks for the record of a new Worker three more times, 3 seconds apart', async () => {
    const own = scene();
    sidebar.set({ status: 'ready', threads: [child(own, 'a')] });
    const probe = mount(own);
    await pass(2900);
    expect(probe.rpcs()).toBe(1);
    await pass(200);
    expect(probe.rpcs()).toBe(2);
    await pass(60_000);
    expect(probe.rpcs()).toBe(4);
  });

  it('never replaces a newer answer with an older one', async () => {
    const own = scene();
    const pending: ((answer: Scene['answers']) => void)[] = [];
    const rpc = { 'activity.runs': () => new Promise((resolve) => pending.push(resolve)) };
    const probe = mount(own, {}, { rpc } as RenderSlotOptions);
    await pass();
    sidebar.set({ status: 'ready', threads: [child(own, 'a')] });
    await pass();
    expect(pending).toHaveLength(2);
    pending[1]({ runs: [activityRun('new', { workerId: own.id('a') })], truncated: false });
    await pass();
    pending[0]({ runs: [activityRun('old', { workerId: null })], truncated: true });
    await pass();
    expect(probe.last().present.lanes.map(({ run }) => run.id)).toEqual(['new']);
    expect(probe.last().truncated).toBe(false);
  });

  it('keeps the last runs after a failed reading, reports it and reads again on request', async () => {
    const own = scene([activityRun('a', { workerId: 'a' })]);
    let fails = false;
    const rpc = {
      'activity.runs': async () => {
        if (fails) throw new Error('no answer');
        return own.answers;
      },
    };
    const probe = mount(own, {}, { rpc } as RenderSlotOptions);
    await pass(2000);
    fails = true;
    act(() => probe.last().retry());
    await pass(2000);
    expect(probe.last().status).toBe('error');
    expect(probe.last().present.lanes).toHaveLength(1);
    fails = false;
    act(() => probe.last().retry());
    await pass(2000);
    expect(probe.last().status).toBe('ready');
  });

  it('shows a lost connection and catches up when it returns; a loading list is not a loss', async () => {
    const own = working();
    sidebar.set({ status: 'loading', threads: [] });
    const probe = mount(own);
    await pass(2000);
    expect(probe.last()).toMatchObject({ connected: true, status: 'loading' });
    await children([child(own, 'a')]);
    await pass(2000);
    const [calls, rpcs] = [own.bb.calls.length, probe.rpcs()];
    await probe.slot.behavior.setRealtimeConnectionState('reconnecting');
    await pass(5 * MINUTE);
    expect(probe.last().present.lanes[0].state).toBe('lost');
    expect([own.bb.calls.length, probe.rpcs()]).toEqual([calls, rpcs]);
    own.bb.add(own.id('a'), [turn('a', -2, 3)[1]]);
    await probe.slot.behavior.setRealtimeConnectionState('connected');
    await pass(2000);
    expect(probe.rpcs()).toBeGreaterThan(rpcs);
    expect(probe.last().present.lanes[0].intervals.at(-1)).toMatchObject({ to: at(3), open: false });
    await children([], 'error');
    expect(probe.last().connected).toBe(false);
  });

  it('shows the other lanes when one thread cannot be read', async () => {
    const own = working();
    own.bb.failing.add(own.id('a'));
    const probe = mount(own);
    await pass(2000);
    const { status, incomplete, present } = probe.last();
    expect({ status, incomplete }).toEqual({ status: 'ready', incomplete: true });
    expect(present.lanes.map(({ intervals }) => intervals.length)).toEqual([0, 1]);
  });

  it('never shows data of another Manager', async () => {
    const first = working();
    const second = scene([activityRun('other', { workerId: 'x' })], { x: [launch(-2)] });
    const answers = { [first.managerId]: first.answers, [second.managerId]: second.answers };
    Object.assign(first.bb.events, second.bb.events);
    const rpc = { 'activity.runs': async ({ managerId }: { managerId: string }) => answers[managerId] };
    const probe = mount(first, {}, { rpc } as unknown as RenderSlotOptions);
    await pass(2000);
    const shown = probe.seen.length;
    await probe.update({ managerId: second.managerId });
    await pass(2000);
    const names = probe.seen.slice(shown).map(({ present }) => present.lanes.map(({ run }) => run.id).join());
    expect(new Set(names)).toEqual(new Set(['', 'other']));
    expect(names.at(-1)).toBe('other');
  });

  it('makes up for lost signals within a minute while something runs', async () => {
    const own = working();
    sidebar.set({ status: 'ready', threads: [child(own, 'a')] });
    const probe = mount(own);
    await pass(2000);
    own.bb.add(own.managerId, [turn('m', -3, 0.1)[1]]);
    await pass(MINUTE + 15_000);
    expect(probe.last().present.manager.at(-1)!.open).toBe(false);
  });

  it('notices without a signal that the Manager goes on after all Workers have ended', async () => {
    const own = scene([activityRun('a', { workerId: 'a' })], {
      m: turn('m', -3, -1),
      a: [launch(-2), ...turn('a', -2, 0)],
    });
    sidebar.set({ status: 'ready', threads: [child(own, 'a', { status: 'idle' })] });
    const probe = mount(own);
    await pass(2000);
    own.bb.add(own.managerId, [notice(0.1, [{ threadId: own.id('a'), status: 'completed' }]), ...turn('n', 0.1, null)]);
    await pass(MINUTE + 15_000);
    expect(probe.last().present.lanes[0].deliveries).toEqual([at(0.1)]);
    expect(probe.last().present.manager.at(-1)!.open).toBe(true);
  });

  it('finds a rewritten history of a busy Worker without a signal', async () => {
    const own = scene([activityRun('a', { workerId: 'a' })], {
      a: [launch(-20), ...turn('a', -20, null), item(-9), item(-3)],
    });
    sidebar.set({ status: 'ready', threads: [child(own, 'a')] });
    const probe = mount(own);
    await pass(2000);
    own.bb.events[own.id('a')] = threadEvents(own.id('a'), [launch(-20), ...turn('new', -1, null)]);
    await pass(2 * MINUTE);
    expect(probe.last().present.lanes[0].intervals[0].from).toBe(at(-1));
  });

  it('stays in the loading state until every thread was read', async () => {
    const own = working();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const list: typeof own.bb.list = async (args) => {
      if (args.threadId === own.id('b')) await held;
      return own.bb.list(args);
    };
    const sdk = { threads: { events: { list } }, subscribe: own.bb.subscribe };
    const probe = mount(own, {}, { sdk } as unknown as RenderSlotOptions);
    await pass(2000);
    expect(probe.last().status).toBe('loading');
    release();
    await pass(2000);
    expect(probe.last().status).toBe('ready');
  });

  it('reads again as soon as a request is answered', async () => {
    const own = scene([activityRun('a', { workerId: 'a' })], {
      a: [launch(-3), ...turn('a', -3, null), ...wait('w', -2, null)],
    });
    sidebar.set({ status: 'ready', threads: [child(own, 'a', { hasPendingInteraction: true })] });
    const probe = mount(own);
    await pass(2000);
    expect(probe.last().present.lanes[0].intervals.at(-1)).toMatchObject({ kind: 'wait', open: true });
    own.bb.add(own.id('a'), wait('w', -2, 0).slice(1));
    await children([child(own, 'a')]);
    await pass(2000);
    expect(probe.last().present.lanes[0].intervals.at(-1)).toMatchObject({ kind: 'run', open: true });
  });

  it('repeats a failed read of a finished Worker by itself', async () => {
    const own = working();
    let fails = true;
    const list: typeof own.bb.list = async (args) => {
      if (fails && args.threadId === own.id('b')) throw new Error('busy');
      return own.bb.list(args);
    };
    const sdk = { threads: { events: { list } }, subscribe: own.bb.subscribe };
    const probe = mount(own, {}, { sdk } as unknown as RenderSlotOptions);
    await pass(2000);
    expect(probe.last()).toMatchObject({ status: 'ready', incomplete: true });
    fails = false;
    await pass(16_000);
    expect(probe.last().incomplete).toBe(false);
    expect(probe.last().present.lanes[1].intervals).toHaveLength(1);
  });

  it('gives up on a thread that can never be read', async () => {
    const own = working();
    let tries = 0;
    const list: typeof own.bb.list = async (args) => {
      if (args.threadId !== own.id('b')) return own.bb.list(args);
      tries += 1;
      throw new Error('gone');
    };
    const sdk = { threads: { events: { list } }, subscribe: own.bb.subscribe };
    mount(own, {}, { sdk } as unknown as RenderSlotOptions);
    await pass(60 * MINUTE);
    expect(tries).toBe(6);
  });

  it('reads the runs again by itself after a failure', async () => {
    const own = working();
    let calls = 0;
    const rpc = {
      'activity.runs': async () => {
        if ((calls += 1) === 1) throw new Error('busy');
        return own.answers;
      },
    };
    const probe = mount(own, {}, { rpc } as RenderSlotOptions);
    await pass(5000);
    expect(probe.last()).toMatchObject({ status: 'ready' });
    expect(probe.last().present.lanes).toHaveLength(2);
  });

  it('moves the present once a minute while something runs and keeps the map on other renders', async () => {
    const own = working();
    sidebar.set({ status: 'ready', threads: [child(own, 'a'), child(own, 'b', { status: 'idle' })] });
    const probe = mount(own);
    await pass(2000);
    const { present, retry } = probe.last();
    await probe.update({});
    expect(probe.last().present).toBe(present);
    expect(probe.last().retry).toBe(retry);
    const calls = own.bb.calls.length;
    await pass(MINUTE);
    expect(probe.last().present.at - present.at).toBeGreaterThan(MINUTE * 0.9);
    expect(probe.last().present.lanes[0].intervals.at(-1)!.to).toBe(probe.last().present.at);
    // One check of each moving thread for lost signals.
    expect(own.bb.calls.length - calls).toBeLessThanOrEqual(2);

    own.bb.add(own.managerId, [turn('m', -3, 1.1)[1]]);
    own.bb.signal(own.managerId, 'events-appended', ['turn/completed']);
    own.bb.add(own.id('a'), [turn('a', -2, 1.1)[1]]);
    own.bb.signal(own.id('a'), 'events-appended', ['turn/completed']);
    own.answers.runs = own.answers.runs.map((run) => ({ ...run, executionState: 'finished' }));
    await children([child(own, 'a', { status: 'idle' }), child(own, 'b', { status: 'idle' })]);
    await pass(20_000);
    const idle = probe.last().present;
    await pass(10 * MINUTE);
    expect(probe.last().present).toBe(idle);
  });

  it('marks a silence of a running Worker as soon as it is proven', async () => {
    const own = scene([activityRun('a', { workerId: 'a' })], { a: [launch(0), ...turn('a', 0, null)] });
    sidebar.set({ status: 'ready', threads: [child(own, 'a')] });
    const probe = mount(own);
    await pass(5 * MINUTE);
    expect(probe.last().present.marks).toEqual([]);
    await pass(MINUTE + 2000);
    const { present } = probe.last();
    expect(present.marks).toMatchObject([{ kind: 'quiet', from: at(0), to: present.at, open: true }]);
    await probe.update({ moment: at(3) });
    expect(probe.last().map).toMatchObject({ at: at(3), live: false, marks: [] });
    expect(probe.last().present).toBe(present);
  });

  it('polls every 15 seconds while something runs and BB gives no signals', async () => {
    const own = working();
    sidebar.set({ status: 'ready', threads: [child(own, 'a'), child(own, 'b', { status: 'idle' })] });
    const sdk = {
      threads: { events: { list: own.bb.list } },
      subscribe: () => {
        throw new Error('not here');
      },
    };
    const probe = mount(own, {}, { sdk } as unknown as RenderSlotOptions);
    await pass(2000);
    const reads = () => [own.id('a'), own.id('b'), own.managerId].map((id) => own.bb.of(id).length);
    expect(reads()).toEqual([1, 1, 1]);
    own.bb.add(own.id('a'), [turn('a', -2, 0.1)[1]]);
    await pass(15_000);
    expect(reads()).toEqual([2, 1, 2]);
    expect(probe.last().present.lanes[0].intervals.at(-1)!.open).toBe(false);
  });

  it('looks for the tool answer up to the first notice', async () => {
    const issued = { issued: true, executionState: 'finished' };
    const own = scene(
      [activityRun('a', { workerId: 'a', ...issued }), activityRun('b', { workerId: 'b', ...issued })],
      { a: [launch(-9), ...turn('a', -9, -5)], b: [launch(-9), ...turn('b', -9, -6)] },
    );
    const result = JSON.stringify({ status: 'completed', workerThreadId: own.id('a') });
    own.bb.events[own.managerId] = threadEvents(own.managerId, [
      ...turn('m', -10, -1),
      notice(-5.5, [{ threadId: own.id('b'), status: 'completed' }]),
      { ...item(-4, 'item/completed'), data: { item: { type: 'toolCall', tool: 'delegate_agent', result } } },
    ]);
    const probe = mount(own);
    await pass(5000);
    expect(probe.last().present.lanes.map(({ deliveries }) => deliveries)).toEqual([[at(-4)], [at(-5.5)]]);
    expect(own.bb.of(own.managerId, 'item/completed')).toHaveLength(2);
  });

  it('reads the runs again when the Manager moves on: it may have got a result', async () => {
    const own = working();
    const probe = mount(own);
    await pass(2000);
    const before = probe.rpcs();
    own.bb.add(own.managerId, [turn('m', -3, 0.1)[1]]);
    own.bb.signal(own.managerId, 'events-appended', ['turn/completed']);
    await pass(2000);
    expect(probe.rpcs()).toBe(before + 1);
  });
});
