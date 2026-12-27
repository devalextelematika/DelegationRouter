import type {
  ActivityEvent,
  ActivityInput,
  ActivityMap,
  ActivityRun,
  Interval,
  Lane,
  LaneReason,
  LaneState,
  LiveThread,
  Mark,
  SilenceCandidate,
  TimeScale,
} from './activity-types.js';

/** Waiting and silence longer than this are marked. */
export const LIMIT = 5 * 60_000;

/** The stored events the lane states are computed from. */
export const STATE_EVENTS = [
  'client/turn/requested',
  'client/turn/rejected',
  'turn/started',
  'turn/completed',
  'system/interaction/lifecycle',
  'system/permissionGrant/lifecycle',
  'system/userQuestion/lifecycle',
  'system/thread/interrupted',
  'system/error',
] as const;

/** Ledger states that count against the profile limit. */
const OCCUPYING = ['reserved', 'starting', 'running', 'unknown', 'legacy_unresolved'];
const OUTCOME_NOTICES = ['child-completed', 'child-failed', 'child-interrupted', 'child-outcome-batch'];

type Span = readonly [from: number, to: number];
type Status = { state: LaneState; reason: LaneReason | null };
type Turn = {
  id: string | null;
  from: number;
  to: number | null;
  /** The event that ended the turn. */
  endSeq: number | null;
  /** The recorded status; null while the turn is open or its end is not recorded. */
  outcome: string | null;
  hostLost: boolean;
  error: string | null;
  /** A wait without its own end lasts as long as the turn. */
  waits: { from: number; to: number | null }[];
};
type History = {
  turns: Turn[];
  /** Turns of agents nested inside the provider. */
  nested: Set<string>;
  /** Unanswered approvals and questions of the open turn. */
  pending: Set<string>;
  /** A message sent while no turn was open and not taken by a turn yet. */
  request: string | null;
  rejection: string | null;
  error: string | null;
  lastAt: number | null;
};
/** Where a turn without a recorded end stops at the shown moment. */
type End = { to: number; open: boolean };

