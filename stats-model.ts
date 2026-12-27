import type { ProjectBlock, ProfileStatus, StatCatalogue } from './project-access.js';
import type { TokenSplit } from './stats-tokens.js';

/** One recorded run without any text. `unconfirmed` has no Worker and is not counted as a run. */
export type StatRun = {
  id: string;
  managerId: string;
  workerId: string | null;
  profileId: string;
  name: string;
  projectId: string | null;
  model: string | null;
  reasoning: string | null;
  fallback: boolean;
  /** null marks an unreadable time. */
  created: number | null;
  finished: number | null;
  outcome: 'unconfirmed' | 'running' | 'done' | 'failed' | 'stopped' | 'unknown';
  answer: 'accepted' | 'rejected' | 'unread' | null;
  reason: string | null;
  attention: boolean;
  tokens: TokenSplit | null;
};

export const PERIODS = ['1', '7', '30', '90', 'all', 'custom'] as const;
export const OUTCOMES = ['done', 'bad', 'running', 'unknown', 'unconfirmed'] as const;
export type Period = (typeof PERIODS)[number];
/** Empty text means any value. `since` and `until` are local days of a custom period. */
export type Filters = {
  period: Period;
  since: number | null;
  until: number | null;
  project: string;
  profile: string;
  model: string;
  outcome: '' | (typeof OUTCOMES)[number];
};
export const noFilters = (period: Period): Filters => ({
  period,
  since: null,
  until: null,
  project: '',
  profile: '',
  model: '',
  outcome: '',
});
/** A run without a recorded project or model still has to be found by a filter. */
export const NONE = 'none';
export const projectOf = (run: StatRun) => run.projectId ?? NONE;
export const modelOf = (run: StatRun) => run.model ?? NONE;

/* Time. Days are counted by the calendar, so a clock change does not move their borders. */
export const startOf = (time: number) => new Date(time).setHours(0, 0, 0, 0);
export function plusDays(time: number, days: number) {
  const date = new Date(time);
  date.setDate(date.getDate() + days);
  return date.getTime();
}
const dayCount = (from: number, to: number) => Math.round((startOf(to) - startOf(from)) / 86_400_000) + 1;
const pad = (value: number, size = 2) => String(value).padStart(size, '0');
export function dayText(time: number) {
  const date = new Date(time);
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function readDay(text: string | null): number | null {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const time = new Date(`${text}T00:00`).getTime();
  return Number.isFinite(time) && dayText(time) === text ? time : null;
}

export type Range = { from: number; to: number; before: { from: number; to: number } | null };
/** The period and the one of the same length before it. "All time" has nothing before it. */
export function rangeOf(filters: Filters, runs: readonly StatRun[], now: number): Range {
  const today = startOf(now);
  if (filters.period === 'custom' && filters.since !== null && filters.until !== null) {
    const from = startOf(filters.since),
      to = Math.min(plusDays(startOf(filters.until), 1) - 1, now),
      days = dayCount(from, Math.max(from, to));
    return { from, to, before: { from: plusDays(from, -days), to: plusDays(to, -days) } };
  }
  if (filters.period === 'all' || filters.period === 'custom') {
    let from = now;
    for (const { created } of runs) if (created !== null && created < from) from = created;
    return { from: startOf(from), to: now, before: null };
  }
  const days = Number(filters.period),
    from = plusDays(today, 1 - days);
  return { from, to: now, before: { from: plusDays(from, -days), to: plusDays(now, -days) } };
}

/* Filters. This is the only place that decides whether a run belongs to a selection. */
export const isBad = (run: StatRun) => run.outcome === 'failed' || run.outcome === 'stopped';
function inPeriod(run: StatRun, filters: Filters, range: { from: number; to: number }) {
  // The start of an unreadable time is unknown, so only "all time" may count such a run.
  if (run.created === null) return filters.period === 'all';
  // A clock slightly behind the server must not hide the newest runs.
  return run.created >= range.from && (run.created <= range.to || filters.period === 'all');
}
function matches(run: StatRun, filters: Filters, skipProfile = false) {
  const outcome =
    filters.outcome === '' ? run.outcome !== 'unconfirmed' : filters.outcome === 'bad' ? isBad(run) : run.outcome === filters.outcome;
  return (
    outcome &&
    (!filters.project || projectOf(run) === filters.project) &&
    (skipProfile || !filters.profile || run.profileId === filters.profile) &&
    (!filters.model || modelOf(run) === filters.model)
  );
}
const byNewest = (a: StatRun, b: StatRun) =>
  (b.created ?? -1) - (a.created ?? -1) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
/** The runs of a selection, newest first. */
export function select(runs: readonly StatRun[], filters: Filters, now: number, attention = false) {
  const range = rangeOf(filters, runs, now);
  return runs
    .filter((run) => (!attention || run.attention) && inPeriod(run, filters, range) && matches(run, filters))
    .sort(byNewest);
}

/* Indicators. */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b),
    middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
