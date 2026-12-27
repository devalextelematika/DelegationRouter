import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { useSdk } from '@get-bb/plugin-sdk/app';
import type { ActivityInput, ActivityRun, LiveThread } from './activity-types.js';
import {
  LIMIT,
  STATE_EVENTS,
  buildMap,
  mergeEvents,
  silenceCandidates,
  taskText,
  timeScale,
} from './activity-model.js';
import {
  MANAGER,
  activityRun,
  at,
  interaction,
  interrupt,
  item,
  launch,
  liveThread,
  longWork,
  managerMessage,
  nestedTurn,
  notice,
  reject,
  request,
  systemError,
  threadEvents,
  turn,
  twoWorking,
  wait,
  workerPrompt,
  type Draft,
} from './activity-fixture.js';
import { catalogueFixture, profile } from './catalogue-fixture.js';

const fixtures: Awaited<ReturnType<typeof catalogueFixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.harness.lifecycle.dispose();
});

type Worker = { drafts?: Draft[]; live?: Partial<LiveThread> | null; run?: Partial<ActivityRun> };

/** Workers are named a, b, c…; `live: null` leaves the thread out of BB's list. */
function input(workers: Worker[], patch: Partial<ActivityInput> = {}, manager: Draft[] = []): ActivityInput {
  const result: ActivityInput = {
    managerId: MANAGER,
    runs: [],
    events: { [MANAGER]: threadEvents(MANAGER, manager) },
    live: {},
    connected: true,
    silences: {},
    toolDeliveries: {},
    now: at(60),
    ...patch,
  };
  workers.forEach(({ drafts, live, run }, index) => {
    const id = 'abcdef'[index],
      threadId = `worker-${id}`;
    result.runs.push(activityRun(id, run));
    if (drafts) result.events[threadId] = threadEvents(threadId, drafts);
    if (live !== null) result.live[threadId] = liveThread(threadId, live);
  });
  return result;
}
const idle = { status: 'idle' };
const lane = (worker: Worker, patch?: Partial<ActivityInput>, moment?: number) =>
  buildMap(input([worker], patch), moment).lanes[0];
const marks = (worker: Worker, patch?: Partial<ActivityInput>, moment?: number) =>
  buildMap(input([worker], patch), moment).marks;
const span = (kind: 'run' | 'wait' | 'quiet', from: number, to: number, open = false) => ({
  kind,
  from: at(from),
  to: at(to),
  open,
});
const silences = (...spans: [number, number][]) => ({
  silences: { 'worker-a': spans.map(([from, to]) => [at(from), at(to)] as const) },
});

it('names event types the BB events reader accepts', () => {
  type ListArgs = Parameters<ReturnType<typeof useSdk>['threads']['events']['list']>[0];
  expectTypeOf(STATE_EVENTS).toExtend<NonNullable<ListArgs['types']>>();
  expect(new Set(STATE_EVENTS).size).toBe(9);
});

describe('mergeEvents', () => {
  const events = threadEvents('worker-a', [launch(0), ...turn('1', 1, 2), item(3)]);
  it('sorts by seq and drops duplicates', () => {
    expect(mergeEvents(events.slice(1, 3), [events[3], events[2], events[0], events[0]])).toEqual(events);
  });
  it('returns the same array when nothing is new', () => {
    expect(mergeEvents(events, [events[2], events[0]])).toBe(events);
    expect(mergeEvents(events, [])).toBe(events);
  });
});

