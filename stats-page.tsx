import { useMemo, useState, type ReactNode } from 'react';
import { useSettings } from '@get-bb/plugin-sdk/app';
import { runReasons } from './run-text.js';
import { Button, Input } from './settings-ui.js';
import { DaysChart, STAT_COLORS } from './stats-chart.js';
import { Segments, StatsFilters, Unconfirmed } from './stats-filters.js';
import {
  counts,
  elapsed,
  isBad,
  modelOf,
  projectOf,
  report,
  select,
  startOf,
  type AgentRow,
  type Bin,
  type Filters,
  type Report,
  type StatRun,
  type StatsPlace,
  type Summary,
} from './stats-model.js';
import { useTokens, type StatsData } from './stats-source.js';
import {
  accessText,
  answerTexts,
  emptyText,
  modelName,
  outcomeTexts,
  projectName,
  useStatsText,
  type StatsText,
} from './stats-text.js';
import { StateIcon, type IconState } from './state-icon.js';
import { clock } from './time-text.js';

const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const link = `rounded-sm bg-transparent text-xs font-medium underline underline-offset-4 disabled:no-underline disabled:opacity-50 ${ring}`;
const card = 'min-w-0 rounded-lg border border-border p-4';
const wide = 'hidden @3xl:table-cell';
const small = 'text-xs text-muted-foreground';

type View = {
  data: StatsData;
  found: Report;
  filters: Filters;
  text: StatsText;
  /** Opens the run list with the conditions of the page and these ones. */
  onRuns: (patch?: Partial<Filters>) => void;
  onAgent: (profileId: string) => void;
  onAgents: (only: StatsPlace['only']) => void;
};
const dayFilter = (bin: Bin): Partial<Filters> => ({ period: 'custom', since: bin.from, until: startOf(bin.to) });

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={card}>
      <header className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className="mr-auto text-sm font-medium">{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}
