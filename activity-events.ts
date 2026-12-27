import type { useSdk } from '@get-bb/plugin-sdk/app';
import { mergeEvents, silenceCandidates, STATE_EVENTS } from './activity-model.js';
import type { ActivityEvent, SilenceCandidate } from './activity-types.js';

/** Reads the stored events of BB threads for all open maps of this page. Knows nothing about React. */

type Sdk = ReturnType<typeof useSdk>;
/** All that the map uses of the BB client. */
export type EventsClient = {
  threads: { events: Pick<Sdk['threads']['events'], 'list'> };
  subscribe?: Sdk['subscribe'];
};
type ListArgs = Parameters<Sdk['threads']['events']['list']>[0];
type EventTypes = NonNullable<ListArgs['types']>;
type EventRow = Awaited<ReturnType<Sdk['threads']['events']['list']>>[number];
type ThreadSignal = Extract<Parameters<Parameters<Sdk['subscribe']>[0]['callback']>[0], { entity: 'thread' }>;

/** BB refuses larger pages. */
const PAGE_SIZE = 100;
const MAX_LAYER_EVENTS = 20 * PAGE_SIZE;
const MAX_ANSWER_PAGES = 2;
const MAX_READERS = 4;
const READ_GAP = 1000;
/** Even with signals: BB does not tell the interface which ones were lost. */
const MAX_AGE = 60_000;
/** The first of the pauses after failed reads, each next one is twice as long. */
const RETRY_DELAY = 15_000;
const MAX_RETRIES = 5;

const START_EVENTS: EventTypes = ['item/started'];
const ANSWER_EVENTS: EventTypes = ['item/completed'];
/** BB later removes the delta and progress events, so they cannot prove or disprove a silence. */
const LASTING_EVENTS: EventTypes = [
  ...STATE_EVENTS,
  'item/started',
  'item/completed',
  'item/backgroundTask/completed',
  'item/delegation/completed',
];

/** How far one kind of events was read. */
type Cursor = { seq?: number; count: number; full: boolean };
const START: Cursor = { count: 0, full: false };

type ThreadHistory = {
  /** State events with their data, other events only with time and type. */
  events: readonly ActivityEvent[];
  states: Cursor;
  /** Read only after the first long gap between state events. */
  starts: Cursor | null;
  /** Closed gaps already searched for all lasting events. */
  searched: readonly (readonly [afterSeq: number, beforeSeq: number])[];
  /** The last known event when the open gap was searched. */
  openSince: number | null;
  /** Proven tool answers to this Manager by run id. */
  deliveries: Readonly<Record<string, readonly number[]>>;
  /** Searches for a tool answer: null when done, otherwise the seq to go on from. */
  answered: Readonly<Record<string, number | null>>;
};
const EMPTY: ThreadHistory = {
  events: [],
  states: START,
  starts: null,
  searched: [],
  openSince: null,
  deliveries: {},
  answered: {},
};

/** What the map sees of a thread after at least one read. */
export type ThreadView = {
  history: ThreadHistory;
  /** The last read failed, `history` holds what was read before. */
  failed: boolean;
  /** Some events exceed the reading limit. */
  truncated: boolean;
  /** When the view changed, never earlier than its events. */
  at: number;
  revision: number;
};

/** Looks for the tool answer that returned the outcome of a turn to the Manager. */
export type AnswerSearch = {
  runId: string;
  workerId: string;
  endedAt: number;
  /** The first notice after the turn. Later answers prove nothing new. */
  noticedAt: number | null;
};

type ReadJob = {
  list(types: EventTypes, afterSeq?: number, beforeSeq?: number | null): Promise<EventRow[]>;
  known: ThreadHistory;
  /** Signals may have been missed: check that the history was not rewritten. */
  verify: boolean;
  /** Silences are searched in Worker threads only. */
  silences: boolean;
  isRunning(): boolean;
  answers: readonly AnswerSearch[];
};

const NO_DATA = {};

function toEvent({ threadId, seq, createdAt, type, data, scope }: EventRow): ActivityEvent {
  // Item events hold command outputs of any size, the map needs only their time.
  return { threadId, seq, createdAt, type, scope, data: type.startsWith('item/') ? NO_DATA : { ...data } };
}

async function readLayer(
  list: ReadJob['list'],
  types: EventTypes,
  { seq, count, full }: Cursor,
  beforeSeq: number | null = null,
) {
  const events: ActivityEvent[] = [];
  while (!full) {
    const page = await list(types, seq, beforeSeq);
    events.push(...page.map(toEvent));
    seq = page.at(-1)?.seq ?? seq;
    count += page.length;
    if (page.length < PAGE_SIZE) break;
    full = count >= MAX_LAYER_EVENTS;
  }
  return { events, cursor: { seq, count, full } };
}