/** From the launch to the last change of the Worker chat, waiting and further turns included. */
export const elapsed = (run: Pick<StatRun, 'created' | 'finished'>) =>
  run.created !== null && run.finished !== null && run.finished >= run.created ? run.finished - run.created : null;

export function summary(runs: readonly StatRun[]) {
  const count = (outcome: StatRun['outcome']) => runs.filter((run) => run.outcome === outcome).length;
  const done = count('done'),
    failed = count('failed'),
    stopped = count('stopped'),
    times = runs.map(elapsed).filter((time) => time !== null),
    tokens = runs.map((run) => run.tokens).filter((split) => split !== null),
    sum = (key: keyof TokenSplit) => tokens.reduce((total, split) => total + split[key], 0);
  let last: number | null = null;
  for (const { created } of runs) if (created !== null && (last === null || created > last)) last = created;
  return {
    runs: runs.length,
    done,
    failed,
    stopped,
    bad: failed + stopped,
    /** Finished with a known outcome: the base of "finished without a failure". */
    ended: done + failed + stopped,
    running: count('running'),
    unknown: count('unknown'),
    projects: new Set(runs.map(projectOf)).size,
    last,
    timed: times.length,
    median: median(times),
    longest: times.length ? times.reduce((a, b) => Math.max(a, b)) : null,
    known: tokens.length,
    fresh: median(tokens.map((split) => split.fresh)),
    input: median(tokens.map((split) => split.fresh - split.output)),
    output: median(tokens.map((split) => split.output)),
    sumInput: sum('fresh') - sum('output'),
    sumOutput: sum('output'),
    sumCache: sum('cache'),
  };
}
export type Summary = ReturnType<typeof summary>;

export type Reason = NonNullable<ProfileStatus['reason']> | ProjectBlock;
/** null: can be launched now; undefined: could not be read. */
export type Access = Reason | null | undefined;
export type AgentRow = Summary & {
  profileId: string;
  name: string;
  deleted: boolean;
  access: Access;
  blocked: Record<string, ProjectBlock>;
  share: number | null;
  /** Why there are no runs in the selection. */
  empty: 'never' | 'period' | 'filters' | null;
  lastEver: number | null;
};
function group<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(key(item));
    if (list) list.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}
function accessOf(profile: StatCatalogue['profiles'][number], project: string, catalogue: StatCatalogue): Access {
  if (profile.deleted) return 'unavailable';
  if (project) {
    if (!catalogue.projects.some(({ id }) => id === project)) return undefined;
    if (profile.blocked[project]) return profile.blocked[project];
  }
  return profile.reason;
}
/** One calculation for every section, so their numbers cannot differ. */
export function report(runs: readonly StatRun[], catalogue: StatCatalogue | null, filters: Filters, now: number) {
  const range = rangeOf(filters, runs, now),
    inside = runs.filter((run) => inPeriod(run, filters, range));
  const rows = inside.filter((run) => matches(run, filters)).sort(byNewest),
    others = inside.filter((run) => matches(run, filters, true)),
    base = others.length,
    { before } = range;
  const earlier = before && runs.filter((run) => run.created !== null && run.created >= before.from && run.created <= before.to && matches(run, filters));
  const mine = group(rows, (run) => run.profileId),
    confirmed = runs.filter((run) => run.outcome !== 'unconfirmed'),
    ever = group(confirmed, (run) => run.profileId),
    current = new Set(inside.filter((run) => run.outcome !== 'unconfirmed').map((run) => run.profileId));
  const profiles = [...(catalogue?.profiles ?? [])];
  // A profile the catalogue does not name keeps the name of its latest run.
  const listed = new Set(profiles.map(({ profileId }) => profileId));
  for (const [profileId, own] of ever)
    if (!listed.has(profileId))
      profiles.push({ profileId, name: [...own].sort(byNewest)[0]!.name, deleted: catalogue !== null, reason: null, blocked: {} });
  const agents = profiles
    .filter(({ profileId }) => !filters.profile || profileId === filters.profile)
    .map((profile): AgentRow => {
      const own = mine.get(profile.profileId) ?? [],
        all = ever.get(profile.profileId) ?? [];
      return {
        ...summary(own),
        profileId: profile.profileId,
        name: profile.name,
        deleted: profile.deleted,
        blocked: profile.blocked,
        access: catalogue ? accessOf(profile, filters.project, catalogue) : undefined,
        share: base ? own.length / base : null,
        empty: own.length ? null : !all.length ? 'never' : current.has(profile.profileId) ? 'filters' : 'period',
        lastEver: summary(all).last,
      };
    })
    .filter((row) => !row.deleted || row.runs > 0 || row.profileId === filters.profile);
  return {
    ...range,
    rows,
    /** Runs of every project for the same conditions except the profile: the base of a share inside a project. */
    projectBase: new Map(counts(others, projectOf).map(({ value, count }) => [value, count])),
    agents,
    total: summary(rows),
    was: earlier && summary(earlier),
    /** Launches without a confirmed Worker for the same conditions. */
    unconfirmed: filters.outcome ? 0 : inside.filter((run) => matches(run, { ...filters, outcome: 'unconfirmed' })).length,
    undated: rows.filter((run) => run.created === null).length,
  };
}
export type Report = ReturnType<typeof report>;