describe('present state', () => {
  const done = [launch(0), ...turn('1', 1, 5)];
  const failed = [launch(0), ...turn('1', 1, 5, 'failed', 'Port is busy')];
  const rows: [string, Worker, Partial<ActivityInput>, string, string | null][] = [
    ['no connection, working', {}, { connected: false }, 'lost', null],
    ['no connection, open turn, no thread', { drafts: done.slice(0, 2), live: null }, { connected: false }, 'lost', null],
    ['no connection, finished', { drafts: done, live: idle }, { connected: false }, 'done', null],
    [
      'waiting for host',
      { live: { runtimeStatus: 'waiting-for-host', hasPendingInteraction: true } },
      {},
      'lost',
      null,
    ],
    [
      'pending interaction',
      { live: { hasPendingInteraction: true, queuedWork: 'waiting' } },
      {},
      'wait',
      'approval',
    ],
    ['queued work', { live: { ...idle, queuedWork: 'waiting' } }, {}, 'wait', 'queue'],
    ['message behind a running turn', { live: { queuedWork: 'waiting' } }, {}, 'run', null],
    ['failed queue', { live: { queuedWork: 'failed' } }, {}, 'run', null],
    ['pending', { live: { status: 'pending' } }, {}, 'start', null],
    ['starting', { live: { status: 'starting' } }, {}, 'start', null],
    ['provisioning', { live: { status: 'active', runtimeStatus: 'provisioning' } }, {}, 'start', null],
    ['active', { live: { status: 'active' } }, {}, 'run', null],
    ['active after a failed turn', { drafts: failed, live: { status: 'active' } }, {}, 'run', null],
    ['stopping', { live: { status: 'stopping' } }, {}, 'run', null],
    [
      'background agents',
      { drafts: done, live: { ...idle, activity: { backgroundAgents: 1 } } },
      {},
      'wait',
      'background',
    ],
    ['active with background agents', { live: { activity: { backgroundAgents: 1 } } }, {}, 'run', null],
    ['error status', { live: { status: 'error' } }, {}, 'fail', 'failed'],
    ['failed turn', { drafts: failed, live: idle }, {}, 'fail', 'failed'],
    ['idle', { drafts: done, live: idle }, {}, 'done', null],
    ['idle without events', { live: idle }, {}, 'done', null],
    ['gone, finished turn', { drafts: done, live: null }, {}, 'done', null],
    ['gone, failed turn', { drafts: failed, live: null }, {}, 'fail', 'failed'],
    ['gone, open turn', { drafts: [launch(0), ...turn('1', 1, null)], live: null }, {}, 'unknown', null],
    ['gone, no events', { live: null }, {}, 'unknown', null],
    ['unfamiliar status', { drafts: failed, live: { status: 'hibernating' } }, {}, 'unknown', null],
  ];
  it.each(rows)('%s', (_name, worker, patch, state, reason) => {
    expect(lane(worker, patch)).toMatchObject({ state, reason });
  });

  it.each(['unknown', 'finished', 'not_started'])(
    'a running thread runs with ledger state %s',
    (executionState) => {
      expect(lane({ run: { executionState } }).state).toBe('run');
    },
  );

  it.each([
    ['not_started', 'fail', 'not-started', 'Refused', false],
    ['reserved', 'start', null, null, true],
    ['starting', 'start', null, null, true],
    ['unknown', 'unknown', null, null, true],
    ['running', 'unknown', null, null, true],
    ['legacy_unresolved', 'unknown', null, null, true],
    ['finished', 'unknown', null, null, false],
  ])('a run without a Worker: %s', (executionState, state, reason, error, occupied) => {
    const run = { workerId: null, executionState, diagnostic: 'Refused' };
    const nothing = { intervals: [], launches: [], deliveries: [], task: null };
    const expected = { state, reason, error, occupied, ...nothing };
    expect(lane({ run, live: null })).toMatchObject(expected);
    expect(lane({ run, live: null }, {}, at(1))).toMatchObject(expected);
  });

  it('counts a place as free only for finished and refused runs', () => {
    const occupied = (executionState: string) => lane({ run: { executionState } }).occupied;
    const occupying = ['reserved', 'starting', 'running', 'unknown', 'legacy_unresolved'];
    expect(occupying.filter(occupied)).toEqual(occupying);
    expect(['finished', 'not_started'].filter(occupied)).toEqual([]);
  });

  it('explains a stop and a failure', () => {
    const ended = (...drafts: Draft[]) => {
      const { state, reason, error } = lane({ drafts: [launch(0), ...drafts], live: idle });
      return [state, reason, error];
    };
    expect(ended(...turn('1', 1, 5, 'failed', 'Port is busy'))).toEqual(['fail', 'failed', 'Port is busy']);
    expect(ended(...turn('1', 1, 5, 'failed'), systemError(4, 'Overloaded'))).toEqual([
      'fail',
      'failed',
      'Overloaded',
    ]);
    expect(ended(...turn('1', 1, 5, 'interrupted'))).toEqual(['fail', 'stopped', null]);
    expect(ended(...turn('1', 1, null), interrupt(5))).toEqual(['fail', 'stopped', null]);
    const lost = interrupt(5, 'host-daemon-restarted', 'host-connection-lost');
    expect(ended(...turn('1', 1, null), lost)).toEqual(['fail', 'host-lost', null]);
    // BB may store the interruption and the completion of one turn in either order.
    expect(ended(...turn('1', 1, 5, 'interrupted'), lost)).toEqual(['fail', 'host-lost', null]);
    expect(ended(lost, ...turn('1', 1, 5, 'interrupted'))).toEqual(['fail', 'host-lost', null]);
    expect(ended(systemError(1, 'No provider'), interrupt(2))).toEqual(['fail', 'stopped', 'No provider']);
    expect(ended(reject(1, 'request-0', 'Rejected'))).toEqual(['fail', 'failed', 'Rejected']);
  });

  it('forgets the error of an earlier turn', () => {
    const drafts = [launch(0), ...turn('1', 1, 5, 'failed'), systemError(4, 'Overloaded')];
    const later = (...more: Draft[]) => lane({ drafts: [...drafts, ...more], live: idle });
    expect(later()).toMatchObject({ state: 'fail', error: 'Overloaded' });
    expect(later(managerMessage(6), ...turn('2', 7, 8))).toMatchObject({ state: 'done', error: null });
    expect(later(...turn('2', 7, 8, 'failed'))).toMatchObject({ state: 'fail', error: null });
    expect(later(managerMessage(6), interrupt(7))).toMatchObject({ reason: 'stopped', error: null });
  });

  it('ignores an interruption of a thread that had already finished', () => {
    expect(lane({ drafts: [...done, interrupt(9)], live: idle }).state).toBe('done');
  });
});