/** Reads new state events. A rewritten history is read from the beginning. */
async function readStates({ list, known, verify }: ReadJob): Promise<ThreadHistory> {
  const { states } = known;
  const last = verify && !states.full && known.events.find((event) => event.seq === states.seq);
  // The last known event is read once more: it is missing after a rewrite.
  const from = last ? { ...states, seq: last.seq - 1, count: states.count - 1 } : states;
  let { events, cursor } = await readLayer(list, STATE_EVENTS, from);
  if (last && (events[0]?.seq !== last.seq || events[0].createdAt !== last.createdAt)) {
    known = EMPTY;
    ({ events, cursor } = await readLayer(list, STATE_EVENTS, START));
  }
  return { ...known, states: cursor, events: mergeEvents(known.events, events) };
}

function gapsIn({ events, starts }: ThreadHistory, now: number, running: boolean) {
  const gaps = silenceCandidates(events, now, running);
  const limit = starts?.full ? starts.seq! : null;
  // Beyond the reading limit nothing is known about a gap.
  return limit === null ? gaps : gaps.filter(({ beforeSeq }) => beforeSeq !== null && beforeSeq <= limit);
}

function isSearched({ searched, openSince }: ThreadHistory, { afterSeq, beforeSeq }: SilenceCandidate) {
  if (beforeSeq === null) return openSince === afterSeq;
  return searched.some(([from, to]) => from <= afterSeq && beforeSeq <= to);
}

/** Gaps in which BB stores no events of any kind. An open one lasts until `now`. */
export function verifiedSilences(history: ThreadHistory, now: number, running: boolean) {
  return gapsIn(history, now, running)
    .filter((gap) => isSearched(history, gap))
    .map(({ from, to }) => [from, to] as const);
}

async function searchSilences(
  { list, isRunning }: ReadJob,
  history: ThreadHistory,
  save: (history: ThreadHistory) => void,
) {
  const gaps = () => gapsIn(history, Date.now(), isRunning());
  const first = gaps().find((gap) => !isSearched(history, gap));
  // Starts of a running thread are followed further, so that its last event stays fresh.
  if (!first && !(history.starts && isRunning())) return;
  const starts = await readLayer(list, START_EVENTS, history.starts ?? { ...START, seq: first?.afterSeq });
  history = { ...history, starts: starts.cursor, events: mergeEvents(history.events, starts.events) };
  save(history);

  for (const gap of gaps()) {
    const { afterSeq, beforeSeq } = gap;
    if (beforeSeq !== null && isSearched(history, gap)) continue;
    const inside = await readLayer(list, LASTING_EVENTS, { ...START, seq: afterSeq }, beforeSeq);
    const events = mergeEvents(history.events, inside.events);
    const last = events.at(-1)!.seq;
    const until = beforeSeq ?? last;
    history = {
      ...history,
      events,
      searched: until > afterSeq ? [...history.searched, [afterSeq, until]] : history.searched,
      openSince: beforeSeq === null ? last : history.openSince,
    };
    save(history);
  }
}

function isAnswer({ data }: EventRow, workerId: string) {
  const { item } = data as { item?: { type?: unknown; tool?: unknown; result?: unknown } };
  if (item?.type !== 'toolCall' || !/delegate_(agent|research)$/.test(String(item.tool))) return false;
  // Large answers of other Workers are not parsed.
  if (typeof item.result !== 'string' || !item.result.includes(workerId)) return false;
  try {
    const result = JSON.parse(item.result) as { workerThreadId?: unknown; status?: unknown } | null;
    return result?.workerThreadId === workerId && result.status !== 'pending';
  } catch {
    return false;
  }
}

async function findAnswer(
  list: ReadJob['list'],
  { workerId, endedAt }: AnswerSearch,
  afterSeq: number | undefined,
  beforeSeq: number | undefined,
): Promise<{ time: number } | { afterSeq: number | null }> {
  for (let page = 0; page < MAX_ANSWER_PAGES; page += 1) {
    const rows = await list(ANSWER_EVENTS, afterSeq, beforeSeq);
    const answer = rows.find((row) => row.createdAt >= endedAt && isAnswer(row, workerId));
    if (answer) return { time: answer.createdAt };
    afterSeq = rows.at(-1)?.seq ?? afterSeq ?? 0;
    if (rows.length < PAGE_SIZE) return { afterSeq };
  }
  return { afterSeq: null };
}

const answerKey = ({ runId, endedAt }: AnswerSearch) => `${runId}:${endedAt}`;

