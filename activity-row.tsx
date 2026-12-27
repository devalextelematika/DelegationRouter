import { useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { experimental_useAppPanel, useBbNavigate, useComposer } from '@get-bb/plugin-sdk/app';
import type {
  ExperimentalFixedTabTargetContract,
  ExperimentalPanelTab,
  ExperimentalThreadHeaderRowProps,
  JsonValue,
} from '@get-bb/plugin-sdk/app';
import { StateIcon } from './activity-icons.js';
import { buildMap } from './activity-model.js';
import { useActivityEnabled, useActivityRuns } from './activity-source.js';
import type { ActivityRun, Lane, LaneReason, LaneState } from './activity-types.js';
import { useTranslate } from './language.js';

/** The Worker to select in the map tab. */
type ActivityTarget = { runId: string };
const target: ExperimentalFixedTabTargetContract<ActivityTarget> = {
  validate: (value: JsonValue): value is ActivityTarget =>
    typeof value === 'object' && value !== null && 'runId' in value && typeof value.runId === 'string',
};
export const ACTIVITY_TAB = {
  id: 'activity',
  context: { kind: 'thread' },
  availability: 'fixed',
  experimental_target: target,
} as const;

/**
 * The map as a file viewer. A plugin may open its tabs only in its own pages, but a viewer
 * in the side panel of any page, as in BBDesk. The file does not exist and is never read.
 */
export const MAP_VIEWER = 'activity';
let viewerReady = false;
/** Without the viewer BB would show the missing file itself. */
export const setViewerReady = (ready: boolean) => void (viewerReady = ready);

/** The Worker chosen in the row for the viewer, by Manager chat. */
type Request = { sequence: number; target: ActivityTarget };
const requests = new Map<string, Request>();
const requestListeners = new Set<() => void>();
function requestRun(threadId: string, runId: string) {
  requests.set(threadId, { sequence: (requests.get(threadId)?.sequence ?? 0) + 1, target: { runId } });
  requestListeners.forEach((listener) => listener());
}
const subscribeRequests = (listener: () => void) => {
  requestListeners.add(listener);
  return () => void requestListeners.delete(listener);
};
export const useRequestedRun = (threadId: string) =>
  useSyncExternalStore(subscribeRequests, () => requests.get(threadId) ?? null);

/** Whether the tab shows the viewer with the map of this chat. */
function isMapOf(threadId: string, { detail }: ExperimentalPanelTab) {
  if (detail.kind !== 'plugin' || detail.tab.id !== `file-opener:${MAP_VIEWER}`) return false;
  const params = detail.params as { source?: { threadId?: unknown } } | null;
  return params?.source?.threadId === threadId;
}

/** The Manager chat in the address of the page. */
export function managerOf(subPath: string) {
  try {
    return decodeURIComponent(subPath.split('/')[0]);
  } catch {
    return '';
  }
}

/** The Worker to select on the page, in the search part of its address. */
export const runOf = (search = '') => new URLSearchParams(search).get('run');

/** Chats whose header shows the row now, with the number of such headers. */
const headers = new Map<string, number>();
const listeners = new Set<() => void>();
function countHeader(threadId: string, step: 1 | -1) {
  headers.set(threadId, (headers.get(threadId) ?? 0) + step);
  if (!headers.get(threadId)) headers.delete(threadId);
  listeners.forEach((listener) => listener());
}
const subscribeHeaders = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** More names would push the conversation down. */
const MAX_NAMES = 4;

const STATE_TEXT: Partial<Record<LaneState, string>> = {
  start: 'starting',
  wait: 'waiting',
  lost: 'no connection',
  fail: 'error',
};
const REASON_TEXT: Partial<Record<LaneReason, string>> = {
  approval: 'waiting for permission or an answer',
  queue: 'waiting in the queue',
  background: 'waiting for background agents',
  stopped: 'stopped',
  'host-lost': 'stopped, the machine was disconnected',
  'not-started': 'not started',
  rejected: 'result not accepted',
};

const FOCUS = 'rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

type Shown = { run: ActivityRun; state: LaneState; text: string };

function Names({ items, children }: { items: Shown[]; children: (item: Shown) => ReactNode }) {
  const hidden = items.slice(MAX_NAMES);
  return (
    <>
      {items.slice(0, MAX_NAMES).map(children)}
      {hidden.length > 0 && (
        <span className="text-muted-foreground" title={hidden.map(({ run }) => run.name).join(', ')}>
          +{hidden.length}
        </span>
      )}
    </>
  );
}

type RowProps = { threadId: string; projectId: string; place: keyof typeof PLACE };
const PLACE = {
  header: 'border-b border-border px-4',
  composer: 'mb-1.5 rounded-lg border border-border bg-card px-3',
};

function Row({ threadId, projectId, place }: RowProps) {
  const t = useTranslate();
  const nav = useBbNavigate();
  const panel = experimental_useAppPanel();
  const { runs, live, connected } = useActivityRuns(threadId, projectId);
  if (!runs.length) return null;

  const { lanes } = buildMap({
    managerId: threadId,
    runs,
    live,
    connected,
    events: {},
    silences: {},
    toolDeliveries: {},
    // The row shows states without durations.
    now: 0,
  });
  const items = lanes.map((lane): Shown => {
    const state = lane.state === 'unknown' && !connected ? 'lost' : lane.state;
    const text = (lane.reason && REASON_TEXT[lane.reason]) ?? STATE_TEXT[state] ?? '';
    return { run: lane.run, state, text };
  });
  const inState = (...states: LaneState[]) => items.filter(({ state }) => states.includes(state));
  const working = inState('run');
  const pending = inState('wait', 'lost', 'start');
  const quiet = !working.length && !pending.length;

  const openPage = (runId?: string) =>
    nav.toPluginPanel('activity', {
      subPath: threadId,
      ...(runId && { experimental_search: new URLSearchParams({ run: runId }).toString() }),
    });
  const openViewer = () =>
    viewerReady &&
    nav.experimental_openFilePreview({
      target: { kind: 'thread-storage', threadId, path: t('Agent map') },
      location: null,
      opener: MAP_VIEWER,
    });
  const openAgent = ({ run }: Shown) => {
    if (panel.openTab({ tab: ACTIVITY_TAB, target: { runId: run.id } })) return;
    if (openViewer()) requestRun(threadId, run.id);
    else openPage(run.id);
  };
  const toggleMap = () => {
    if (panel.toggleTab({ tab: ACTIVITY_TAB })) return;
    const { open, selectedKey, tabs } = panel.getTabs();
    const selected = tabs.find(({ key }) => key === selectedKey);
    if (open && selected && isMapOf(threadId, selected) && panel.close()) return;
    if (!openViewer()) openPage();
  };
  const agent = (item: Shown) => (
    <button
      key={item.run.id}
      type="button"
      className={`inline-flex max-w-full cursor-pointer flex-wrap items-center gap-x-1.5 text-left hover:underline ${FOCUS}`}
      onClick={() => openAgent(item)}
    >
      <StateIcon state={item.state} />
      <span className="truncate">{item.run.name}</span>
      <span className="min-w-0 text-muted-foreground">{t(item.text)}</span>
    </button>
  );
  return (
    <section
      aria-label={t('Agents')}
      className={`flex flex-wrap items-center gap-x-3.5 gap-y-1 py-1.5 text-[12.5px] text-foreground tabular-nums ${PLACE[place]}`}
    >
      {quiet ? (
        <>
          <span className="inline-flex items-center gap-1.5">
            <StateIcon state={inState('unknown').length ? 'unknown' : 'done'} />
            {t(inState('unknown').length ? 'No agents are working' : 'All agents have finished')}
            <span className="text-muted-foreground">· {items.length}</span>
          </span>
          <Names items={inState('fail')}>{agent}</Names>
        </>
      ) : (
        <>
          <b className="font-semibold">{t('Working: {n}').replace('{n}', String(working.length))}</b>
          <Names items={working}>
            {(item) => (
              // White on the run colour of the map has a contrast of 4.1, this shade has 5.5.
              <button
                key={item.run.id}
                type="button"
                className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-xl bg-[#1c69bb] py-0.5 pr-2.5 pl-2 font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => openAgent(item)}
              >
                <span aria-hidden="true" className="size-[7px] shrink-0 rounded-full bg-white" />
                <span className="truncate">{item.run.name}</span>
              </button>
            )}
          </Names>
          <Names items={pending}>{agent}</Names>
        </>
      )}
      <button
        type="button"
        className={`ml-auto shrink-0 cursor-pointer text-muted-foreground hover:text-foreground ${FOCUS}`}
        onClick={toggleMap}
      >
        {t('Agent map')}
      </button>
    </section>
  );
}

/** What the agents of this chat do now, under the thread header. */
export function ActivityRow({ threadId, projectId }: ExperimentalThreadHeaderRowProps) {
  useLayoutEffect(() => {
    countHeader(threadId, 1);
    return () => countHeader(threadId, -1);
  }, [threadId]);
  return useActivityEnabled() ? (
    <Row key={threadId} threadId={threadId} projectId={projectId} place="header" />
  ) : null;
}

/**
 * The same row above the message box. A chat embedded in another page, as in BBDesk,
 * has a message box but no thread header. A chat with the header does not need it twice.
 */
export function ActivityBanner() {
  const { scope } = useComposer();
  const enabled = useActivityEnabled();
  const threadId = scope.kind === 'thread' ? scope.threadId : '';
  const inHeader = useSyncExternalStore(subscribeHeaders, () => headers.has(threadId));
  if (!enabled || inHeader || scope.kind !== 'thread') return null;
  return <Row key={threadId} threadId={threadId} projectId={scope.projectId} place="composer" />;
}