describe('intervals', () => {
  it('shows one turn and several turns', () => {
    const drafts = [launch(0), ...turn('1', 1, 5), managerMessage(9), ...turn('2', 10, null)];
    expect(lane({ drafts }).intervals).toEqual([span('run', 1, 5), span('run', 10, 60, true)]);
    expect(lane({ drafts }).lastEventAt).toBe(at(10));
  });

  it.each(['interaction', 'permissionGrant', 'userQuestion'] as const)(
    'cuts a wait of kind %s out of the turn',
    (kind) => {
      const drafts = [launch(0), ...turn('1', 1, 9), ...wait('w', 3, 5, kind)];
      const parts = [span('run', 1, 3), span('wait', 3, 5), span('run', 5, 9)];
      expect(lane({ drafts, live: idle }).intervals).toEqual(parts);
    },
  );

  it('keeps a wait open while it is resolving and closes it when it is interrupted', () => {
    const drafts = [launch(0), ...turn('1', 1, 9)];
    drafts.push(interaction('w', 3, 'pending'), interaction('w', 4, 'resolving'));
    expect(lane({ drafts, live: idle }).intervals).toEqual([span('run', 1, 3), span('wait', 3, 9)]);
    drafts.push(interaction('w', 6, 'interrupted'));
    const parts = [span('run', 1, 3), span('wait', 3, 6), span('run', 6, 9)];
    expect(lane({ drafts, live: idle }).intervals).toEqual(parts);
  });

  it('merges overlapping requests', () => {
    const drafts = [launch(0), ...turn('1', 1, 9), ...wait('w', 2, 5), ...wait('x', 4, 7, 'userQuestion')];
    const parts = [span('run', 1, 2), span('wait', 2, 7), span('run', 7, 9)];
    expect(lane({ drafts, live: idle }).intervals).toEqual(parts);
    expect(lane({ drafts }, {}, at(6)).intervals).toEqual([span('run', 1, 2), span('wait', 2, 6, true)]);
  });

  it('ends an unanswered request with the turn', () => {
    const drafts = [launch(0), ...turn('1', 1, 4), ...wait('w', 2, null), ...turn('2', 6, 8)];
    const parts = [span('run', 1, 2), span('wait', 2, 4), span('run', 6, 8)];
    expect(lane({ drafts, live: idle }).intervals).toEqual(parts);
    expect(lane({ drafts }, {}, at(7)).state).toBe('run');
    // A late answer belongs to the finished turn.
    const answered = [...drafts, interaction('w', 7, 'interrupted')];
    expect(lane({ drafts: answered, live: idle }).intervals).toEqual(parts);
  });

  it('ends an interrupted turn once', () => {
    const drafts = [launch(0), ...turn('1', 1, 6, 'interrupted'), ...wait('w', 3, null), interrupt(5)];
    expect(lane({ drafts, live: idle }).intervals).toEqual([span('run', 1, 3), span('wait', 3, 5)]);
  });

  it('ends an unfinished turn of a free thread at its last event', () => {
    const drafts = [launch(0), ...turn('1', 1, null), item(4)];
    const intervals = [{ ...span('run', 1, 4), unconfirmed: true }];
    expect(lane({ drafts, live: idle }).intervals).toEqual(intervals);
    expect(lane({ drafts, live: null }).intervals).toEqual(intervals);
    expect(lane({ drafts, live: { status: 'hibernating' } }).intervals).toEqual(intervals);
  });

  it('does not stretch an unfinished turn to the next one', () => {
    const drafts = [launch(0), ...turn('1', 1, null), item(4), managerMessage(20), ...turn('2', 21, 25)];
    expect(lane({ drafts, live: idle }).intervals).toEqual([
      { ...span('run', 1, 20), unconfirmed: true },
      span('run', 21, 25),
    ]);
  });

  it('does not claim work after the connection is lost', () => {
    const drafts = [launch(0), ...turn('1', 1, null), item(4)];
    expect(lane({ drafts }, { connected: false }).intervals).toEqual([span('run', 1, 4, true)]);
    expect(lane({ drafts: [...drafts, ...wait('w', 5, null)] }, { connected: false }).intervals).toEqual([
      span('run', 1, 5),
      span('wait', 5, 60, true),
    ]);
  });

  it('skips nested turns and their completion', () => {
    const drafts = [launch(0), ...turn('1', 1, 9), ...nestedTurn('n', 2, 4), ...nestedTurn('late', 8, 12)];
    expect(lane({ drafts, live: idle })).toMatchObject({ state: 'done', intervals: [span('run', 1, 9)] });
  });

  it('shows the Manager and lets events outrun the browser clock', () => {
    const map = buildMap(input([], { now: at(1) }, [...turn('1', 0, 1), ...turn('2', 3, null), item(4)]));
    expect(map).toMatchObject({ at: at(4), live: true });
    expect(map.manager).toEqual([span('run', 0, 1), span('run', 3, 4, true)]);
    const drafts = [...turn('1', 0, null), item(4)];
    expect(buildMap(input([], {}, drafts)).manager).toEqual([span('run', 0, 60, true)]);
    expect(buildMap(input([], { connected: false }, drafts)).manager).toEqual([span('run', 0, 4, true)]);
  });
});