async function searchAnswers(
  { list, answers }: ReadJob,
  history: ThreadHistory,
  save: (history: ThreadHistory) => void,
) {
  for (const search of answers) {
    const key = answerKey(search);
    const known = history.answered[key];
    if (known === null) continue;
    const before = history.events.filter((event) => event.createdAt <= search.endedAt).at(-1)?.seq;
    const { noticedAt } = search;
    const notice = history.events.find(({ createdAt }) => noticedAt !== null && createdAt >= noticedAt)?.seq;
    const found = await findAnswer(list, search, known ?? before, notice);
    // BB may store the answer a moment after the Router marks the run as issued. Until a notice or the
    // end of the Manager turn a failed search goes on with the next read.
    const last = history.events.at(-1);
    const closed = last?.type === 'turn/completed' || last?.type === 'system/thread/interrupted';
    const over = notice !== undefined || (closed && before !== last.seq);
    const { deliveries, answered } = history;
    history =
      'time' in found
        ? {
            ...history,
            deliveries: { ...deliveries, [search.runId]: [...(deliveries[search.runId] ?? []), found.time] },
            answered: { ...answered, [key]: null },
          }
        : { ...history, answered: { ...answered, [key]: over ? null : found.afterSeq } };
    save(history);
  }
}

async function readThread(job: ReadJob, save: (history: ThreadHistory) => void) {
  const history = await readStates(job);
  save(history);
  if (job.silences) await searchSilences(job, history, save);
  await searchAnswers(job, history, save);
}

type Entry = {
  threadId: string;
  client: EventsClient | null;
  history: ThreadHistory;
  view: ThreadView | null;
  watchers: number;
  unsubscribe: (() => void) | null;
  silences: boolean;
  running: boolean;
  /** The live state, null until the first report. */
  status: string | null;
  answers: readonly AnswerSearch[];
  verify: boolean;
  /** Waits for its turn or reads. */
  busy: boolean;
  /** Set while the thread is being read. */
  reading: AbortController | null;
  /** Something changed during the read. */
  again: boolean;
  readAt: number;
  /** The last read that also looked for a rewritten history. */
  verifiedAt: number;
  /** The wait before the next read. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Failed reads in a row. */
  failures: number;
  retry: ReturnType<typeof setTimeout> | undefined;
};