const text = (value: unknown) => (typeof value === 'string' ? value : null);
const record = (value: unknown) =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** `known` must come from this function: it is sorted by seq and has no duplicates. */
export function mergeEvents(
  known: readonly ActivityEvent[],
  added: readonly ActivityEvent[],
): readonly ActivityEvent[] {
  const bySeq = new Map(known.map((event) => [event.seq, event]));
  for (const event of added) if (!bySeq.has(event.seq)) bySeq.set(event.seq, event);
  return bySeq.size === known.length ? known : [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

const emptyHistory = (): History => ({
  turns: [],
  nested: new Set(),
  pending: new Set(),
  request: null,
  rejection: null,
  error: null,
  lastAt: null,
});

function openTurn(history: History) {
  const turn = history.turns.at(-1);
  return turn?.to === null ? turn : undefined;
}

function beginTurn(history: History, id: string | null, from: number) {
  const turn: Turn = { id, from, to: null, endSeq: null, outcome: null, hostLost: false, error: null, waits: [] };
  history.turns.push(turn);
  history.request = history.rejection = null;
  return turn;
}

function endTurn(history: History, turn: Turn, to: number, outcome: string | null) {
  turn.to = to;
  turn.outcome = outcome;
  turn.error = history.error;
  history.pending.clear();
}

function applyCompletion(history: History, event: ActivityEvent) {
  const id = event.scope.turnId ?? null;
  let turn = openTurn(history);
  if (turn ? id !== null && id !== turn.id : id === null || history.nested.has(id)) return;
  // An interrupted turn may also get its own completion later.
  const last = history.turns.at(-1);
  if (!turn && last?.id === id) {
    last.endSeq = event.seq;
    return;
  }
  turn ??= beginTurn(history, id, event.createdAt);
  endTurn(history, turn, event.createdAt, text(event.data.status));
  turn.endSeq = event.seq;
  turn.error = text(record(event.data.error).message) ?? turn.error;
}

function applyInterruption(history: History, event: ActivityEvent) {
  const hostLost = event.data.cause === 'host-connection-lost' || event.data.reason === 'host-removed';
  let turn = openTurn(history);
  if (!turn && history.request !== null) turn = beginTurn(history, null, event.createdAt);
  if (turn) endTurn(history, turn, event.createdAt, 'interrupted');
  else turn = history.turns.at(-1);
  if (turn?.outcome === 'interrupted') turn.hostLost ||= hostLost;
}

function applyInteraction(history: History, event: ActivityEvent) {
  const turn = openTurn(history);
  const interaction = record(event.data.interaction);
  const id = text(interaction.id) ?? text(event.data.interactionId);
  const status = interaction.status ?? event.data.status;
  if (!turn || id === null) return;
  if (status === 'pending') {
    if (!history.pending.size) turn.waits.push({ from: event.createdAt, to: null });
    history.pending.add(id);
  } else if (status === 'resolved' || status === 'interrupted') {
    if (history.pending.delete(id) && !history.pending.size) turn.waits.at(-1)!.to = event.createdAt;
  }
}

/** Adds the next event by seq to the history of one thread. */
function applyEvent(history: History, event: ActivityEvent) {
  const open = openTurn(history);
  switch (event.type) {
    case 'client/turn/requested':
      if (open) break;
      history.request = text(event.data.requestId) ?? '';
      history.rejection = history.error = null;
      break;
    case 'client/turn/rejected':
      if (history.request === null || history.request !== event.data.requestId) break;
      history.request = null;
      history.rejection = text(event.data.message) ?? '';
      break;
    case 'turn/started': {
      const id = event.scope.turnId ?? null;
      if (event.data.parentToolCallId) {
        if (id !== null) history.nested.add(id);
        break;
      }
      if (open) endTurn(history, open, history.lastAt ?? open.from, null);
      beginTurn(history, id, event.createdAt);
      history.error = null;
      break;
    }
    case 'turn/completed':
      applyCompletion(history, event);
      break;
    case 'system/thread/interrupted':
      applyInterruption(history, event);
      break;
    case 'system/interaction/lifecycle':
    case 'system/permissionGrant/lifecycle':
    case 'system/userQuestion/lifecycle':
      applyInteraction(history, event);
      break;
    case 'system/error':
      history.error = text(event.data.message);
      break;
  }
  history.lastAt = event.createdAt;
}

function readHistory(events: readonly ActivityEvent[]) {
  const history = emptyHistory();
  for (const event of events) applyEvent(history, event);
  return history;
}

const status = (state: LaneState, reason: LaneReason | null = null): Status => ({ state, reason });

/** How the last turn ended according to the events. */
function endedStatus(history: History): Status {
  const turn = history.turns.at(-1);
  if (!turn) return history.rejection === null ? status('unknown') : status('fail', 'failed');
  if (turn.outcome === 'completed') return status('done');
  if (turn.outcome === 'failed') return status('fail', 'failed');
  if (turn.outcome === 'interrupted') return status('fail', turn.hostLost ? 'host-lost' : 'stopped');
  return status('unknown');
}

/** Whether the Router record describes the last turn. A later turn on another model leaves the record as it was. */
function isSettled({ outcome, result }: ActivityRun, thread: LiveThread | undefined, history: History) {
  const { turns } = history;
  if (openTurn(history) || history.request !== null) return false;
  if (outcome === null) return result !== null && turns.length <= 1;
  if (turns.length) return turns.at(-1)!.endSeq === outcome.seq;
  return !thread || thread.statusChangedAt <= outcome.at;
}

const recordedTurn = ({ outcome }: ActivityRun, { turns }: History) =>
  outcome === null ? turns.at(-1) : turns.find(({ endSeq }) => endSeq === outcome.seq);

/** Joins the events with the Router record. The record replaces missing events and may refuse a completed turn. */
function outcomeStatus(run: ActivityRun, history: History, settled: boolean): Status {
  const ended = endedStatus(history);
  if (!settled || run.executionState !== 'finished') return ended;
  const { status: recorded } = run.outcome ?? {};
  if (ended.state === 'unknown' && !history.turns.length) {
    if (recorded === 'failed') return status('fail', 'failed');
    if (recorded === 'interrupted') return status('fail', 'stopped');
  } else if (ended.state !== 'done') return ended;
  return recorded === 'completed' && run.resultState === 'error' ? status('fail', 'rejected') : status('done');
}

/** What BB last reported about the Worker, whether or not the client is still connected. */
function knownStatus(thread: LiveThread | undefined, history: History, ended: Status): Status {
  if (!thread) return ended;
  if (thread.runtimeStatus === 'waiting-for-host') return status('lost');
  if (thread.hasPendingInteraction) return status('wait', 'approval');
  if (thread.status === 'pending' || thread.status === 'starting' || thread.runtimeStatus === 'provisioning')
    return status('start');
  // A message may wait behind a running turn: the Worker still works.
  if (thread.status === 'active' || thread.status === 'stopping') return status('run');
  if (thread.queuedWork === 'waiting') return status('wait', 'queue');
  if (thread.status !== 'idle' && thread.status !== 'error') return status('unknown');
  if (thread.activity.backgroundAgents > 0) return status('wait', 'background');
  if (ended.state === 'fail') return ended;
  return thread.status === 'error' ? status('fail', 'failed') : status('done');
}

function presentStatus(
  thread: LiveThread | undefined,
  connected: boolean,
  history: History,
  ended: Status,
): Status {
  const known = knownStatus(thread, history, ended);
  // Without a connection finished work stays finished; anything unfinished cannot be confirmed.
  const unfinished = ['run', 'wait', 'start'].includes(known.state) || openTurn(history) !== undefined;
  return !connected && unfinished ? status('lost') : known;
}

function pastStatus(history: History, hasEvents: boolean, ended: Status): Status {
  if (openTurn(history)) return history.pending.size ? status('wait', 'approval') : status('run');
  if (history.request !== null || (history.lastAt === null && hasEvents)) return status('start');
  return ended;
}

function statusWithoutWorker(run: ActivityRun): Status {
  if (run.executionState === 'not_started') return status('fail', 'not-started');
  if (run.executionState === 'reserved' || run.executionState === 'starting') return status('start');
  return status('unknown');
}

function presentEnd(state: LaneState, thread: LiveThread | undefined, history: History, at: number): End {
  const last = history.lastAt ?? at;
  // Without a connection only an unanswered request is known to last; work is known up to the last event.
  if (state === 'lost') return { to: history.pending.size ? at : last, open: true };
  const free = !thread || thread.status === 'idle' || thread.status === 'error' || state === 'unknown';
  return free ? { to: last, open: false } : { to: at, open: true };
}

function turnIntervals(turn: Turn, end: End, silences: readonly Span[]): Interval[] {
  const to = turn.to ?? end.to;
  const parts: Interval[] = [];
  let from = turn.from;
  const add = (kind: Interval['kind'], until: number) => {
    if (until > from) parts.push({ from, to: until, kind, open: false });
    from = until;
  };
  const addRun = (until: number) => {
    const start = from;
    for (const silence of silences) {
      const quietFrom = Math.max(start, silence[0]),
        quietTo = Math.min(until, silence[1]);
      if (quietTo - quietFrom <= LIMIT) continue;
      add('run', quietFrom);
      add('quiet', quietTo);
    }
    add('run', until);
  };
  for (const wait of turn.waits) {
    addRun(wait.from);
    add('wait', wait.to ?? to);
  }
  addRun(to);

  const open = turn.to === null && end.open;
  const waiting = turn.waits.at(-1)?.to === null;
  let last = parts.at(-1);
  // A turn or a wait may begin or end exactly at the shown moment.
  if (!last || (open && (last.kind === 'wait') !== waiting)) {
    last = { from: to, to, kind: waiting ? 'wait' : 'run', open };
    parts.push(last);
  }
  last.open = open;
  if (turn.outcome === null && !open) last.unconfirmed = true;
  return parts;
}

const threadIntervals = (history: History, end: End, silences: readonly Span[]) =>
  history.turns.flatMap((turn) => turnIntervals(turn, end, silences));

/** Sorts spans and joins those with a gap up to `gap`. */
function joinSpans(spans: readonly Span[], gap: number) {
  const joined: [number, number][] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && from - last[1] <= gap) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
}
// Neighbouring silences share an event, so only a real overlap joins them.
const orderedSilences = (spans: readonly Span[] | undefined) => joinSpans(spans ?? [], -1);

/** Messages the thread accepted. An automatic retry counts only in place of a rejected original. */
function sentMessages(events: readonly ActivityEvent[]) {
  const rejected = new Set<unknown>();
  for (const event of events) if (event.type === 'client/turn/rejected') rejected.add(event.data.requestId);
  return events.filter(
    ({ type, data }) =>
      type === 'client/turn/requested' &&
      !rejected.has(data.requestId) &&
      (!data.retryOfRequestId || rejected.has(data.retryOfRequestId)),
  );
}

/** The spawn request carries no sender; the Router record proves that the Manager made it. */
const isLaunch = ({ data }: ActivityEvent, managerId: string) =>
  data.source === 'spawn' || (data.senderThreadId === managerId && data.initiator !== 'system');

/** Times of the outcome notices the Manager received, by Worker thread. */
function noticeTimes(events: readonly ActivityEvent[]) {
  const times = new Map<string, number[]>();
  for (const { createdAt, data } of sentMessages(events)) {
    if (!OUTCOME_NOTICES.includes(text(data.systemMessageKind) ?? '')) continue;
    const subject = record(data.systemMessageSubject);
    const named = [subject, ...list(subject.outcomes).map(record)].map((item) => text(item.threadId));
    for (const id of new Set(named)) {
      if (id === null) continue;
      const known = times.get(id);
      if (known) known.push(createdAt);
      else times.set(id, [createdAt]);
    }
  }
  return times;
}

function launchPrompt(events: readonly ActivityEvent[]) {
  const request = events.find((event) => event.type === 'client/turn/requested');
  const input = list(request?.data.input).map(record);
  return text(input.find((item) => item.type === 'text')?.text);
}

/**
 * The task inside the Worker prompt built by `execute` in server.ts.
 * Limit: a "Task: " line in the profile output requirements or an "Expected: " line in the expected
 * output adds text around the task; the task itself is never cut.
 */
export function taskText(prompt: string): string | null {
  const profileEnd = prompt.indexOf('\nProfile output requirements: ');
  const label = '\nTask: ';
  const from = profileEnd < 0 ? -1 : prompt.indexOf(label, profileEnd);
  const to = prompt.lastIndexOf('\nExpected: ');
  return from < 0 || to <= from ? null : prompt.slice(from + label.length, to);
}

function laneMarks(lane: Lane, history: History): Mark[] {
  const marks: Mark[] = [];
  const runId = lane.run.id;
  const resumed = lane.state === 'run' || lane.state === 'start' || lane.reason === 'approval';
  if (lane.state === 'fail' || (endedStatus(history).state === 'fail' && !resumed)) {
    const at = history.turns.at(-1)?.to ?? lane.lastEventAt ?? lane.run.createdAt;
    const { reason } = lane.state === 'fail' ? lane : endedStatus(history);
    marks.push({ runId, kind: 'fail', reason, from: at, to: at, open: false });
  }
  for (const { kind, from, to, open } of lane.intervals)
    if (kind !== 'run' && to - from > LIMIT) marks.push({ runId, kind, reason: null, from, to, open });
  return marks;
}

/** The clocks of BB and of the browser may differ. */
function presentMoment(input: ActivityInput) {
  let at = input.now;
  for (const events of Object.values(input.events))
    for (const event of events) at = Math.max(at, event.createdAt);
  for (const time of Object.values(input.toolDeliveries).flat()) at = Math.max(at, time);
  for (const run of input.runs) at = Math.max(at, run.createdAt);
  return at;
}

type View = { input: ActivityInput; at: number; live: boolean };

function eventsAt({ input, at, live }: View, threadId: string) {
  const events = mergeEvents([], input.events[threadId] ?? []);
  return live ? events : events.filter((event) => event.createdAt <= at);
}

/** The Router, not the Worker, gave the reason. */
const isRefusal = (reason: LaneReason | null) => reason === 'not-started' || reason === 'rejected';

function buildLane(view: View, run: ActivityRun, notices: Map<string, number[]>) {
  const { input, at, live } = view;
  const { workerId } = run;
  const events = workerId === null ? [] : eventsAt(view, workerId);
  const history = readHistory(events);
  const thread = live && workerId !== null ? input.live[workerId] : undefined;
  const settled = isSettled(run, thread, history);
  let shown: Status;
  if (workerId === null) shown = statusWithoutWorker(run);
  else if (live) shown = presentStatus(thread, input.connected, history, outcomeStatus(run, history, settled));
  else {
    const ended = history.turns.length ? outcomeStatus(run, history, settled) : endedStatus(history);
    shown = pastStatus(history, !!input.events[workerId]?.length, ended);
  }
  const { state, reason } = shown;

  const end = live ? presentEnd(state, thread, history, at) : { to: at, open: true };
  const silences = orderedSilences(workerId === null ? [] : input.silences[workerId]);
  const noticed = (workerId !== null && notices.get(workerId)) || [];
  const answered = (input.toolDeliveries[run.id] ?? []).filter((time) => time <= at);
  const failure = history.turns.at(-1)?.error ?? history.error ?? history.rejection;
  const prompt = launchPrompt(events);
  const lane: Lane = {
    run,
    state,
    reason,
    intervals: threadIntervals(history, end, silences),
    launches: sentMessages(events)
      .filter((event) => isLaunch(event, input.managerId))
      .map((event) => event.createdAt),
    // A notice may follow the tool answer that already brought the result.
    deliveries: [...answered, ...noticed].sort((a, b) => a - b),
    error: state !== 'fail' ? null : isRefusal(reason) ? run.diagnostic : failure || null,
    task: prompt === null ? null : (taskText(prompt) ?? prompt),
    lastEventAt: history.lastAt,
    lastActionAt: events.at(-1)?.type.startsWith('item/') ? history.lastAt : null,
    settled,
    recordedEnd: recordedTurn(run, history)?.to ?? null,
    occupied: OCCUPYING.includes(run.executionState),
  };
  return { lane, marks: laneMarks(lane, history) };
}

function managerIntervals({ input, at, live }: View, events: readonly ActivityEvent[]) {
  const history = readHistory(events);
  const lost = live && !input.connected;
  const end = { to: lost ? (history.lastAt ?? at) : at, open: true };
  return threadIntervals(history, end, orderedSilences(input.silences[input.managerId]));
}

/** Without `moment` the map shows the present, otherwise only what was known at that moment. */
export function buildMap(input: ActivityInput, moment?: number): ActivityMap {
  const at = moment ?? presentMoment(input);
  const view = { input, at, live: moment === undefined };
  const managerEvents = eventsAt(view, input.managerId);
  const notices = noticeTimes(managerEvents);
  const built = input.runs.filter((run) => run.createdAt <= at).map((run) => buildLane(view, run, notices));
  return {
    at,
    live: view.live,
    manager: managerIntervals(view, managerEvents),
    lanes: built.map(({ lane }) => lane),
    marks: built.flatMap(({ marks }) => marks),
  };
}

/** Long spans without known events inside open turns; other stored events may still fill them. */
export function silenceCandidates(
  events: readonly ActivityEvent[],
  now: number,
  running: boolean,
): SilenceCandidate[] {
  const ordered = mergeEvents([], events);
  const history = emptyHistory();
  const found: SilenceCandidate[] = [];
  ordered.forEach((event, index) => {
    applyEvent(history, event);
    const next = ordered[index + 1];
    if (!openTurn(history) || history.pending.size || (!next && !running)) return;
    const to = next?.createdAt ?? now;
    if (to - event.createdAt > LIMIT)
      found.push({ from: event.createdAt, to, afterSeq: event.seq, beforeSeq: next?.seq ?? null });
  });
  return found;
}

const MINUTE = 60_000;
const IDLE = 20 * MINUTE;
const BREAK_WIDTH = 36;
const TICK_GAP = 58;
const TICK_MINUTES = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];

