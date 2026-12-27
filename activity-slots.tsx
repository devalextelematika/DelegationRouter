import { experimental_lazy, experimental_useThread } from '@get-bb/plugin-sdk/app';
import type { ExperimentalThreadTabProps, PluginAppBuilder, PluginNavPanelProps } from '@get-bb/plugin-sdk/app';
import { ACTIVITY_TAB, ActivityBanner, ActivityRow, MAP_VIEWER, managerOf, setViewerReady } from './activity-row.js';
import { useActivityEnabled, useActivityRuns } from './activity-source.js';
import { useTranslate } from './language.js';

function useHasRuns({ threadId }: ExperimentalThreadTabProps) {
  const enabled = useActivityEnabled();
  // Without an id and a project both hooks read nothing.
  const { thread } = experimental_useThread(enabled ? threadId : '');
  const { runs } = useActivityRuns(threadId, enabled ? (thread?.projectId ?? null) : null);
  return enabled && runs.length > 0;
}

function PageTitle({ subPath }: PluginNavPanelProps) {
  const t = useTranslate();
  const { thread } = experimental_useThread(managerOf(subPath));
  return (
    <span className="truncate">
      {[t('Agent activity map'), thread?.title ?? thread?.titleFallback].filter(Boolean).join(' · ')}
    </span>
  );
}

const loadMap = () => ({
  Tab: experimental_lazy(() => import('./activity-map.js').then((map) => ({ default: map.ActivityTab }))),
  Viewer: experimental_lazy(() => import('./activity-map.js').then((map) => ({ default: map.ActivityViewer }))),
  Page: experimental_lazy(() => import('./activity-map.js').then((map) => ({ default: map.ActivityPage }))),
});
/** Created once, because BB may run the registration again. */
let lazyMap: ReturnType<typeof loadMap> | undefined;

/** These places of BB are experimental: a missing one must not stop the rest of the plugin. */
function attempt(place: string, register: () => void) {
  try {
    register();
  } catch (error) {
    console.warn(`Delegation Router: the activity map has no ${place} in this BB version.`, error);
  }
}

export function registerActivity(app: PluginAppBuilder) {
  setViewerReady(false);
  attempt('header row', () =>
    app.slots.experimental_threadHeaderRow({ id: 'activity', component: ActivityRow }),
  );
  attempt('row above the message box', () =>
    app.composer.customize({
      id: 'activity',
      scopes: ['thread'],
      // The bare chrome takes no space while there is nothing to show.
      banners: [{ id: 'activity', chrome: 'bare', component: ActivityBanner }],
    }),
  );
  attempt('side tab', () => {
    lazyMap ??= loadMap();
    app.slots.experimental_tab({
      ...ACTIVITY_TAB,
      title: 'Agents',
      icon: 'GitBranch',
      layout: 'flush',
      component: lazyMap.Tab,
      useVisible: useHasRuns,
    });
  });
  attempt('viewer in the side panel of other pages', () => {
    lazyMap ??= loadMap();
    // No extension: BB uses it only when the row asks for it.
    app.slots.fileOpener({ id: MAP_VIEWER, title: 'Agent map', extensions: [], component: lazyMap.Viewer });
    setViewerReady(true);
  });
  attempt('page', () => {
    lazyMap ??= loadMap();
    app.slots.navPanel({
      id: 'activity',
      title: 'Agent activity map',
      icon: 'GitBranch',
      path: 'activity',
      component: lazyMap.Page,
      experimental_hideFromNavigation: true,
      experimental_headerTitle: PageTitle,
    });
  });
}
