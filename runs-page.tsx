import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  experimental_copyToClipboard as copyToClipboard,
  experimental_ThreadTitleText as ThreadTitleText,
  useBbNavigate,
  useRpc,
  useSettings,
} from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.js';
import { useTranslate } from './language.js';
import { fallbackReason } from './fallback-text.js';
import { menuRoot, RowMenu, type RowAction } from './row-menu.js';
import { resultText, runReason, runState } from './run-text.js';
import { Button } from './settings-ui.js';
import { StateIcon } from './state-icon.js';
import { StatsFilters, Unconfirmed } from './stats-filters.js';
import { noFilters, readFilters, sameFilters, select, writeFilters, type Filters } from './stats-model.js';
import type { StatsData } from './stats-source.js';
import { duration, fill, parseTime, startedAt } from './time-text.js';

const PAGE = 20;
/** Without conditions the list shows everything, so its period is "all time". */
const ALL = noFilters('all');
export type RunsPlace = { from: number; attention: boolean; filters: Filters };
export const isFiltered = ({ filters }: RunsPlace) => !sameFilters(filters, ALL);
export function readPlace(search = ''): RunsPlace {
  const query = new URLSearchParams(search),
    from = Number(query.get('from'));
  return {
    from: Number.isSafeInteger(from) && from > 0 ? from : 0,
    attention: query.get('attention') === '1',
    filters: readFilters(query, ALL.period),
  };
}
export function placeSearch({ from, attention, filters }: RunsPlace) {
  const query = new URLSearchParams();
  if (from) query.set('from', String(from));
  if (attention) query.set('attention', '1');
  writeFilters(query, filters, ALL.period);
  return query.toString();
}
const wide = 'hidden @2xl:table-cell';
export function RunsPage({
  place,
  onPlace,
  stats,
  filtersOpen,
  onOpenFilters,
  onBack,
}: {
  place: RunsPlace;
  onPlace: (place: RunsPlace) => void;
  /** The recorded runs the filters choose from. They are read only when filters are used. */
  stats: StatsData;
  filtersOpen: boolean;
  onOpenFilters: () => void;
  onBack?: () => void;
}) {
  const nav = useBbNavigate(),
    rpc = useRpc<typeof rpcContract>(),
    { values } = useSettings(),
    t = useTranslate();
  const language = values?.language === 'ru' ? 'ru' : 'en';
  const { from, attention, filters } = place,
    filtered = isFiltered(place);
  const chosen = useMemo(
    () => (filtered && stats.runs ? select(stats.runs, filters, stats.at, attention) : null),
    [filtered, stats.runs, stats.at, filters, attention],
  );
  /** Rows to ask for by id; null keeps the usual paging of the server. */
  const ids = useMemo(() => chosen?.slice(from, from + PAGE).map((run) => run.id) ?? null, [chosen, from]);
  const unconfirmed = useMemo(
    () =>
      filtered && !filters.outcome && stats.runs
        ? select(stats.runs, { ...filters, outcome: 'unconfirmed' }, stats.at, attention).length
        : 0,
    [filtered, attention, stats.runs, stats.at, filters],
  );
  const [revision, reload] = useState(0),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [shown, show] = useState<{ id: string; text: string } | null>(null);
  const load = async () =>
    !filtered ? rpc.call('runs.page', { offset: from, attention }) : ids?.length ? rpc.call('runs.page', { ids }) : [];
  type Run = Awaited<ReturnType<typeof load>>[number];
  const [rows, setRows] = useState<Run[] | null>(null);
  useEffect(() => {
    if (filtered && !ids) return;
    let live = true;
    setLoading(true);
    load()
      .then((items) => {
        if (live) setRows(items);
      })
      .catch((e) => {
        if (live) setError(String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [filtered, ids, from, attention, revision, rpc]);
  /** Filters choose from the recorded runs, so these are read again too. */
  function readAgain() {
    if (filtered) stats.refresh();
    reload((n) => n + 1);
  }
  function refresh() {
    setError('');
    setNotice('');
    readAgain();
  }
  function move(next: RunsPlace) {
    setError('');
    setNotice('');
    show(null);
    onPlace(next);
  }
  async function act(run: Run, work: () => Promise<string | void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const problem = await work();
      if (problem) setError(`${run.name}: ${problem}`);
    } catch (e) {
      setError(`${run.name}: ${t(String(e))}`);
    } finally {
      setBusy(false);
    }
  }
  const check = (run: Run) =>
    act(run, async () => {
      const finished = await rpc.call('runs.check', { id: run.id });
      readAgain();
      if (!finished) return t('Completion unconfirmed');
    });
  const read = (run: Run) =>
    act(run, async () => {
      const json = await rpc.call('runs.reconcile', { id: run.id });
      if (!run.result) readAgain();
      const failure = JSON.parse(json).error;
      if (failure) return t(runReason(failure.message));
      show({ id: run.id, text: resultText(json) });
    });
  const copyId = (run: Run) =>
    act(run, async () => {
      if (!(await copyToClipboard({ text: run.id }))) return t('Could not copy.');
      setNotice('Identifier copied.');
    });
  function actions(run: Run): RowAction[] {
    const list: (RowAction | false)[] = [
      shown?.id === run.id
        ? { key: 'hide', text: t('Hide result'), run: () => show(null) }
        : !!run.workerId &&
          run.state === 'finished' && { key: 'result', text: t('Show result'), run: () => void read(run) },
      !!run.workerId && {
        key: 'worker',
        text: t('Open Worker beside'),
        run: () => nav.toThread(run.workerId!, { split: true }),
      },
      {
        key: 'manager',
        text: t('Open Manager beside'),
        run: () => nav.toThread(run.managerId, { split: true }),
      },
      !!run.workerId &&
        !['finished', 'not_started'].includes(run.state) && {
          key: 'check',
          text: t('Reconcile state'),
          run: () => void check(run),
        },
      { key: 'copy', text: t('Copy identifier'), run: () => void copyId(run) },
    ];
    return list.filter((action) => !!action);
  }
  const page = rows?.slice(0, PAGE) ?? [],
    more = chosen ? chosen.length > from + PAGE : (rows?.length ?? 0) > PAGE,
    // Without the recorded runs there is nothing to ask for yet.
    waiting = filtered && !ids ? stats.loading : loading;
  return (
    <section className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={attention}
            onChange={(e) => move({ from: 0, attention: e.target.checked, filters })}
          />
          {t('Needs attention')}
        </label>
        <Button disabled={waiting || stats.loading} onClick={refresh}>
          {t('Refresh')}
        </Button>
        {filtered || filtersOpen ? null : (
          <Button variant="ghost" onClick={onOpenFilters}>
            {t('Filters')}
          </Button>
        )}
        {onBack ? (
          <Button className="ml-auto" onClick={onBack}>
            ← {t('Back to statistics')}
          </Button>
        ) : null}
      </div>
      {filtered || filtersOpen ? (
        <div className="space-y-2">
          <StatsFilters data={stats} filters={filters} period={ALL.period} onChange={(next) => move({ from: 0, attention, filters: next })} />
          {stats.failed ? (
            <p role="alert" className="text-xs text-destructive">
              {t('The filters could not be loaded. Refresh to try again or reset them.')}
            </p>
          ) : null}
          {chosen ? (
            <p role="status" className="text-xs text-muted-foreground">
              {fill(t('Runs found: {n}'), { n: chosen.length })}
            </p>
          ) : null}
          <Unconfirmed
            count={unconfirmed}
            onShow={() => move({ from: 0, attention, filters: { ...filters, outcome: 'unconfirmed' } })}
          />
        </div>
      ) : null}
      {error && (
        <p role="alert" className="text-xs leading-5 text-destructive [overflow-wrap:anywhere]">
          {t(error)}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs leading-5 text-muted-foreground">
          {t(notice)}
        </p>
      )}
      {!rows || (filtered && !chosen) ? (
        !(filtered && stats.failed) && waiting && (
          <p role="status" className="text-xs text-muted-foreground">
            {t('Loading…')}
          </p>
        )
      ) : !page.length ? (
        <p className="text-xs text-muted-foreground">{t(filtered ? 'No runs for these conditions.' : 'No recorded runs.')}</p>
      ) : (
        <div {...menuRoot} className="relative @container min-w-0">
          <div className="overflow-hidden rounded-md border border-border">
            <table
              className="w-full table-fixed border-collapse text-left text-xs"
              aria-label={t('Runs')}
              aria-busy={loading}
            >
              <colgroup>
                <col className="w-[30%] @2xl:w-[18%]" />
                <col />
                <col className="hidden w-[24%] @2xl:table-column" />
                <col className="hidden w-36 @2xl:table-column" />
                <col className="w-24" />
                <col className="w-10" />
              </colgroup>
              <thead className="border-b border-border bg-muted/30 text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t('Profile')}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t('State')}
                  </th>
                  <th scope="col" className={`${wide} px-3 py-2 font-medium`}>
                    {t('Manager')}
                  </th>
                  <th scope="col" className={`${wide} px-3 py-2 font-medium`}>
                    {t('Started')}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t('Duration')}
                  </th>
                  <th scope="col" className="px-1 py-2">
                    <span className="sr-only">{t('Actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {page.map((run) => {
                  const state = runState(run),
                    start = parseTime(run.created),
                    working = ['running', 'starting'].includes(run.state),
                    // The same rule as in the statistics: up to the last change of the Worker chat.
                    end = working ? Date.now() : run.finished;
                  const problem =
                    run.state === 'finished' && !['error', 'pending'].includes(run.resultState)
                      ? null
                      : run.diagnostic;
                  return (
                    <Fragment key={run.id}>
                      <tr className="hover:bg-state-hover">
                        <td className="truncate px-3 py-1 font-medium" title={run.name}>
                          {run.name}
                        </td>
                        <td className="px-3 py-1">
                          <span className="flex items-center gap-2">
                            <StateIcon state={state.icon} />
                            <span className="min-w-0">{t(state.text)}</span>
                          </span>
                          {problem ? (
                            <span className="line-clamp-2 pl-[22px] text-muted-foreground [overflow-wrap:anywhere]" title={problem}>
                              {t(runReason(problem))}
                            </span>
                          ) : null}
                          {run.fallback ? (
                            <span className="block pl-[22px] text-muted-foreground [overflow-wrap:anywhere]">
                              {t('Fallback model')} {run.model}: {fallbackReason(run.fallback, t)}
                            </span>
                          ) : null}
                        </td>
                        <td className={`${wide} truncate px-3 py-1 text-muted-foreground`}>
                          {run.managerTitle ? (
                            <ThreadTitleText title={run.managerTitle} tooltip />
                          ) : (
                            t('Chat not found')
                          )}
                        </td>
                        <td
                          className={`${wide} px-3 py-1 tabular-nums text-muted-foreground`}
                          title={new Date(start).toLocaleString(language)}
                        >
                          {startedAt(start, language, t)}
                        </td>
                        <td className="px-3 py-1 tabular-nums">
                          {end !== null && end >= start ? duration(end - start, t) : '–'}
                        </td>
                        <td className="px-1 py-1 text-center">
                          <RowMenu
                            label={`${t('Actions')} ${run.name}, ${startedAt(start, language, t)}`}
                            menuLabel={`${t('Actions for run')} ${run.name}`}
                            actions={actions(run)}
                            disabled={busy}
                          />
                        </td>
                      </tr>
                      {shown?.id === run.id ? (
                        <tr>
                          <td colSpan={6} className="bg-muted/30 p-3">
                            <div role="region" aria-label={`${t('Result')}: ${run.name}`} className="space-y-2">
                              <div className="flex items-center justify-between gap-3">
                                <strong className="font-medium">{t('Result')}</strong>
                                <Button onClick={() => show(null)}>{t('Hide result')}</Button>
                              </div>
                              <pre className="max-h-96 overflow-auto whitespace-pre-wrap font-sans leading-5 [overflow-wrap:anywhere]">
                                {shown.text}
                              </pre>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {from > 0 || more ? (
        <div className="flex flex-wrap gap-2">
          <Button disabled={loading || !from} onClick={() => move({ from: Math.max(0, from - PAGE), attention, filters })}>
            {t('Previous')}
          </Button>
          <Button
            disabled={loading || !more}
            onClick={() => move({ from: from + PAGE, attention, filters })}
          >
            {t('Next')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
