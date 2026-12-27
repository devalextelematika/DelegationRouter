import { Component, Suspense, useEffect, useId, useState, type ReactNode } from 'react';
import {
  experimental_lazy,
  useBbNavigate,
  useRpc,
  useSettings,
  type PluginNavPanelProps,
} from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.js';
import { ProfileCatalogueSettings } from './profile-settings.js';
import { Button, Switch, Tab, tabRow } from './settings-ui.js';
import { useTranslate } from './language.js';
import { isFiltered, placeSearch, readPlace, RunsPage, type RunsPlace } from './runs-page.js';
import { readStatsPlace, statsAddress, statsHome, type Filters, type StatsPlace } from './stats-model.js';
import { useStats } from './stats-source.js';

/** The charts are a separate part that other tabs do not load. */
const loadStats = () =>
  experimental_lazy(() => import('./stats-page.js').then((page) => ({ default: page.StatsPage })));
let StatsPage: ReturnType<typeof loadStats> | undefined;
/** Called once with the registration, never while drawing. Without it only this tab is missing. */
export function prepareStats() {
  try {
    StatsPage ??= loadStats();
  } catch (error) {
    console.warn('Delegation Router: the statistics are not available in this BB version.', error);
  }
}
/** A failure of the statistics stays inside its tab. */
class StatsBoundary extends Component<{ message: string; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  render() {
    return this.state.broken ? (
      <p role="alert" className="text-xs text-destructive">
        {this.props.message}
      </p>
    ) : (
      this.props.children
    );
  }
}