function Tile({ title, value, children, onClick }: { title: string; value: ReactNode; children?: ReactNode; onClick?: () => void }) {
  const inside = (
    <>
      <span className="font-medium">{title}</span>
      <strong className="text-2xl font-semibold tabular-nums">{value}</strong>
      {children}
    </>
  );
  const look = `${card} flex flex-col items-start gap-0.5 text-left text-sm`;
  return onClick ? (
    <button type="button" onClick={onClick} className={`${look} bg-transparent hover:bg-state-hover ${ring}`}>
      {inside}
    </button>
  ) : (
    <div className={look}>{inside}</div>
  );
}
const Empty = ({ children }: { children: ReactNode }) => (
  <p className="rounded-lg border border-dashed border-input p-6 text-xs text-muted-foreground">{children}</p>
);
function Bars({
  label,
  items,
  whole,
  text,
}: {
  label: string;
  items: { key: string; name: string; count: number; quiet?: boolean; open: () => void }[];
  whole: number;
  text: StatsText;
}) {
  const most = Math.max(1, ...items.map((item) => item.count));
  return (
    <ul aria-label={label} className="-mx-2 flex flex-col gap-0.5">
      {items.map((item) => (
        <li key={item.key}>
          <button
            type="button"
            onClick={item.open}
            aria-label={`${item.name}: ${text.number(item.count)}, ${text.percent(item.count, whole)}`}
            className={`grid w-full grid-cols-[minmax(0,7.5rem)_1fr_2.5rem_3.5rem] items-center gap-2 rounded-md bg-transparent px-2 py-1.5 text-left text-xs hover:bg-state-hover @lg:grid-cols-[minmax(0,10rem)_1fr_2.5rem_3.5rem] ${ring}`}
          >
            <span className="truncate" title={item.name}>
              {item.name}
            </span>
            <span className="h-3.5">
              <i
                aria-hidden="true"
                className="block h-full rounded-r-sm"
                style={{
                  width: `max(3px, ${(item.count / most) * 100}%)`,
                  background: item.quiet ? STAT_COLORS.other : STAT_COLORS.done,
                }}
              />
            </span>
            <strong className="text-right font-medium tabular-nums">{text.number(item.count)}</strong>
            <span className="text-right tabular-nums text-muted-foreground">{text.percent(item.count, whole)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
function Change({ now, before, points = false, text }: { now: number; before: number; points?: boolean; text: StatsText }) {
  const { t, say, number } = text,
    change = points ? (now - before) * 100 : before ? (now / before - 1) * 100 : null;
  if (change === null) return <span className={small}>{t('No runs in the previous period')}</span>;
  const rounded = points ? Math.round(change * 10) / 10 : Math.round(change);
  if (!rounded) return <span className={small}>{t('Same as in the previous period')}</span>;
  const n = `${rounded > 0 ? '+' : '−'}${number(Math.abs(rounded))}`;
  return (
    <span className={small}>
      {points ? say('{n} pp to the previous period', { n }) : say('{n} % to the previous period', { n })}
    </span>
  );
}

function Overview({ found, filters, text, data, onRuns, onAgent, onAgents }: View) {
  const { t, say, number, percent } = text,
    { total, was, agents } = found;
  const own = agents.filter((row) => !row.deleted),
    used = own.filter((row) => row.runs).length,
    idle = own.filter((row) => !row.runs && row.access === null),
    ranked = agents.filter((row) => row.runs).sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name)),
    top = ranked.length > 8 ? ranked.slice(0, 7) : ranked,
    rest = ranked.slice(top.length),
    worst = [...agents].sort((a, b) => b.bad - a.bad)[0];
  const whole = [...found.projectBase.values()].reduce((sum, count) => sum + count, 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 @xl:grid-cols-3">
        <Tile title={t('Runs')} value={number(total.runs)} onClick={total.runs ? () => onRuns() : undefined}>
          {was ? <Change now={total.runs} before={was.runs} text={text} /> : null}
        </Tile>
        <Tile
          title={t('Profiles with runs')}
          value={data.catalogue ? say('{n} of {all}', { n: number(used), all: number(own.length) }) : number(used)}
          onClick={() => onAgents(data.catalogue && used < own.length ? 'idle' : '')}
        >
          {data.catalogue ? <span className={small}>{say('Without runs: {n}', { n: number(own.length - used) })}</span> : null}
        </Tile>
        {filters.outcome ? (
          <Tile title={t('Finished without a failure')} value={number(total.done)}>
            <span className={small}>{t('No share while the outcome filter is on')}</span>
          </Tile>
        ) : (
          <Tile
            title={t('Finished without a failure')}
            value={total.ended ? percent(total.done, total.ended) : t('No data')}
            onClick={total.done ? () => onRuns({ outcome: 'done' }) : undefined}
          >
            {total.ended ? (
              <span className={small}>{say('{n} of {all}', { n: number(total.done), all: number(total.ended) })}</span>
            ) : null}
            {total.ended && was?.ended ? (
              <Change points now={total.done / total.ended} before={was.done / was.ended} text={text} />
            ) : null}
            <Rest total={total} text={text} />
          </Tile>
        )}
      </div>
      {total.runs ? (
        <DaysChart
          runs={found.rows}
          from={found.from}
          to={found.to}
          undated={found.undated}
          onOpen={(bin) => onRuns(dayFilter(bin))}
        />
      ) : (
        <Empty>{t('No runs for these conditions.')}</Empty>
      )}
      <div className="grid gap-4 @3xl:grid-cols-2">
        <Card
          title={t('Most used')}
          action={
            <button type="button" className={link} onClick={() => onAgents('')}>
              {t('All agents')}
            </button>
          }
        >
          {top.length ? (
            <Bars
              label={t('Most used')}
              whole={whole}
              text={text}
              items={[
                ...top.map((row) => ({ key: row.profileId, name: row.name, count: row.runs, open: () => onAgent(row.profileId) })),
                ...(rest.length
                  ? [
                      {
                        key: 'rest',
                        name: say('Others: {n}', { n: number(rest.length) }),
                        count: rest.reduce((sum, row) => sum + row.runs, 0),
                        quiet: true,
                        open: () => onAgents(''),
                      },
                    ]
                  : []),
              ]}
            />
          ) : (
            <p className={small}>{t('No runs')}</p>
          )}
        </Card>
        <Card title={t('Worth a look')}>
          <ul className="flex flex-col gap-3 text-xs">
            {idle.length ? (
              <Note
                icon="start"
                title={say('Can be launched, but had no runs: {n}', { n: number(idle.length) })}
                action={t('Show')}
                onClick={() => onAgents('idle')}
              >
                {idle
                  .slice(0, 8)
                  .map((row) => row.name)
                  .join(', ')}
                {idle.length > 8 ? '…' : '.'} {t('A profile may have been turned on recently.')}
              </Note>
            ) : null}
            {total.bad ? (
              <Note
                icon="fail"
                title={say('Not finished: {n}', { n: number(total.bad) })}
                action={t('Look into them')}
                onClick={() => onRuns({ outcome: 'bad' })}
              >
                {say('Failed: {failed}, stopped: {stopped}.', { failed: number(total.failed), stopped: number(total.stopped) })}{' '}
                {worst ? say('Most of them: {name}, {n}.', { name: worst.name, n: number(worst.bad) }) : null}
              </Note>
            ) : null}
            {!idle.length && !total.bad ? (
              <li className="flex items-center gap-2 text-muted-foreground">
                <StateIcon state="done" />
                {t('Nothing to point out.')}
              </li>
            ) : null}
          </ul>
        </Card>
      </div>
    </div>
  );
}
/** Runs that are not part of the share are named, so nothing disappears silently. */
function Rest({ total, text: { say, number } }: { total: Summary; text: StatsText }) {
  if (!total.running && !total.unknown) return null;
  return (
    <span className={small}>
      {[
        total.running ? say('Still running: {n}', { n: number(total.running) }) : null,
        total.unknown ? say('Outcome unknown: {n}', { n: number(total.unknown) }) : null,
      ]
        .filter(Boolean)
        .join(' · ')}
    </span>
  );
}
function Note({
  icon,
  title,
  action,
  onClick,
  children,
}: {
  icon: IconState;
  title: string;
  action: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-start gap-2">
      <span className="pt-0.5">
        <StateIcon state={icon} />
      </span>
      <div className="min-w-0 space-y-0.5">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground [overflow-wrap:anywhere]">{children}</p>
      </div>
      <button type="button" className={link} aria-label={`${action}: ${title}`} onClick={onClick}>
        {action}
      </button>
    </li>
  );
}

type SortKey = 'name' | 'runs' | 'share' | 'last' | 'projects' | 'bad' | 'median' | 'fresh';
function Outcomes({ row, text: { t, say, number } }: { row: AgentRow; text: StatsText }) {
  const other = row.running + row.unknown;
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden="true" className="flex h-2 w-16 shrink-0 gap-0.5">
        {([['done', row.done], ['bad', row.bad], ['other', other]] as const).map(([key, count]) =>
          count ? (
            <i key={key} className="min-w-[3px] rounded-xs" style={{ flex: `${count} 1 0`, background: STAT_COLORS[key] }} />
          ) : null,
        )}
      </span>
      {row.bad ? say('Not finished: {n}', { n: number(row.bad) }) : row.ended ? t('no failures') : t('no outcome yet')}
    </span>
  );
}
function Agents({
  data,
  found,
  text,
  only,
  tokens,
  onOnly,
  onRuns,
  onAgent,
}: View & { only: StatsPlace['only']; onOnly: (only: StatsPlace['only']) => void; tokens: ReturnType<typeof useTokens> }) {
  const { t, say, number, percent, amount, time, when } = text;
  const [[key, direction], sort] = useState<[SortKey, 1 | -1]>(['runs', -1]),
    [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const rows = found.agents
    .filter((row) => row.name.toLowerCase().includes(query) && (only !== 'idle' || !row.runs) && (only !== 'bad' || row.bad))
    .sort((a, b) => {
      const byName = a.name.localeCompare(b.name);
      if (key === 'name') return direction * byName;
      const [x, y] = [a[key], b[key]];
      // Missing values stay last in both directions.
      if (x === null || y === null) return Number(x === null) - Number(y === null) || byName;
      return direction * (x - y) || byName;
    });
  const columns: { key: SortKey; name: string; hint?: string; look?: string }[] = [
    { key: 'name', name: t('Agent') },
    { key: 'runs', name: t('Runs'), look: 'whitespace-nowrap text-right' },
    { key: 'share', name: t('Share'), look: `${wide} whitespace-nowrap text-right` },
    { key: 'last', name: t('Last run'), look: wide },
    { key: 'projects', name: t('Projects'), look: `${wide} text-right` },
    { key: 'bad', name: t('Outcomes'), look: wide },
    { key: 'median', name: t('Time, median'), look: `${wide} text-right` },
    { key: 'fresh', name: t('New tokens, median'), hint: t('without repeated reading of the cache'), look: `${wide} text-right` },
  ];
  const partial = rows.some((row) => row.known < row.runs);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          type="search"
          className="h-8 max-w-56 text-xs"
          placeholder={t('Find an agent')}
          aria-label={t('Find an agent')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Segments
          label={t('Show')}
          value={only}
          onChange={onOnly}
          options={[
            ['', t('All')],
            ['idle', t('Without runs')],
            ['bad', t('Not finished')],
          ]}
        />
        {tokens.left ? (
          <span className={small}>{say('Reading tokens: {n} of {all}', { n: number(tokens.total - tokens.left), all: number(tokens.total) })}</span>
        ) : null}
      </div>
      {rows.length ? (
        <div className="overflow-hidden rounded-md border border-border">
          <table className="w-full border-collapse text-left text-xs" aria-label={t('Agents')}>
            <thead className="border-b border-border bg-muted/30 text-muted-foreground">
              <tr>
                {columns.map((column) => (
                  <th
                    key={column.key}
                    scope="col"
                    className={`${column.look ?? ''} px-3 py-2 align-top font-medium`}
                    aria-sort={key === column.key ? (direction > 0 ? 'ascending' : 'descending') : undefined}
                  >
                    <button
                      type="button"
                      className={`rounded-sm bg-transparent text-[length:inherit] font-medium hover:text-foreground ${ring}`}
                      style={{ textAlign: 'inherit' }}
                      onClick={() => sort(key === column.key ? [key, direction > 0 ? -1 : 1] : [column.key, column.key === 'name' ? 1 : -1])}
                    >
                      {column.name}
                      <span aria-hidden="true">{key === column.key ? (direction > 0 ? ' ↑' : ' ↓') : ''}</span>
                      {column.hint ? <span className="block font-normal">{column.hint}</span> : null}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((row) => {
                const note = [
                  row.deleted ? t('Only in history') : null,
                  row.empty && !row.deleted ? emptyText(row, text) : null,
                  !row.deleted && (row.access || (row.access === null && row.empty)) ? t(accessText(row.access)) : null,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <tr key={row.profileId} className="hover:bg-state-hover">
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className={`rounded-sm bg-transparent text-left font-medium underline-offset-4 hover:underline ${ring}`}
                        onClick={() => onAgent(row.profileId)}
                      >
                        {row.name}
                      </button>
                      {note ? <span className={`block text-muted-foreground ${row.runs ? '@3xl:whitespace-nowrap' : '@3xl:hidden'}`}>{note}</span> : null}
                      {row.runs ? (
                        <span className="block text-muted-foreground @3xl:hidden">
                          {[
                            percent(row.share ?? 0, 1),
                            time(row.median),
                            row.bad ? say('Not finished: {n}', { n: number(row.bad) }) : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-right font-medium tabular-nums">{number(row.runs)}</td>
                    <td className={`${wide} whitespace-nowrap px-3 py-2 text-right tabular-nums`}>{row.runs ? percent(row.share ?? 0, 1) : '–'}</td>
                    {row.runs ? (
                      <>
                        <td className={`${wide} whitespace-nowrap px-3 py-2`}>{row.last === null ? '–' : when(row.last)}</td>
                        <td className={`${wide} px-3 py-2 text-right tabular-nums`}>{number(row.projects)}</td>
                        <td className={`${wide} px-3 py-2`}>
                          <Outcomes row={row} text={text} />
                        </td>
                        <td className={`${wide} whitespace-nowrap px-3 py-2 text-right tabular-nums`}>{time(row.median)}</td>
                        <td
                          className={`${wide} whitespace-nowrap px-3 py-2 text-right tabular-nums`}
                          title={say('Data for {n} of {all}', { n: number(row.known), all: number(row.runs) })}
                        >
                          {tokens.waiting.has(row.profileId) ? '…' : `${amount(row.fresh)}${row.known && row.known < row.runs ? '*' : ''}`}
                        </td>
                      </>
                    ) : (
                      // The other columns have nothing to show, so the reason takes their place and the row stays low.
                      <td colSpan={5} className={`${wide} px-3 py-2 text-muted-foreground`}>
                        {note}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>{t('No matching agents.')}</Empty>
      )}
      <Unconfirmed count={found.unconfirmed} onShow={() => onRuns({ outcome: 'unconfirmed' })} />
      <p className={small}>
        {partial ? `* ${t('Tokens are not known for every run. The card of an agent shows how many are.')} ` : ''}
        {t('Time includes waiting and further turns.')}
        {data.catalogue ? '' : ` ${t('Availability could not be read.')}`}
      </p>
    </div>
  );
}

function Facts({ rows }: { rows: { key: string; name: ReactNode; value: string; hint?: string }[] }) {
  return (
    <dl className="flex flex-col gap-1.5 text-xs">
      {rows.map((row) => (
        <div key={row.key} className="flex justify-between gap-3">
          <dt className="flex items-center gap-2">{row.name}</dt>
          <dd className="text-right font-medium tabular-nums">
            {row.value}
            {row.hint ? <span className="ml-2 font-normal text-muted-foreground">{row.hint}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
const stateIcon = (run: StatRun): IconState =>
  run.outcome === 'done' ? 'done' : isBad(run) ? 'fail' : run.outcome === 'running' ? 'run' : 'unknown';
function reasonText(code: string | null, t: StatsText['t']) {
  if (code === null) return t('Reason not recorded');
  return code === 'other' ? t('Another reason, see the run') : t(runReasons[code] ?? code).replace(/\.$/, '');
}
function AgentCard({
  found,
  filters,
  text,
  data,
  tokens,
  onRuns,
  onProfile,
}: View & { tokens: ReturnType<typeof useTokens>; onProfile: (profileId: string) => void }) {
  const { t, say, number, percent, amount, time, when } = text;
  const row = found.agents[0];
  if (!row) return <Empty>{t('This profile is not in the library and has no recorded runs.')}</Empty>;
  const runs = found.rows,
    reading = tokens.waiting.has(row.profileId),
    spare = runs.filter((run) => run.fallback).length,
    answers = (answer: StatRun['answer']) => number(runs.filter((run) => run.answer === answer).length),
    reasons = (list: StatRun[]) =>
      counts(list, (run) => run.reason ?? '')
        .map(({ value, count }) => `${reasonText(value || null, t)}: ${number(count)}`)
        .join('. ');
  const bad = runs.filter(isBad),
    rejected = runs.filter((run) => run.answer === 'rejected'),
    coverage = say('Data for {n} of {all}', { n: number(row.known), all: number(row.runs) });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{row.name}</h2>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <StateIcon state={row.access === null && !row.deleted ? 'done' : row.access === undefined ? 'unknown' : 'fail'} />
            {t(accessText(row.access, row.deleted))}
            {row.lastEver === null ? null : <span>· {say('Last run: {day}', { day: `${when(row.lastEver)}, ${clock(row.lastEver)}` })}</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.catalogue && !row.deleted ? <Button onClick={() => onProfile(row.profileId)}>{t('Open profile')}</Button> : null}
          <Button disabled={!row.runs} onClick={() => onRuns()}>
            {t('Show runs')}
          </Button>
        </div>
      </div>
      {row.empty ? (
        <Empty>
          {emptyText(row, text)}.{' '}
          {row.access === null && !row.deleted
            ? t('The profile can be launched: check when its Manager instructions tell to choose it.')
            : ''}
        </Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 @3xl:grid-cols-4">
            <Tile title={t('Runs')} value={number(row.runs)}>
              <span className={small}>{say('{n} of all runs', { n: percent(row.share ?? 0, 1) })}</span>
            </Tile>
            <Tile title={t('Finished without a failure')} value={row.ended ? percent(row.done, row.ended) : t('No data')}>
              {row.ended ? <span className={small}>{say('{n} of {all}', { n: number(row.done), all: number(row.ended) })}</span> : null}
              <Rest total={row} text={text} />
            </Tile>
            <Tile title={t('Time, median')} value={row.timed ? time(row.median) : t('No data')}>
              {row.timed ? <span className={small}>{say('The longest: {time}', { time: time(row.longest) })}</span> : null}
              <span className={small}>{say('Data for {n} of {all}', { n: number(row.timed), all: number(row.runs) })}</span>
            </Tile>
            <Tile title={t('New tokens, median')} value={reading ? '…' : row.known ? amount(row.fresh) : t('No data')}>
              <span className={small}>{t('read and written, without repeated reading of the cache')}</span>
              <span className={small}>{reading ? t('Reading tokens…') : coverage}</span>
            </Tile>
          </div>
          <DaysChart
            runs={runs}
            from={found.from}
            to={found.to}
            undated={found.undated}
            height={150}
            onOpen={(bin) => onRuns(dayFilter(bin))}
          />
          <div className="grid gap-4 @3xl:grid-cols-2">
            <Card title={t('Projects')}>
              <Bars
                label={t('Projects')}
                whole={row.runs}
                text={text}
                items={counts(runs, projectOf).map(({ value, count }) => ({
                  key: value,
                  name: projectName(value, data.catalogue, t),
                  count,
                  open: () => onRuns({ project: value }),
                }))}
              />
            </Card>
            <Card title={t('Models')}>
              <Bars
                label={t('Models')}
                whole={row.runs}
                text={text}
                items={counts(runs, modelOf).map(({ value, count }) => ({
                  key: value,
                  name: modelName(value, t),
                  count,
                  open: () => onRuns({ model: value }),
                }))}
              />
              {spare ? <p className={`${small} mt-2`}>{say('On the fallback model: {n}', { n: number(spare) })}</p> : null}
            </Card>
            <Card
              title={t('Outcomes')}
              action={
                row.bad && !filters.outcome ? (
                  <button type="button" className={link} onClick={() => onRuns({ outcome: 'bad' })}>
                    {t('Look into them')}
                  </button>
                ) : null
              }
            >
              <Facts
                rows={(
                  [
                    ['done', 'done', row.done],
                    ['failed', 'fail', row.failed],
                    ['stopped', 'fail', row.stopped],
                    ['running', 'run', row.running],
                    ['unknown', 'unknown', row.unknown],
                  ] as const
                )
                  .filter(([key, , count]) => count || !['running', 'unknown'].includes(key))
                  .map(([key, icon, count]) => ({
                    key,
                    name: (
                      <>
                        <StateIcon state={count || key === 'done' ? icon : 'quiet'} />
                        {t(outcomeTexts[key])}
                      </>
                    ),
                    value: number(count),
                  }))}
              />
              <div className={`${small} mt-3 space-y-1`}>
                {bad.length ? <p>{`${t('Why not finished')}. ${reasons(bad)}.`}</p> : null}
                <p>
                  {(['accepted', 'rejected', 'unread'] as const).map((key) => `${t(answerTexts[key])}: ${answers(key)}`).join(' · ')}
                </p>
                {rejected.length ? <p>{`${t('Why rejected')}. ${reasons(rejected)}.`}</p> : null}
                {runs.some((run) => run.answer === 'unread') ? (
                  <p>{t('An unread answer is usual for background runs: BB delivered it itself.')}</p>
                ) : null}
              </div>
            </Card>
            <Card title={t('Tokens')}>
              <Facts
                rows={[
                  {
                    key: 'input',
                    name: t('New input'),
                    value: row.known ? amount(row.sumInput) : '–',
                    hint: say('median {n}', { n: amount(row.input) }),
                  },
                  {
                    key: 'output',
                    name: t('Output'),
                    value: row.known ? amount(row.sumOutput) : '–',
                    hint: say('median {n}', { n: amount(row.output) }),
                  },
                  { key: 'cache', name: t('Repeated reading of the cache'), value: row.known ? amount(row.sumCache) : '–' },
                ]}
              />
              <p className={`${small} mt-3`}>
                {t(
                  'The cache is what the model has already read in this chat and reads again at every step. It is usually much larger than the new text, so it is counted apart.',
                )}{' '}
                {reading ? t('Reading tokens…') : `${coverage}.`}
              </p>
            </Card>
          </div>
          <Card
            title={t('Latest runs')}
            action={
              <button type="button" className={link} onClick={() => onRuns()}>
                {say('All: {n}', { n: number(row.runs) })}
              </button>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs" aria-label={t('Latest runs')}>
                <thead className="text-muted-foreground">
                  <tr>
                    {[t('State'), t('Project'), t('Started'), t('Duration')].map((name, index) => (
                      <th key={name} scope="col" className={`py-1 font-medium ${index === 3 ? 'text-right' : 'pr-3'}`}>
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {runs.slice(0, 5).map((run) => (
                    <tr key={run.id}>
                      <td className="py-1.5 pr-3">
                        <span className="flex items-center gap-2">
                          <StateIcon state={stateIcon(run)} />
                          {t(outcomeTexts[run.outcome])}
                        </span>
                        {isBad(run) || run.reason ? (
                          <span className="block pl-[22px] text-muted-foreground">{reasonText(run.reason, t)}</span>
                        ) : null}
                      </td>
                      <td className="py-1.5 pr-3 text-muted-foreground">{projectName(projectOf(run), data.catalogue, t)}</td>
                      <td className="py-1.5 pr-3 text-muted-foreground">
                        {run.created === null ? '–' : `${when(run.created)}, ${clock(run.created)}`}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{time(elapsed(run))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

/** Five steps that stay readable under the normal text colour in both themes. */
const heat = (level: number) => `color-mix(in oklab, ${STAT_COLORS.done} ${[0, 9, 18, 27, 36, 45][level]}%, transparent)`;
const Blocked = () => (
  <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6">
    <circle cx="8" cy="8" r="5.5" />
    <path d="m4.2 11.8 7.6-7.6" />
  </svg>
);
function Matrix({ data, found, filters, text, onRuns, onAgent }: View) {
  const { t, say, number, percent } = text;
  const [mode, setMode] = useState<'count' | 'share'>('count');
  const cells = new Map<string, number>(),
    key = (profileId: string, project: string) => JSON.stringify([profileId, project]);
  for (const run of found.rows) {
    const cell = key(run.profileId, projectOf(run));
    cells.set(cell, (cells.get(cell) ?? 0) + 1);
  }
  const used = counts(found.rows, projectOf),
    columns = filters.project && !used.length ? [{ value: filters.project, count: 0 }] : used,
    quiet = (data.catalogue?.projects ?? []).filter(({ id }) => !columns.some(({ value }) => value === id)).length;
  const rows = found.agents
    .filter((row) => row.runs || row.access === null)
    .sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name));
  const value = (count: number, project: string) => (mode === 'count' ? count : count / (found.projectBase.get(project) ?? 1)),
    most = Math.max(...rows.flatMap((row) => columns.map(({ value: id }) => value(cells.get(key(row.profileId, id)) ?? 0, id))), 0);
  if (!columns.length) return <Empty>{t('No runs for these conditions.')}</Empty>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segments
          label={t('Show in cells')}
          value={mode}
          onChange={setMode}
          options={[
            ['count', t('Runs')],
            ['share', t('Share in the project')],
          ]}
        />
        <span className={`${small} inline-flex items-center gap-1.5`}>
          {t('less')}
          <span aria-hidden="true" className="flex gap-0.5">
            {[1, 2, 3, 4, 5].map((level) => (
              <i key={level} className="h-2.5 w-4 rounded-xs" style={{ background: heat(level) }} />
            ))}
          </span>
          {t('more')}
        </span>
        <span className={`${small} inline-flex items-center gap-1`}>
          <Blocked />
          {t('cannot be launched there now')}
        </span>
      </div>
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full border-collapse text-left text-xs" aria-label={t('Agents by project')}>
          <thead className="border-b border-border bg-muted/30 text-muted-foreground">
            <tr>
              <th scope="col" className="sticky left-0 z-10 min-w-36 bg-background px-3 py-2 align-bottom font-medium">
                {t('Agent')}
              </th>
              {columns.map(({ value: id, count }) => (
                <th key={id} scope="col" className="min-w-24 px-3 py-2 text-right align-bottom font-medium [overflow-wrap:anywhere]">
                  {projectName(id, data.catalogue, t)}
                  <span className="block font-normal tabular-nums">{number(count)}</span>
                </th>
              ))}
              <th scope="col" className="px-3 py-2 text-right align-bottom font-medium">
                {t('Total')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.profileId}>
                <th scope="row" className="sticky left-0 z-10 bg-background px-3 py-1 font-medium">
                  <button
                    type="button"
                    className={`rounded-sm bg-transparent text-left font-medium underline-offset-4 hover:underline ${ring}`}
                    onClick={() => onAgent(row.profileId)}
                  >
                    {row.name}
                  </button>
                </th>
                {columns.map(({ value: id }) => {
                  const count = cells.get(key(row.profileId, id)) ?? 0,
                    amount = value(count, id),
                    level = count ? Math.max(1, Math.ceil((amount / most) * 5)) : 0,
                    shown = mode === 'count' || !count ? number(count) : percent(amount, 1),
                    blocked = row.blocked[id];
                  const name = `${row.name}, ${projectName(id, data.catalogue, t)}: ${shown}${blocked ? `. ${t(accessText(blocked))}` : ''}`;
                  return (
                    <td key={id} className="p-0.5">
                      <button
                        type="button"
                        disabled={!count}
                        aria-label={name}
                        title={blocked ? t(accessText(blocked)) : undefined}
                        onClick={() => onRuns({ profile: row.profileId, project: id })}
                        className={`flex h-8 w-full items-center justify-end gap-2 rounded px-2.5 text-xs tabular-nums enabled:hover:ring-2 enabled:hover:ring-foreground ${count ? 'text-foreground' : 'text-muted-foreground'} ${ring}`}
                        style={{ background: level ? heat(level) : 'transparent' }}
                      >
                        {blocked ? <Blocked /> : null}
                        {shown}
                      </button>
                    </td>
                  );
                })}
                <td className="px-3 py-1 text-right font-medium tabular-nums">{number(row.runs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={small}>
        {t('A zero does not prove that the role was needed there.')}{' '}
        {quiet && !filters.project ? say('Projects without runs are not shown: {n}.', { n: number(quiet) }) : ''}
      </p>
    </div>
  );
}

export function StatsPage({
  data,
  place,
  onPlace,
  onRuns,
  onProfile,
}: {
  data: StatsData;
  place: StatsPlace;
  onPlace: (place: StatsPlace, replace?: boolean) => void;
  onRuns: (filters: Filters) => void;
  onProfile: (profileId: string) => void;
}) {
  const text = useStatsText(),
    { t, say, date } = text,
    { values } = useSettings();
  const { view, only, filters } = place,
    selection = useMemo(() => select(data.runs ?? [], filters, data.at), [data.runs, data.at, filters]);
  const tokens = useTokens(data, selection, view === 'agents' || view === 'agent');
  const found = useMemo(
    () => report(tokens.runs, data.catalogue, filters, data.at),
    [tokens.runs, data.catalogue, data.at, filters],
  );
  const card = view === 'agent',
    all = { ...filters, profile: card ? '' : filters.profile };
  const go = (next: Partial<StatsPlace>) => onPlace({ view: 'overview', only: '', filters: all, ...next });
  const views: View = {
    data,
    found,
    filters,
    text,
    onRuns: (patch) => onRuns({ ...filters, ...patch }),
    onAgent: (profile) => go({ view: 'agent', filters: { ...filters, profile } }),
    onAgents: (next) => go({ view: 'agents', only: next }),
  };
  const { before } = found;
  return (
    <section className="@container min-w-0 space-y-4 text-sm" aria-busy={data.loading}>
      <div className="flex flex-wrap items-center gap-3">
        <Segments
          label={t('Sections')}
          value={card ? 'agents' : view}
          onChange={(next) => go({ view: next })}
          options={[
            ['overview', t('Overview')],
            ['agents', t('Agents')],
            ['projects', t('Projects')],
          ]}
        />
        <span className="ml-auto flex items-center gap-3">
          {data.at ? <span className={small}>{say('Updated at {time}', { time: clock(data.at) })}</span> : null}
          <Button disabled={data.loading} onClick={data.refresh}>
            {t('Refresh')}
          </Button>
        </span>
      </div>
      {data.failed ? (
        <p role="alert" className="flex flex-wrap items-center gap-3 text-xs text-destructive">
          {data.runs ? t('The statistics could not be updated. The previous numbers are shown.') : t('The statistics could not be read.')}
          <Button disabled={data.loading} onClick={data.refresh}>
            {t('Retry')}
          </Button>
        </p>
      ) : null}
      {!data.runs ? (
        data.failed ? null : (
          <p role="status" className={small}>
            {t('Loading…')}
          </p>
        )
      ) : (
        <>
          <div className="space-y-2">
            <StatsFilters
              data={data}
              filters={filters}
              period="30"
              fixedProfile={card}
              onChange={(next) => onPlace({ ...place, filters: next }, true)}
            />
            <p className={small}>
              {filters.period === '1' ? date(found.to) : `${date(found.from)} – ${date(found.to)}`}
              {before && view === 'overview'
                ? ` · ${say('compared with {period}', {
                    period:
                      filters.period === '1'
                        ? say('{day} until {time}', { day: date(before.from), time: clock(before.to) })
                        : `${date(before.from)} – ${date(before.to)}`,
                  })}`
                : ''}
              {data.truncated ? ` · ${say('Only the latest runs are read: {n}', { n: text.number(data.runs.length) })}` : ''}
            </p>
          </div>
          {values?.enabled === false && view !== 'projects' ? (
            <p role="status" className="rounded-md border border-border p-3 text-xs">
              {t('Delegation is OFF. Profiles will not run until you turn it on at the top of the page.')}
            </p>
          ) : null}
          {view === 'overview' ? (
            <Overview {...views} />
          ) : view === 'agents' ? (
            <Agents {...views} only={only} tokens={tokens} onOnly={(next) => onPlace({ ...place, only: next }, true)} />
          ) : view === 'agent' ? (
            <AgentCard {...views} tokens={tokens} onProfile={onProfile} />
          ) : (
            <Matrix {...views} />
          )}
        </>
      )}
    </section>
  );
}