describe('a past moment', () => {
  const drafts = [launch(0), ...turn('1', 1, 20, 'failed', 'Port is busy'), ...wait('w', 3, 12)];
  const worker = { drafts, live: idle };

  it('has no later events', () => {
    expect(lane(worker, {}, at(0))).toMatchObject({ state: 'start', intervals: [], lastEventAt: at(0) });
    expect(lane(worker, {}, at(2))).toMatchObject({ state: 'run', intervals: [span('run', 1, 2, true)] });
    expect(lane(worker, {}, at(5))).toMatchObject({
      state: 'wait',
      reason: 'approval',
      intervals: [span('run', 1, 3), span('wait', 3, 5, true)],
      error: null,
      lastEventAt: at(3),
    });
    expect(lane(worker, {}, at(20))).toMatchObject({ state: 'fail', error: 'Port is busy' });
  });

  it('agrees with an event at exactly that moment', () => {
    expect(lane(worker, {}, at(1)).intervals).toEqual([span('run', 1, 1, true)]);
    expect(lane(worker, {}, at(3)).intervals).toEqual([span('run', 1, 3), span('wait', 3, 3, true)]);
    expect(lane(worker, {}, at(12))).toMatchObject({
      state: 'run',
      intervals: [span('run', 1, 3), span('wait', 3, 12), span('run', 12, 12, true)],
    });
  });

  it('has only runs and deliveries that existed', () => {
    const map = input(
      [{ ...worker, run: { createdAt: at(0) } }, { live: null, run: { createdAt: at(30) } }],
      { toolDeliveries: { a: [at(25)] } },
      [],
    );
    const known = (minute: number) =>
      buildMap(map, at(minute)).lanes.map(({ run, deliveries }) => [run.id, deliveries]);
    expect(known(24)).toEqual([['a', []]]);
    expect(known(30)).toEqual([
      ['a', [at(25)]],
      ['b', []],
    ]);
  });

  it('does not use the live state', () => {
    expect(buildMap(input([worker], { connected: false }), at(2))).toMatchObject({
      live: false,
      at: at(2),
      lanes: [{ state: 'run' }],
    });
    expect(lane({ ...worker, live: { runtimeStatus: 'waiting-for-host' } }, {}, at(2)).state).toBe('run');
  });

  it('tells a launch before its first event from a thread without events', () => {
    expect(lane({ drafts: [launch(1), ...turn('1', 2, 3)] }, {}, at(0.5)).state).toBe('start');
    expect(lane({}, {}, at(0.5)).state).toBe('unknown');
  });

  it('does not wait for another turn after a message to a running one', () => {
    const steered = [launch(0), ...turn('1', 1, 5), managerMessage(3)];
    expect(lane({ drafts: steered }, {}, at(6)).state).toBe('done');
  });

  it('starts again with a new message', () => {
    const again = [launch(0), ...turn('1', 1, 5), managerMessage(9), ...turn('2', 10, 12)];
    expect([5, 9, 10, 12].map((minute) => lane({ drafts: again }, {}, at(minute)).state)).toEqual([
      'done',
      'start',
      'run',
      'done',
    ]);
  });

  it('agrees with the present for finished work', () => {
    const finished = input([worker, { drafts: [launch(0), ...turn('1', 1, 4)], live: idle }], {}, [
      ...turn('1', 0, 30),
      notice(21, [{ threadId: 'worker-a', status: 'failed' }]),
    ]);
    expect(buildMap(finished, finished.now)).toEqual({ ...buildMap(finished), live: false });
  });
});

