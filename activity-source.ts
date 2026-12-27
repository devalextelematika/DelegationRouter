import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  experimental_useSidebarThreads,
  useRealtimeConnectionState,
  useRpc,
  useSdk,
  useSettings,
} from '@get-bb/plugin-sdk/app';
import { eventReader, verifiedSilences, type AnswerSearch, type ThreadView } from './activity-events.js';
import { buildMap } from './activity-model.js';
import type { ActivityInput, ActivityMap, ActivityRun, LiveThread } from './activity-types.js';
import type { rpcContract } from './server.js';

const MINUTE = 60_000;
/** Replaces the signals of BB where the interface does not get them. */
const POLL_INTERVAL = 15_000;
const RECORD_RETRIES = 3;
const RECORD_RETRY_DELAY = 3000;

/** False until the settings are loaded. */
export function useActivityEnabled() {
  const { values, isLoading } = useSettings();
  return !isLoading && values !== undefined && values.activityMap !== false;
}

function useOnline() {
  // The first connection goes through `connecting`; only a lost one is `reconnecting`.
  return useRealtimeConnectionState() !== 'reconnecting';
}

/** Live Workers of one Manager. The same facts keep the same object. */
function useLiveWorkers(managerId: string, projectId: string | null) {
  const { status, threads } = experimental_useSidebarThreads({
    experimental_enabled: projectId !== null,
    experimental_projectFilter: { projectId: projectId ?? undefined, parentThreadId: managerId },
  });
  const facts = JSON.stringify(
    threads
      .filter(
        ({ parentThreadId, originPluginId }) =>
          parentThreadId === managerId && originPluginId === 'delegation-router',
      )
      .map(
        ({ id, status, runtimeStatus, queuedWork, hasPendingInteraction, activity, ...thread }): LiveThread => ({
          id,
          status,
          runtimeStatus,
          queuedWork,
          hasPendingInteraction,
          activity: { backgroundAgents: activity.backgroundAgents },
          statusChangedAt: thread.experimental_statusChangedAt ?? 0,
        }),
      ),
  );
  const live = useMemo(
    () => Object.fromEntries((JSON.parse(facts) as LiveThread[]).map((thread) => [thread.id, thread])),
    [facts],
  );
  return { status, live };
}

/** The Router writes the Worker id and the outcome shortly after BB reports the thread. */
function isBehind(thread: LiveThread, runs: readonly ActivityRun[]) {
  const run = runs.filter(({ workerId }) => workerId === thread.id).at(-1);
  return !run || (thread.status === 'idle' && ['starting', 'running'].includes(run.executionState));
}

type Status = 'loading' | 'ready' | 'error';
type Loaded = { managerId: string; runs: ActivityRun[]; truncated: boolean; failed: boolean; at: number };

const NO_RUNS: ActivityRun[] = [];

/**
 * Runs of one Manager and the live state of its Workers. Reads no events and nothing at all without
 * a project or while not `active`. A change of `newest`, the last Manager event, repeats the reading.
 */
export function useActivityRuns(managerId: string, projectId: string | null, active = true, newest = 0) {
  const rpc = useRpc<typeof rpcContract>();
  const online = useOnline();
  const list = useLiveWorkers(managerId, projectId);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);

  const { live } = list;
  const children = Object.values(live)
    .map(({ id, status }) => `${id}:${status}`)
    .sort()
    .join();
  const ready = active && online && projectId !== null && list.status !== 'loading';
  useEffect(() => {
    if (!ready) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (retries: number) => {
      try {
        const { runs, truncated } = await rpc.call('activity.runs', { managerId });
        if (!current) return;
        setLoaded({ managerId, runs, truncated, failed: false, at: Date.now() });
        if (retries > 0 && Object.values(live).some((thread) => isBehind(thread, runs)))
          timer = setTimeout(load, RECORD_RETRY_DELAY, retries - 1);
      } catch {
        if (!current) return;
        setLoaded((old) =>
          old?.managerId === managerId
            ? { ...old, failed: true }
            : { managerId, runs: NO_RUNS, truncated: false, failed: true, at: Date.now() },
        );
        if (retries > 0) timer = setTimeout(load, RECORD_RETRY_DELAY, retries - 1);
      }
    };
    void load(RECORD_RETRIES);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // `children` stands for the part of `live` that matters here.
  }, [rpc, managerId, ready, children, newest, attempt]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const own = loaded?.managerId === managerId ? loaded : null;
  const status: Status = !own ? 'loading' : own.failed ? 'error' : 'ready';
  return {
    runs: own?.runs ?? NO_RUNS,
    live,
    connected: online && list.status !== 'error',
    status,
    truncated: own?.truncated ?? false,
    at: own?.at ?? 0,
    retry,
  };
}

const isRunning = (thread: LiveThread | undefined) =>
  thread !== undefined &&
  (thread.status === 'active' || thread.status === 'stopping') &&
  thread.runtimeStatus !== 'waiting-for-host' &&
  !thread.hasPendingInteraction;

const isFree = ({ status, queuedWork, hasPendingInteraction, activity }: LiveThread) =>
  (status === 'idle' || status === 'error') &&
  queuedWork !== 'waiting' &&
  !hasPendingInteraction &&
  activity.backgroundAgents === 0;

type EventsOptions = {
  managerId: string;
  runs: readonly ActivityRun[];
  live: Record<string, LiveThread>;
  /** Without it nothing is read and running reads are cancelled. */
  active: boolean;
};