function useSwitchSave() {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function save(patch: { enabled: boolean } | { activityMap: boolean }) {
    setBusy(true);
    setError('');
    try {
      await rpc.call('router.set', patch);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}
export function RouterControl({ compact = false }: { compact?: boolean }) {
  const nav = useBbNavigate(),
    { values } = useSettings(),
    { busy, error, save } = useSwitchSave(),
    t = useTranslate();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-sm">
        <Switch
          disabled={busy || !values}
          checked={values?.enabled === true}
          onCheckedChange={(enabled) => save({ enabled })}
        />
        {t('Enable delegation')}
      </label>
      {compact && <Button onClick={() => nav.toPluginPanel('profiles')}>{t('Open Delegation Router')}</Button>}
      {error && <p role="alert">{t(error)}</p>}
    </div>
  );
}
export function ActivityMapControl() {
  const { values } = useSettings(),
    { busy, error, save } = useSwitchSave(),
    hint = useId(),
    t = useTranslate();
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-sm">
        <Switch
          aria-describedby={hint}
          disabled={busy || !values}
          checked={!!values && values.activityMap !== false}
          onCheckedChange={(activityMap) => save({ activityMap })}
        />
        {t('Agent activity map')}
      </label>
      <p id={hint} className="text-xs text-muted-foreground">
        {t('Shows who works and what was done. It does not affect Workers or token use.')}
      </p>
      {error && <p role="alert">{t(error)}</p>}
    </div>
  );
}
const LANGUAGES = [
  ['en', 'English'],
  ['ru', 'Русский'],
] as const;
function LanguageSwitch() {
  const rpc = useRpc<typeof rpcContract>(),
    { values } = useSettings(),
    t = useTranslate();
  const label = useId(),
    [error, setError] = useState('');
  const current = values?.language === 'ru' ? 'ru' : 'en';
  return (
    <div role="group" aria-labelledby={label} className="flex flex-wrap items-center gap-1 text-sm">
      <span id={label} className="mr-2">
        {t('Language')}
      </span>
      {LANGUAGES.map(([language, name]) => (
        <Button
          key={language}
          lang={language}
          variant={current === language ? 'outline' : 'ghost'}
          aria-pressed={current === language}
          disabled={!values}
          onClick={() => {
            setError('');
            if (current !== language)
              void rpc.call('router.set', { language }).catch((e) => setError(String(e)));
          }}
        >
          {name}
        </Button>
      ))}
      {error && (
        <p role="alert" className="w-full text-xs text-destructive">
          {t(error)}
        </p>
      )}
    </div>
  );
}
/** The address keeps the place in the run list and in the statistics, so Back returns to it. */
const RUNS = 'runs';
const tabsWithAddress = ['Runs', 'Statistics'];
const tabOf = (subPath: string) => (subPath === RUNS ? 'Runs' : readStatsPlace(subPath) ? 'Statistics' : null);
export function ProfilePage({
  settings,
  subPath = '',
  experimental_search: search,
}: { settings?: ReactNode } & Partial<PluginNavPanelProps>) {
  const nav = useBbNavigate(),
    t = useTranslate();
  const [visited, visit] = useState(false),
    [place, setPlace] = useState(() => readPlace(search)),
    [stats, setStats] = useState(() => readStatsPlace(subPath, search) ?? statsHome()),
    [tab, setTab] = useState(() => tabOf(subPath) ?? 'Profiles'),
    /** The place in the statistics a run list was opened from. */
    [origin, setOrigin] = useState<StatsPlace | null>(null),
    [filtersOpen, openFilters] = useState(false),
    [edited, edit] = useState<string>();
  const data = useStats(tab === 'Statistics' || (tab === 'Runs' && (filtersOpen || isFiltered(place))));
  useEffect(() => {
    const asked = tabOf(subPath);
    if (asked === 'Runs') setPlace(readPlace(search));
    if (asked === 'Statistics') setStats(readStatsPlace(subPath, search)!);
    setTab((current) => asked ?? (tabsWithAddress.includes(current) ? 'Profiles' : current));
  }, [subPath, search]);
  function openRuns(next: RunsPlace, replace = true) {
    setPlace(next);
    setTab('Runs');
    nav.toPluginPanel('profiles', { subPath: RUNS, replace, experimental_search: placeSearch(next) });
  }
  function openStats(next: StatsPlace, replace = false) {
    const address = statsAddress(next);
    setStats(next);
    setTab('Statistics');
    nav.toPluginPanel('profiles', { subPath: address.subPath, replace, experimental_search: address.search });
  }
  function openRunsOf(filters: Filters) {
    setOrigin(stats);
    openRuns({ from: 0, attention: false, filters }, false);
  }
  const openStatsOf = (profile: string) =>
    openStats({ view: 'agent', only: '', filters: { ...statsHome().filters, profile } });
  function openProfile(profileId: string) {
    edit(profileId);
    setTab('Profiles');
    nav.toPluginPanel('profiles', {});
  }
  function open(key: string) {
    setOrigin(null);
    edit(undefined);
    if (key === 'Runs') return openRuns(place);
    if (key === 'Statistics') return openStats(stats, true);
    if (key === 'Settings') visit(true);
    setTab(key);
    if (tabsWithAddress.includes(tab)) nav.toPluginPanel('profiles', { replace: true });
  }
  const extra = (go: (fn: () => void) => void) =>
    ['Runs', 'Statistics', 'Settings'].map((key) => (
      <Tab
        key={key}
        active={tab === key}
        onClick={() => go(() => open(key))}
      >
        {t(key)}
      </Tab>
    ));
  return (
    <main className="h-full min-h-0 min-w-0 w-full overflow-y-auto" tabIndex={0}>
      <div className="mx-auto w-full max-w-6xl space-y-6 p-4 text-foreground sm:p-6">
        <header className="flex flex-wrap justify-between gap-3">
          <h1 className="text-xl font-semibold">{t('Subagent profiles')}</h1>
          <RouterControl />
        </header>
        {tab === 'Profiles' || tab === 'Projects' ? (
          <ProfileCatalogueSettings
            key={tab}
            layout="page"
            initialProjects={tab === 'Projects'}
            initialProfile={edited}
            onStatistics={openStatsOf}
            extra={extra}
          />
        ) : (
          <>
            <nav className={tabRow}>
              {['Profiles', 'Projects'].map((key) => (
                <Tab key={key} active={false} onClick={() => open(key)}>
                  {t(key)}
                </Tab>
              ))}
              {extra((fn) => fn())}
            </nav>
            {tab === 'Runs' ? (
              <RunsPage
                place={place}
                onPlace={openRuns}
                stats={data}
                filtersOpen={filtersOpen}
                onOpenFilters={() => openFilters(true)}
                onBack={origin ? () => openStats(origin) : undefined}
              />
            ) : tab === 'Statistics' ? (
              <StatsBoundary message={t('The statistics could not be shown. Reload the page to try again.')}>
                <Suspense
                  fallback={
                    <p role="status" className="text-xs text-muted-foreground">
                      {t('Loading…')}
                    </p>
                  }
                >
                  {StatsPage ? (
                    <StatsPage data={data} place={stats} onPlace={openStats} onRuns={openRunsOf} onProfile={openProfile} />
                  ) : (
                    <p className="text-xs text-muted-foreground">{t('This BB version cannot show the statistics.')}</p>
                  )}
                </Suspense>
              </StatsBoundary>
            ) : (
              <div className="space-y-6">
                <LanguageSwitch />
                <ActivityMapControl />
              </div>
            )}
          </>
        )}
        <div hidden={tab !== 'Settings'}>{visited && settings}</div>
      </div>
    </main>
  );
}