describe('links', () => {
  it('counts messages of the Manager and not those of the user, of BB or of other threads', () => {
    const drafts = [
      launch(0),
      ...turn('1', 1, 5),
      request(6, 'From the user'),
      request(7, 'From BB', { initiator: 'system', senderThreadId: MANAGER }),
      request(8, 'From another thread', { initiator: 'agent', senderThreadId: 'thread-x' }),
      managerMessage(9),
      managerMessage(10),
      reject(10, 'request-10', 'Rejected'),
      request(11, 'Retry', { senderThreadId: MANAGER, initiator: 'agent', retryOfRequestId: 'request-9' }),
      request(12, 'Retry', { senderThreadId: MANAGER, initiator: 'agent', retryOfRequestId: 'request-10' }),
    ];
    expect(lane({ drafts, live: idle }).launches).toEqual([at(0), at(9), at(12)]);
  });

  const finished = { drafts: [launch(0), ...turn('1', 1, 5)], live: idle };
  const deliveries = (manager: Draft[], patch?: Partial<ActivityInput>) =>
    buildMap(input([finished, finished, finished], patch, manager)).lanes.map((item) => item.deliveries);

  it('reads single and batch notices, failures included', () => {
    expect(
      deliveries([
        notice(6, [{ threadId: 'worker-a', status: 'failed' }]),
        notice(8, [
          { threadId: 'worker-a', status: 'completed' },
          { threadId: 'worker-c', status: 'interrupted' },
        ]),
      ]),
    ).toEqual([[at(6), at(8)], [], [at(8)]]);
  });

  it('counts a Worker once when a single notice also lists its outcome', () => {
    const single = notice(6, [{ threadId: 'worker-a', status: 'completed' }]);
    const outcomes = [{ threadId: 'worker-a', status: 'completed' }];
    single.data.systemMessageSubject = { kind: 'thread', threadId: 'worker-a', threadName: 'a', outcomes };
    expect(deliveries([single])).toEqual([[at(6)], [], []]);
  });

  it('does not take other messages about a Worker for a delivery', () => {
    const about = (minute: number, systemMessageKind: string) =>
      request(minute, 'x', {
        initiator: 'system',
        systemMessageKind,
        systemMessageSubject: { kind: 'thread', threadId: 'worker-a', threadName: 'a' },
      });
    const others = [about(6, 'child-needs-attention'), about(7, 'ownership-assigned')];
    expect(deliveries([...others, request(8, 'worker-a is done')])).toEqual([[], [], []]);
    const rejected = notice(6, [{ threadId: 'worker-a', status: 'completed' }]);
    expect(deliveries([rejected, reject(6, 'notice-6-worker-a', 'No')])).toEqual([[], [], []]);
  });

  it('keeps a tool answer after a later notice', () => {
    const toolDeliveries = { a: [at(6)], b: [at(7)] };
    const noticed = notice(8, [{ threadId: 'worker-a', status: 'completed' }]);
    expect(deliveries([noticed], { toolDeliveries })).toEqual([[at(6), at(8)], [at(7)], []]);
  });
});

describe('marks', () => {
  const over = 1 / 60;
  const waiting = (minutes: number) => ({
    drafts: [launch(0), ...turn('1', 1, 30), ...wait('w', 2, 2 + minutes)],
    live: idle,
  });
  const working = { drafts: [launch(0), ...turn('1', 1, 30)], live: idle };

  it('marks a wait over the limit only', () => {
    expect(marks(waiting(5 - over))).toEqual([]);
    expect(marks(waiting(5))).toEqual([]);
    expect(marks(waiting(5 + over))).toEqual([{ runId: 'a', reason: null, ...span('wait', 2, 7 + over) }]);
    expect(marks(waiting(9), {}, at(7))).toEqual([]);
    expect(marks(waiting(9), {}, at(8))).toEqual([{ runId: 'a', reason: null, ...span('wait', 2, 8, true) }]);
  });

  it('marks a silence over the limit only', () => {
    expect(marks(working, silences([10, 15 - over]))).toEqual([]);
    expect(marks(working, silences([10, 15]))).toEqual([]);
    expect(lane(working, silences([10, 15])).intervals).toEqual([span('run', 1, 30)]);
    expect(marks(working, silences([10, 15 + over]))).toEqual([
      { runId: 'a', reason: null, ...span('quiet', 10, 15 + over) },
    ]);
    expect(lane(working, silences([10, 16])).intervals).toEqual([
      span('run', 1, 10),
      span('quiet', 10, 16),
      span('run', 16, 30),
    ]);
  });

  it('shows no silence that was not known yet', () => {
    expect(marks(working, silences([10, 20]), at(15))).toEqual([]);
    expect(lane(working, silences([10, 20]), at(16)).intervals).toEqual([
      span('run', 1, 10),
      span('quiet', 10, 16, true),
    ]);
  });

  it('clips silences to the work and keeps neighbouring ones apart', () => {
    expect(marks(waiting(9), silences([1, 12])).map(({ kind }) => kind)).toEqual(['wait']);
    expect(marks(working, silences([25, 40]))).toEqual([]);
    expect(marks(working, silences([16, 22], [10, 16])).map(({ from, to }) => [from, to])).toEqual([
      [at(10), at(16)],
      [at(16), at(22)],
    ]);
  });

  it('marks a failure until a newer turn', () => {
    const drafts = [launch(0), ...turn('1', 1, 5, 'failed'), managerMessage(9), ...turn('2', 10, 12)];
    const mark = [{ runId: 'a', kind: 'fail', reason: 'failed', from: at(5), to: at(5), open: false }];
    expect(marks({ drafts, live: idle })).toEqual([]);
    expect(marks({ drafts, live: idle }, {}, at(4))).toEqual([]);
    expect(marks({ drafts, live: idle }, {}, at(8))).toEqual(mark);
    expect(marks({ drafts, live: idle }, {}, at(11))).toEqual([]);
    expect(marks({ drafts: drafts.slice(0, 3), live: idle })).toEqual(mark);
    expect(marks({ drafts: drafts.slice(0, 3), live: idle }, { connected: false })).toEqual(mark);
    // BB already runs the next turn, its events are not read yet.
    expect(marks({ drafts: drafts.slice(0, 3) })).toEqual([]);
  });

  it('marks a stop and a refused launch', () => {
    const stopped = { drafts: [launch(0), ...turn('1', 1, null), interrupt(5)], live: idle };
    expect(marks(stopped)).toMatchObject([{ kind: 'fail', from: at(5) }]);
    const refused = { run: { workerId: null, executionState: 'not_started', createdAt: at(2) }, live: null };
    expect(marks(refused)).toMatchObject([{ kind: 'fail', from: at(2) }]);
  });
});