/** Events of the Manager and its Workers from the cache shared by all open maps. */
export function useActivityEvents({ managerId, runs, live, active }: EventsOptions) {
  const sdk = useSdk();
  const workers = [...new Set(runs.map(({ workerId }) => workerId))].filter((id) => id !== null).join();
  const { workerIds, threadIds } = useMemo(() => {
    const workerIds = workers ? workers.split(',') : [];
    // The Manager is the last in the queue: once it is read, so are the others.
    return { workerIds, threadIds: workerIds.length ? [...workerIds, managerId] : [] };
  }, [workers, managerId]);

  const revisions = useSyncExternalStore(eventReader.subscribe, () =>
    eventReader.view(managerId) ? threadIds.map((id) => eventReader.view(id)?.revision ?? 0).join() : '',
  );
  const views = useMemo(() => {
    const read: Record<string, ThreadView> = {};
    if (!revisions) return read;
    for (const id of threadIds) {
      const view = eventReader.view(id);
      if (view) read[id] = view;
    }
    return read;
  }, [revisions, threadIds]);

  useEffect(() => {
    for (const id of workerIds) {
      const thread = live[id];
      const state = thread ? `${thread.status} ${thread.hasPendingInteraction}` : 'absent';
      eventReader.report(id, state, isRunning(thread));
    }
  }, [workerIds, live]);
  useEffect(() => {
    if (!active) return;
    const releases = threadIds.map((id) => eventReader.watch(sdk, id, id !== managerId));
    return () => releases.forEach((release) => release());
  }, [sdk, threadIds, managerId, active]);

  return { views, workerIds, threadIds };
}

/** Ended turns whose outcome a tool returned to the Manager. */
function answerSearches({ lanes }: ActivityMap, found: ActivityInput['toolDeliveries']): AnswerSearch[] {
  return lanes.flatMap(({ run, recordedEnd: endedAt, deliveries }) => {
    if (!run.issued || run.workerId === null || endedAt === null) return [];
    const isNotice = (time: number) => time >= endedAt && !found[run.id]?.includes(time);
    return [{ runId: run.id, workerId: run.workerId, endedAt, noticedAt: deliveries.find(isNotice) ?? null }];
  });
}

function mapStatus(source: Status, unread: boolean, views: readonly ThreadView[]): Status {
  if (source !== 'ready') return source;
  if (unread) return 'loading';
  return views.length > 0 && views.every(({ failed }) => failed) ? 'error' : 'ready';
}

type MapOptions = {
  managerId: string;
  projectId: string | null;
  visible: boolean;
  /** The selected past moment, null for the present. */
  moment: number | null;
};

const NO_DELIVERIES = {};

export function useActivityMap({ managerId, projectId, visible, moment }: MapOptions) {
  const online = useOnline();
  const lastSeq = () => eventReader.view(managerId)?.history.events.at(-1)?.seq ?? 0;
  const newest = useSyncExternalStore(eventReader.subscribe, lastSeq);
  const source = useActivityRuns(managerId, projectId, visible, newest);
  const { runs, live, connected, status, retry: retryRuns } = source;
  const active = visible && online && projectId !== null;
  const { views, workerIds, threadIds } = useActivityEvents({ managerId, runs, live, active });
  const [clock, setClock] = useState(() => Date.now());

  const deliveries = views[managerId]?.history.deliveries ?? NO_DELIVERIES;
  const input = useMemo((): ActivityInput => {
    const all = Object.entries(views);
    // The view, the silences and the open intervals must end at the same moment.
    const now = Math.max(
      clock,
      source.at,
      ...runs.map(({ createdAt }) => createdAt),
      ...all.map(([, { at }]) => at),
    );
    return {
      managerId,
      runs,
      live,
      connected,
      now,
      events: Object.fromEntries(all.map(([id, { history }]) => [id, history.events])),
      silences: Object.fromEntries(
        workerIds.flatMap((id) => {
          const view = views[id];
          return view ? [[id, verifiedSilences(view.history, now, isRunning(live[id]))]] : [];
        }),
      ),
      toolDeliveries: deliveries,
    };
  }, [managerId, runs, live, connected, source.at, views, workerIds, deliveries, clock]);
  const present = useMemo(() => buildMap(input), [input]);
  const map = useMemo(() => (moment === null ? present : buildMap(input, moment)), [input, present, moment]);

  const searches = JSON.stringify(answerSearches(present, deliveries));
  useEffect(() => {
    if (active) eventReader.findAnswers(managerId, JSON.parse(searches) as AnswerSearch[]);
  }, [managerId, searches, active]);

  const busy = Object.values(live)
    .filter((thread) => !isFree(thread))
    .map(({ id }) => id)
    .join();
  const changing = useMemo(
    () => [...busy.split(','), managerId].filter((id) => threadIds.includes(id)),
    [busy, managerId, threadIds],
  );
  // The Manager may get a notice and go on after all Workers have ended.
  useEffect(() => {
    if (!active || !changing.length) return;
    const polls = setInterval(() => eventReader.poll(changing), POLL_INTERVAL);
    return () => clearInterval(polls);
  }, [active, changing]);
  const moving = active && (busy !== '' || present.manager.at(-1)?.open === true);
  useEffect(() => {
    if (!moving) return;
    const tick = () => {
      setClock(Date.now());
      eventReader.checkGaps(changing);
    };
    tick();
    const ticks = setInterval(tick, MINUTE);
    return () => clearInterval(ticks);
  }, [moving, changing]);

  const retry = useCallback(() => {
    retryRuns();
    eventReader.refresh(threadIds);
  }, [retryRuns, threadIds]);

  const read = Object.values(views);
  return {
    map,
    present,
    status: mapStatus(status, threadIds.some((id) => !views[id]), read),
    connected,
    incomplete: read.some(({ failed, truncated }) => failed || truncated),
    truncated: source.truncated,
    retry,
  };
}