export type Bin = { from: number; to: number; done: number; bad: number; other: number; all: number };
/** Columns of whole days. When they do not fit, each column takes whole weeks and the oldest may be shorter. */
export function bins(runs: readonly StatRun[], from: number, to: number, limit: number): { days: number; columns: Bin[] } {
  const count = Math.max(1, dayCount(from, Math.max(from, to))),
    days = count > limit ? 7 * Math.ceil(count / (7 * limit)) : 1,
    end = plusDays(startOf(from), count),
    columns: Bin[] = [];
  for (let left = count; left > 0; left -= days)
    columns.unshift({
      from: plusDays(startOf(from), Math.max(0, left - days)),
      to: plusDays(startOf(from), left) - 1,
      done: 0,
      bad: 0,
      other: 0,
      all: 0,
    });
  for (const run of runs) {
    if (run.created === null) continue;
    // A run slightly ahead of this clock belongs to the last column.
    const created = Math.min(run.created, end - 1),
      column = columns.find((bin) => created >= bin.from && created <= bin.to);
    if (!column) continue;
    column.all++;
    column[run.outcome === 'done' ? 'done' : isBad(run) ? 'bad' : 'other']++;
  }
  return { days, columns };
}
export function counts(runs: readonly StatRun[], key: (run: StatRun) => string | null) {
  const found = new Map<string, number>();
  for (const run of runs) {
    const value = key(run);
    if (value !== null) found.set(value, (found.get(value) ?? 0) + 1);
  }
  return [...found].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
}

/* Address. A damaged value is replaced by the default one. */
export function readFilters(query: URLSearchParams, period: Period): Filters {
  const filters = noFilters(period),
    asked = query.get('period') as Period | null,
    outcome = query.get('outcome') as Filters['outcome'] | null,
    since = readDay(query.get('since')),
    until = readDay(query.get('until'));
  if (asked && PERIODS.includes(asked)) {
    if (asked !== 'custom') filters.period = asked;
    else if (since !== null && until !== null && since <= until) Object.assign(filters, { period: asked, since, until });
  }
  if (outcome && (OUTCOMES as readonly string[]).includes(outcome)) filters.outcome = outcome;
  for (const key of ['project', 'profile', 'model'] as const) filters[key] = query.get(key)?.slice(0, 200) ?? '';
  return filters;
}
export function writeFilters(query: URLSearchParams, filters: Filters, period: Period) {
  if (filters.period !== period) query.set('period', filters.period);
  if (filters.period === 'custom' && filters.since !== null && filters.until !== null) {
    query.set('since', dayText(filters.since));
    query.set('until', dayText(filters.until));
  }
  for (const key of ['project', 'profile', 'model', 'outcome'] as const)
    if (filters[key]) query.set(key, filters[key]);
}
export const sameFilters = (a: Filters, b: Filters) =>
  (Object.keys(a) as (keyof Filters)[]).every((key) => a[key] === b[key]);

export type StatsPlace = {
  view: 'overview' | 'agents' | 'projects' | 'agent';
  only: '' | 'idle' | 'bad';
  filters: Filters;
};
export const STATS = 'stats';
const STATS_PERIOD: Period = '30';
export const statsHome = (): StatsPlace => ({ view: 'overview', only: '', filters: noFilters(STATS_PERIOD) });
/** null when the address belongs to another tab. */
export function readStatsPlace(subPath: string, search = ''): StatsPlace | null {
  const [root, view, id] = subPath.split('/');
  if (root !== STATS) return null;
  const query = new URLSearchParams(search),
    filters = readFilters(query, STATS_PERIOD),
    only = query.get('only');
  const place: StatsPlace = { view: 'overview', only: '', filters };
  if (view === 'agent' && id) {
    try {
      return { ...place, view, filters: { ...filters, profile: decodeURIComponent(id) } };
    } catch {
      return { ...place, view: 'agents' };
    }
  }
  if (view === 'agents') return { ...place, view, only: only === 'idle' || only === 'bad' ? only : '' };
  return view === 'projects' ? { ...place, view } : place;
}
export function statsAddress({ view, only, filters }: StatsPlace): { subPath: string; search: string } {
  const query = new URLSearchParams(),
    card = view === 'agent';
  writeFilters(query, card ? { ...filters, profile: '' } : filters, STATS_PERIOD);
  if (view === 'agents' && only) query.set('only', only);
  return {
    subPath: card ? `${STATS}/agent/${encodeURIComponent(filters.profile)}` : view === 'overview' ? STATS : `${STATS}/${view}`,
    search: query.toString(),
  };
}