describe('the Router record', () => {
  const outcome = (status: string, seq: number, minute: number) => ({ status, seq, at: at(minute) });
  const finished = { executionState: 'finished', resultState: 'valid', result: '{}' };
  const once = [launch(0), ...turn('1', 1, 5)];
  const twice = [...once, managerMessage(9, 'x'), ...turn('2', 10, 12)];
  const thread = (minute: number) => ({ ...idle, statusChangedAt: at(minute) });

  it('describes the last turn only', () => {
    const run = { ...finished, outcome: outcome('completed', 3, 5) };
    expect(lane({ drafts: once, run, live: idle }).settled).toBe(true);
    expect(lane({ drafts: twice, run, live: idle })).toMatchObject({ state: 'done', settled: false });
    expect(lane({ drafts: twice, run, live: idle }, {}, at(7)).settled).toBe(true);
    // Rows without evidence are trusted only while there is a single turn.
    expect(lane({ drafts: once, run: finished, live: idle }).settled).toBe(true);
    expect(lane({ drafts: twice, run: finished, live: idle }).settled).toBe(false);
  });

  it('tells about a completed turn whose result was refused', () => {
    const run = { ...finished, resultState: 'error', diagnostic: 'Empty', outcome: outcome('completed', 3, 5) };
    const refused = { state: 'fail', reason: 'rejected', error: 'Empty' };
    expect(lane({ drafts: once, run, live: idle })).toMatchObject(refused);
    expect(lane({ drafts: [], run, live: thread(5) })).toMatchObject(refused);
    expect(marks({ drafts: once, run, live: idle })).toMatchObject([{ kind: 'fail', reason: 'rejected', from: at(5) }]);
    expect(lane({ drafts: twice, run, live: idle })).toMatchObject({ state: 'done', reason: null });
  });

  it.each([
    ['interrupted', 'stopped'],
    ['failed', 'failed'],
  ])('replaces unread events of a turn: %s', (status, reason) => {
    const run = { ...finished, resultState: 'error', outcome: outcome(status, 3, 5) };
    for (const live of [null, thread(5)])
      expect(lane({ drafts: [], run, live })).toMatchObject({ state: 'fail', reason });
    // The thread worked again after the record.
    expect(lane({ drafts: [], run, live: thread(6) })).toMatchObject({ state: 'done', reason: null });
  });

  it('names the reason of a failure while the lane shows something else', () => {
    const drafts = [launch(0), ...turn('1', 1, null), interrupt(5)];
    const queued = { ...idle, queuedWork: 'waiting' };
    expect(marks({ drafts, live: queued })).toMatchObject([{ kind: 'fail', reason: 'stopped' }]);
  });
});

describe('silence candidates', () => {
  const find = (drafts: Draft[], now = 60, running = false) =>
    silenceCandidates(threadEvents('worker-a', drafts), at(now), running);

  it('finds spans over the limit between neighbouring events', () => {
    const drafts = [launch(0), ...turn('1', 1, 20), item(6), item(12), item(18)];
    expect(find(drafts)).toEqual([
      { from: at(6), to: at(12), afterSeq: 3, beforeSeq: 4 },
      { from: at(12), to: at(18), afterSeq: 4, beforeSeq: 5 },
    ]);
  });

  it('drops a span when an event inside it becomes known', () => {
    const drafts = [launch(0), ...turn('1', 1, 9)];
    expect(find(drafts)).toHaveLength(1);
    expect(find([...drafts, item(5, 'item/completed')])).toEqual([]);
  });

  it('skips waiting and the time between turns', () => {
    const drafts = [launch(0), ...turn('1', 1, 12), ...wait('w', 2, 11)];
    expect(find([...drafts, managerMessage(40), ...turn('2', 41, 42)], 60, true)).toEqual([]);
  });

  it('includes the time since the last event only while the Worker runs', () => {
    const drafts = [launch(0), ...turn('1', 1, null), item(4)];
    expect(find(drafts, 10, true)).toEqual([{ from: at(4), to: at(10), afterSeq: 3, beforeSeq: null }]);
    expect(find(drafts, 9, true)).toEqual([]);
    expect(find(drafts, 10, false)).toEqual([]);
    expect(find([...drafts, ...wait('w', 4, null)], 30, true)).toEqual([]);
  });
});

