import { useState } from 'react';
import {
  experimental_useFixedTabTarget,
  experimental_useTabVisible,
  experimental_useThread,
  useBbNavigate,
  useSettings,
} from '@get-bb/plugin-sdk/app';
import type { ExperimentalThreadTabProps, PluginFileOpenerProps, PluginNavPanelProps } from '@get-bb/plugin-sdk/app';
import { ACTIVITY_TAB, managerOf, runOf, useRequestedRun } from './activity-row.js';
import { useActivityEnabled, useActivityMap } from './activity-source.js';
import { ActivityView } from './activity-view.js';
import { useTranslate } from './language.js';

function Message({ text }: { text: string }) {
  const t = useTranslate();
  return <p className="px-4 pt-3 text-sm text-muted-foreground">{t(text)}</p>;
}

const NO_AGENTS = 'No agents were started in this chat.';

type Choice = { sequence: number; selected: string | null; moment: number | null };

type Target = { sequence: number; target: { runId: string } } | null;

function PanelMap({ threadId, target }: { threadId: string; target: Target }) {
  const nav = useBbNavigate();
  const { thread } = experimental_useThread(threadId);
  // A name clicked in the row replaces the choice made in the map and returns to the present.
  const opened: Choice = { sequence: target?.sequence ?? 0, selected: target?.target.runId ?? null, moment: null };
  const [own, setOwn] = useState<Choice>(opened);
  const choice = own.sequence === opened.sequence ? own : opened;
  const { retry, ...source } = useActivityMap({
    managerId: threadId,
    projectId: thread?.projectId ?? null,
    visible: experimental_useTabVisible(),
    moment: choice.moment,
  });
  if (source.status === 'ready' && !source.present.lanes.length) return <Message text={NO_AGENTS} />;
  return (
    <ActivityView
      {...source}
      layout="panel"
      moment={choice.moment}
      onMoment={(moment) => setOwn({ ...choice, moment })}
      selected={choice.selected}
      request={choice.sequence}
      onSelect={(selected) => setOwn({ ...choice, selected })}
      onRetry={retry}
      onOpenThread={(id) => nav.toThread(id, { split: true })}
      onOpenPage={() => nav.toPluginPanel('activity', { subPath: threadId })}
    />
  );
}

function TabMap({ threadId }: { threadId: string }) {
  return <PanelMap threadId={threadId} target={experimental_useFixedTabTarget(ACTIVITY_TAB)} />;
}

/** The map in the side panel of the Manager chat. */
export function ActivityTab({ threadId }: ExperimentalThreadTabProps) {
  return useActivityEnabled() ? <TabMap key={threadId} threadId={threadId} /> : null;
}

function ViewerMap({ threadId }: { threadId: string }) {
  return <PanelMap threadId={threadId} target={useRequestedRun(threadId)} />;
}

/** The map in the side panel of another page that shows the Manager chat, as BBDesk does. */
export function ActivityViewer({ source: { threadId } }: Pick<PluginFileOpenerProps, 'source'>) {
  const { values } = useSettings();
  const enabled = useActivityEnabled();
  if (!values) return null;
  if (!enabled) return <Message text="The map is turned off in settings." />;
  return threadId ? <ViewerMap key={threadId} threadId={threadId} /> : <Message text={NO_AGENTS} />;
}

function PageMap({ managerId, initial }: { managerId: string; initial: string | null }) {
  const nav = useBbNavigate();
  const { status, thread } = experimental_useThread(managerId);
  const [moment, setMoment] = useState<number | null>(null);
  const [selected, setSelected] = useState(initial);
  const { retry, ...source } = useActivityMap({
    managerId,
    projectId: thread?.projectId ?? null,
    visible: true,
    moment,
  });
  const empty = source.status === 'ready' && !source.present.lanes.length;
  if (status === 'notFound' || empty) return <Message text={NO_AGENTS} />;
  return (
    <ActivityView
      {...source}
      status={status === 'error' ? 'error' : source.status}
      layout="page"
      moment={moment}
      onMoment={setMoment}
      selected={selected}
      onSelect={setSelected}
      onRetry={retry}
      onOpenThread={(id) => nav.toThread(id, { split: true })}
    />
  );
}

/** The whole map on its own page. The address names the Manager chat. */
export function ActivityPage({ subPath, experimental_search }: PluginNavPanelProps) {
  const t = useTranslate();
  const nav = useBbNavigate();
  const { values } = useSettings();
  const enabled = useActivityEnabled();
  const managerId = managerOf(subPath);
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col text-foreground">
      {managerId && (
        <button
          type="button"
          className="mx-4 mt-3 shrink-0 cursor-pointer self-start rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => nav.toThread(managerId)}
        >
          ← {t('Back to the chat')}
        </button>
      )}
      <div className="min-h-0 flex-1">
        {!values ? null : !enabled ? (
          <Message text="The map is turned off in settings." />
        ) : (
          <PageMap
            key={`${managerId} ${experimental_search ?? ''}`}
            managerId={managerId}
            initial={runOf(experimental_search)}
          />
        )}
      </div>
    </div>
  );
}