export function createEventReader() {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const queue: Entry[] = [];
  let readers = 0;
  let revision = 0;

  function entryOf(threadId: string) {
    let entry = entries.get(threadId);
    if (!entry) {
      entry = {
        threadId,
        client: null,
        history: EMPTY,
        view: null,
        watchers: 0,
        unsubscribe: null,
        silences: false,
        running: false,
        status: null,
        answers: [],
        verify: false,
        busy: false,
        reading: null,
        again: false,
        readAt: 0,
        verifiedAt: 0,
        timer: undefined,
        failures: 0,
        retry: undefined,
      };
      entries.set(threadId, entry);
    }
    return entry;
  }

  function publish(entry: Entry, failed: boolean) {
    const { history, view } = entry;
    const shown = ['events', 'searched', 'openSince', 'deliveries'] as const;
    // Most checks find nothing new, and then the maps need no redraw.
    if (view?.failed === failed && shown.every((key) => view.history[key] === history[key])) return;
    let at = Date.now();
    for (const event of history.events) at = Math.max(at, event.createdAt);
    for (const time of Object.values(history.deliveries).flat()) at = Math.max(at, time);
    const truncated = history.states.full || history.starts?.full === true;
    revision += 1;
    entry.view = { history, failed, truncated, at, revision };
    for (const listener of listeners) listener();
  }

  /** Asks for a read, at most one per second and thread. */
  function request(entry: Entry) {
    if (!entry.client) return;
    if (entry.reading) entry.again = true;
    if (entry.busy) return;
    entry.busy = true;
    const wait = entry.readAt + READ_GAP - Date.now();
    if (wait > 0) entry.timer = setTimeout(enqueue, wait, entry);
    else enqueue(entry);
  }

  function enqueue(entry: Entry) {
    queue.push(entry);
    startReads();
  }

  function startReads() {
    while (readers < MAX_READERS && queue.length) void read(queue.shift()!);
  }

  async function read(entry: Entry) {
    const { client, threadId, verify } = entry;
    const abort = new AbortController();
    const { signal } = abort;
    readers += 1;
    entry.reading = abort;
    entry.readAt = Date.now();
    if (verify) entry.verifiedAt = entry.readAt;
    entry.verify = false;
    clearTimeout(entry.retry);
    const list: ReadJob['list'] = async (types, afterSeq, beforeSeq) => {
      signal.throwIfAborted();
      return client!.threads.events.list({
        threadId,
        types,
        limit: PAGE_SIZE,
        signal,
        ...(afterSeq !== undefined && { afterSeq }),
        ...(typeof beforeSeq === 'number' && { beforeSeq }),
      });
    };
    const { history: known, silences, answers } = entry;
    try {
      const isRunning = () => entry.running;
      await readThread({ list, known, verify, silences, answers, isRunning }, (history) => {
        // A read that began before a rewrite or a release must not write back.
        signal.throwIfAborted();
        entry.history = history;
        publish(entry, false);
      });
      entry.failures = 0;
    } catch {
      entry.verify ||= verify;
      if (!signal.aborted) {
        publish(entry, true);
        if (entry.failures < MAX_RETRIES)
          entry.retry = setTimeout(request, RETRY_DELAY * 2 ** entry.failures, entry);
        entry.failures += 1;
      }
    } finally {
      readers -= 1;
      entry.reading = null;
      entry.busy = false;
      if (entry.again) {
        entry.again = false;
        request(entry);
      }
      startReads();
    }
  }

  function onSignal(entry: Entry, { changes, metadata }: ThreadSignal) {
    if (changes.includes('history-rewritten')) {
      entry.history = EMPTY;
      entry.reading?.abort();
      request(entry);
      return;
    }
    if (!changes.includes('events-appended')) return;
    // Item events come with every action. They matter at once only when they end a shown silence,
    // otherwise `checkGaps` reads them once a minute.
    const silent = gapsIn(entry.history, Date.now(), entry.running).some(({ beforeSeq }) => beforeSeq === null);
    const relevant: readonly string[] = entry.silences && silent ? LASTING_EVENTS : STATE_EVENTS;
    if (!metadata?.eventTypes || metadata.eventTypes.some((type) => relevant.includes(type))) request(entry);
  }

  /** Null when this BB gives no signals to the interface; then `poll` replaces them. */
  function subscribeTo(client: EventsClient, entry: Entry) {
    if (typeof client.subscribe !== 'function') return null;
    try {
      return client.subscribe({
        event: 'thread:changed',
        threadId: entry.threadId,
        callback: (signal) => onSignal(entry, signal),
      });
    } catch {
      return null;
    }
  }

  function stop(entry: Entry) {
    if (entry.watchers || !entry.client) return;
    entry.client = null;
    entry.unsubscribe?.();
    entry.unsubscribe = null;
    entry.again = false;
    clearTimeout(entry.timer);
    clearTimeout(entry.retry);
    entry.failures = 0;
    const queued = queue.indexOf(entry);
    if (queued >= 0) queue.splice(queued, 1);
    if (entry.reading) entry.reading.abort();
    else entry.busy = false;
  }

  function refresh(threadIds: readonly string[]) {
    for (const entry of threadIds.map(entryOf)) {
      entry.verify = true;
      request(entry);
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    view: (threadId: string) => entries.get(threadId)?.view ?? null,

    /** Reads a thread and follows its changes until the returned function is called. */
    watch(client: EventsClient, threadId: string, silences: boolean) {
      const entry = entryOf(threadId);
      entry.silences ||= silences;
      entry.watchers += 1;
      if (!entry.client) {
        entry.client = client;
        entry.unsubscribe = subscribeTo(client, entry);
        refresh([threadId]);
      }
      return () => {
        entry.watchers -= 1;
        // A new list of threads releases and watches the same threads again in one go.
        queueMicrotask(() => stop(entry));
      };
    },

    refresh,

    /** Replaces missing signals: always without a subscription, once a minute with one. */
    poll: (threadIds: readonly string[]) =>
      refresh(
        threadIds.filter((id) => {
          const { unsubscribe, verifiedAt } = entryOf(id);
          return !unsubscribe || Date.now() - verifiedAt >= MAX_AGE;
        }),
      ),

    /** Reports the live state of a Worker, in any form. A change means new events. */
    report(threadId: string, status: string, running: boolean) {
      const entry = entryOf(threadId);
      const changed = entry.status !== null && entry.status !== status;
      entry.status = status;
      entry.running = running;
      if (changed) request(entry);
    },

    /** An open turn without new events becomes a gap only with time; followed starts go on. */
    checkGaps(threadIds: readonly string[]) {
      for (const entry of threadIds.map(entryOf)) {
        const { history, silences, running } = entry;
        const isOpen = (gap: SilenceCandidate) => !isSearched(history, gap);
        const followed = running && history.starts !== null;
        if (silences && (followed || gapsIn(history, Date.now(), running).some(isOpen))) request(entry);
      }
    },

    /** Sets which tool answers to look for in the Manager thread. */
    findAnswers(managerId: string, answers: readonly AnswerSearch[]) {
      const entry = entryOf(managerId);
      entry.answers = answers;
      if (answers.some((search) => entry.history.answered[answerKey(search)] !== null)) request(entry);
    },
  };
}

/** One cache and one queue for the tab and the page. */
export const eventReader = createEventReader();