describe('order of events', () => {
  const shuffled = (source: ActivityInput) => {
    const events: ActivityInput['events'] = {};
    for (const [id, items] of Object.entries(source.events)) {
      const odd = items.filter((_, index) => index % 2);
      events[id] = [...[...items].reverse(), ...odd];
    }
    return { ...source, events };
  };
  it('does not change the map, and duplicates do not either', () => {
    for (const source of [twoWorking(), longWork()]) {
      expect(buildMap(shuffled(source))).toEqual(buildMap(source));
      expect(buildMap(shuffled(source), at(40))).toEqual(buildMap(source, at(40)));
    }
    const { events } = shuffled(longWork());
    for (const items of Object.values(events)) {
      const sorted = silenceCandidates(mergeEvents([], items), at(274), true);
      expect(silenceCandidates(items, at(274), true)).toEqual(sorted);
    }
  });
  it('uses seq inside one millisecond', () => {
    const drafts = [launch(1), ...turn('1', 1, 1), managerMessage(1), ...turn('2', 1, 1, 'failed')];
    const source = input([{ drafts, live: idle }]);
    expect(buildMap(source).lanes[0].state).toBe('fail');
    expect(buildMap(shuffled(source)).lanes[0].state).toBe('fail');
  });
});

describe('the approved prototype', () => {
  const shown = (source: ActivityInput, minute?: number) => {
    const map = buildMap(source, minute === undefined ? undefined : at(minute));
    return {
      states: Object.fromEntries(map.lanes.map(({ run, state }) => [run.id, state])),
      marks: map.marks.map(({ runId, kind, from, to }) => [runId, kind, (to - from) / 60_000]),
    };
  };
  const fail = ['a5', 'fail', 0];

  it('gives the same picture for two working', () => {
    const now = shown(twoWorking());
    expect(now).toEqual({ states: { r: 'done', v: 'done', t: 'run', b: 'run' }, marks: [] });
    expect(shown(twoWorking(), 5).states).toEqual({ r: 'run', v: 'run' });
    expect(shown(twoWorking(), 142.1).states).toEqual({ r: 'done', v: 'start', t: 'run' });
    expect(shown(twoWorking(), 147).states).toEqual({ r: 'done', v: 'done', t: 'run', b: 'wait' });
  });

  it('gives the same picture for long work', () => {
    const { states, marks: found } = shown(longWork());
    const running = Object.keys(states).filter((id) => states[id] === 'run');
    expect(running).toEqual(['b4', 'b5']);
    expect(Object.values(states).filter((state) => state === 'done')).toHaveLength(11);
    expect(states.a5).toBe('fail');
    expect(found).toEqual([fail, ['a9', 'wait', 18], ['b2', 'quiet', 13]]);
    expect(shown(longWork(), 36).marks).toEqual([]);
    expect(shown(longWork(), 213).marks).toEqual([fail]);
    expect(shown(longWork(), 215)).toMatchObject({ states: { a9: 'wait' }, marks: [fail, ['a9', 'wait', 6]] });
    expect(shown(longWork(), 244).marks).toEqual([fail, ['a9', 'wait', 18]]);
    expect(shown(longWork(), 246).marks).toEqual([fail, ['a9', 'wait', 18], ['b2', 'quiet', 6]]);
  });

  it('shows tasks, launches and deliveries', () => {
    const reviewer = buildMap(twoWorking()).lanes[1];
    expect(reviewer.task).toBe('Проверить защиту от повторного нажатия и обработку ошибок.');
    expect(reviewer.launches).toEqual([at(3), at(142)]);
    expect(reviewer.deliveries).toEqual([at(8.7), at(145.1)]);
  });
});

describe('taskText', () => {
  /** The prompt the Router really sends for this profile and task. */
  async function sentPrompt(texts: { workerInstructions: string; expectedOutput: string }, task: string) {
    const f = await catalogueFixture();
    fixtures.push(f);
    const custom = { ...profile('REVIEW'), ...texts };
    const created = (await f.harness.behavior.callRpc('profiles.create', custom)) as {
      profile: unknown;
      settings: Record<string, unknown>;
    };
    await f.harness.behavior.callRpc('profiles.update', {
      profileId: 'REVIEW',
      expectedRevision: 1,
      profile: created.profile,
      settings: { ...created.settings, enabled: true, projects: { mode: 'all', ids: [] } },
    });
    await f.call({ action: 'start', profileId: 'REVIEW', task, expectedOutput: 'Concise result' });
    const [[options]] = f.harness.inspection.sdk.callsTo('threads.spawn') as [[{ prompt: string }]];
    return options.prompt;
  }

  it('finds the task in the real Worker prompt', async () => {
    const texts = { workerInstructions: 'Review the task.', expectedOutput: 'Concise review' };
    const prompt = await sentPrompt(texts, 'Review this bounded source');
    expect(taskText(prompt)).toBe('Review this bounded source');
    const drafts = [request(0, prompt, { source: 'spawn' })];
    expect(lane({ drafts }).task).toBe('Review this bounded source');
  });

  it('is not misled by the same labels in the instructions or in the task', async () => {
    const texts = {
      workerInstructions: 'Example:\nTask: fake\nExpected: fake\nThen answer.',
      expectedOutput: 'Concise review',
    };
    const task = 'Check two things:\n\nTask: first\nExpected: works\n\nTask: second';
    expect(taskText(await sentPrompt(texts, task))).toBe(task);
  });

  it('returns null for another text', () => {
    expect(taskText('Please continue')).toBeNull();
    expect(taskText('Task: a\nExpected: b')).toBeNull();
    expect(taskText(workerPrompt('x').split('\nExpected: ')[0])).toBeNull();
  });
});