type Piece = { from: number; to: number; x: number; width: number; idle: boolean };

function scaleTicks(pieces: readonly Piece[], perMs: number, x: (time: number) => number) {
  const step = MINUTE * (TICK_MINUTES.find((minutes) => minutes * MINUTE * perMs >= TICK_GAP) ?? 1440);
  const ticks: TimeScale['ticks'] = [];
  for (const piece of pieces) {
    if (piece.idle) continue;
    // Round local time, so that long steps fall on local hours and midnight.
    const zone = new Date(piece.from).getTimezoneOffset() * MINUTE;
    for (let time = Math.ceil((piece.from - zone) / step) * step + zone; time <= piece.to; time += step) {
      const position = x(time);
      const last = ticks.at(-1);
      if (!last || position - last.x >= TICK_GAP) ticks.push({ x: position, time });
    }
  }
  return ticks;
}

/** Maps time to pixels. Idle time over 20 minutes takes a break of constant width. */
export function timeScale(spans: readonly Span[], width: number): TimeScale {
  const active = joinSpans(spans, IDLE);
  const room = Math.max(1, width);
  const breakCount = Math.max(0, active.length - 1);
  // In a narrow map all breaks shrink equally and leave half of the width to the work.
  const breakWidth = Math.min(BREAK_WIDTH, room / 2 / Math.max(1, breakCount));
  const duration = active.reduce((sum, [from, to]) => sum + to - from, 0);
  const perMs = duration > 0 ? (room - breakWidth * breakCount) / duration : 0;

  const pieces: Piece[] = [];
  let end = 0;
  const addPiece = (from: number, to: number, pieceWidth: number, idle: boolean) => {
    pieces.push({ from, to, x: end, width: pieceWidth, idle });
    end += pieceWidth;
  };
  active.forEach(([from, to], index) => {
    if (index) addPiece(active[index - 1][1], from, breakWidth, true);
    addPiece(from, to, (to - from) * perMs, false);
  });
  const share = (value: number, from: number, size: number) =>
    size > 0 ? Math.min(1, Math.max(0, (value - from) / size)) : 0;
  const x = (time: number) => {
    const piece = pieces.find((item) => time <= item.to) ?? pieces.at(-1);
    return piece ? piece.x + piece.width * share(time, piece.from, piece.to - piece.from) : 0;
  };
  return {
    width: room,
    breaks: pieces
      .filter((piece) => piece.idle)
      .map((piece) => ({ x: piece.x, width: piece.width, duration: piece.to - piece.from })),
    ticks: scaleTicks(pieces, perMs, x),
    x,
    time(position) {
      const piece = pieces.find((item) => position <= item.x + item.width) ?? pieces.at(-1);
      return piece ? piece.from + (piece.to - piece.from) * share(position, piece.x, piece.width) : 0;
    },
  };
}