describe('timeScale', () => {
  const spans = (...items: [number, number][]) => items.map(([from, to]) => [at(from), at(to)] as const);
  const minutes = (count: number) => count * 60_000;

  it('keeps two short launches 8 hours apart readable', () => {
    const scale = timeScale(spans([0, 5], [485, 490]), 436);
    expect(scale.breaks).toEqual([{ x: 200, width: 36, duration: minutes(480) }]);
    expect([at(0), at(5), at(485), at(490)].map(scale.x)).toEqual([0, 200, 236, 436]);
    expect(scale.width).toBe(436);
  });

  it('collapses only idle time over 20 minutes', () => {
    expect(timeScale(spans([0, 5], [25, 30]), 400).breaks).toEqual([]);
    expect(timeScale(spans([0, 5], [25.1, 30]), 400).breaks).toHaveLength(1);
    // The order of spans does not matter, a long span covers the idle time.
    expect(timeScale(spans([50, 60], [0, 5], [1, 45]), 400).breaks).toEqual([]);
  });

  it.each([500, 9000])('is monotonic and inverse at the width %i', (width) => {
    const scale = timeScale(spans([0, 7], [40, 90], [300, 302]), width);
    let previous = -1;
    for (const [from, to] of [
      [0, 7],
      [40, 90],
      [300, 302],
    ])
      for (let minute = from; minute <= to; minute += 0.5) {
        const x = scale.x(at(minute));
        expect(x).toBeGreaterThan(previous);
        expect(Math.abs(scale.time(x) - at(minute))).toBeLessThan(2);
        previous = x;
      }
    expect(scale.x(at(-10))).toBe(0);
    expect(scale.x(at(999))).toBeCloseTo(scale.width);
    expect(scale.time(-5)).toBe(at(0));
    expect(scale.time(scale.width + 50)).toBe(at(302));
  });

  it('is safe without spans, without length and without room', () => {
    const empty = timeScale([], 300);
    expect(empty).toMatchObject({ width: 300, ticks: [], breaks: [] });
    expect([empty.x(at(1)), empty.time(10)]).toEqual([0, 0]);
    const many = Array.from({ length: 14 }, (_, index) => [at(index * 60), at(index * 60 + 5)] as const);
    for (const width of [-20, 0, 1, 40, 360])
        for (const items of [spans([3, 3]), spans([3, 3], [90, 90]), many]) {
          const scale = timeScale(items, width);
          const positions = items.flat().map(scale.x);
          expect(positions.every(Number.isFinite)).toBe(true);
          expect(positions).toEqual([...positions].sort((a, b) => a - b));
          expect(Number.isFinite(scale.time(width / 2))).toBe(true);
          expect(Math.max(...positions)).toBeLessThanOrEqual(scale.width + 1e-6);
        }
  });

  it('puts ticks on round local times, far enough apart', () => {
    for (const [items, width] of [
      [spans([0.3, 12]), 400],
      [spans([3, 95], [200, 260], [500, 506]), 700],
      [spans([10, 2000]), 500],
      [spans([0, 60 * 24 * 40]), 300],
    ] as const) {
      const { ticks, x } = timeScale(items, width);
      expect(ticks.length).toBeGreaterThan(1);
      ticks.forEach((tick, index) => {
        expect(tick.x).toBe(x(tick.time));
        if (index) expect(tick.x - ticks[index - 1].x).toBeGreaterThanOrEqual(58);
        expect(items.some(([from, to]) => tick.time >= from && tick.time <= to)).toBe(true);
      });
    }
    const times = timeScale(spans([10, 2000]), 500).ticks.map(({ time }) => new Date(time));
    expect(times.every((time) => time.getHours() % 6 === 0 && time.getMinutes() === 0)).toBe(true);
  });
});

it('builds 100 lanes with 2000 events each quickly', () => {
  const drafts = [launch(0)];
  for (let index = 0; index < 666; index++)
    drafts.push(...turn(`${index}`, index + 0.1, index + 0.9), item(index + 0.5));
  const runs = Array.from({ length: 100 }, (_, index) => activityRun(`${index}`));
  const events = Object.fromEntries(runs.map(({ workerId }) => [workerId, threadEvents(workerId!, drafts)]));
  const source: ActivityInput = { ...input([]), runs, events, now: at(700) };
  const started = performance.now();
  expect(buildMap(source).lanes[99].intervals).toHaveLength(666);
  expect(performance.now() - started).toBeLessThan(1000);
  expect(LIMIT).toBe(300_000);
});
