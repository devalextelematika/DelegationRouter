import { describe, expect, it } from 'vitest';
import { at, catalogue, HOUR, NOW, statRun } from './stats-fixture.js';
import {
  bins,
  counts,
  elapsed,
  median,
  noFilters,
  plusDays,
  rangeOf,
  readFilters,
  readStatsPlace,
  report,
  select,
  startOf,
  statsAddress,
  statsHome,
  writeFilters,
  type Filters,
  type Period,
  type StatRun,
  type StatsPlace,
} from './stats-model.js';

const filters = (patch: Partial<Filters> = {}): Filters => ({ ...noFilters('30'), ...patch });
const text = (time: number) => {
  const date = new Date(time);
  return `${date.getMonth() + 1}-${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
};
const range = (patch: Partial<Filters>, runs: StatRun[] = [], now = NOW) => {
  const { from, to, before } = rangeOf(filters(patch), runs, now);
  return [text(from), text(to), before && [text(before.from), text(before.to)]];
};

describe('period', () => {
  it('counts today and the days before it, and compares with the same length before', () => {
    expect(range({ period: '1' })).toEqual(['6-17 0:00', '6-17 15:30', ['6-16 0:00', '6-16 15:30']]);
    expect(range({ period: '7' })).toEqual(['6-11 0:00', '6-17 15:30', ['6-4 0:00', '6-10 15:30']]);
    expect(range({ period: '30' })).toEqual(['5-19 0:00', '6-17 15:30', ['4-19 0:00', '5-18 15:30']]);
    expect(range({ period: '90' })[0]).toBe('3-20 0:00');
  });
  it('starts "all time" with the first readable run and compares it with nothing', () => {
    const runs = [statRun({ created: at(2, 3, 9) }), statRun({ created: null }), statRun()];
    expect(range({ period: 'all' }, runs)).toEqual(['2-3 0:00', '6-17 15:30', null]);
    expect(range({ period: 'all' })).toEqual(['6-17 0:00', '6-17 15:30', null]);
  });
  it('takes whole own days and stops at the present', () => {
    expect(range({ period: 'custom', since: at(6, 1, 0), until: at(6, 3, 0) })).toEqual([
      '6-1 0:00',
      '6-3 23:59',
      ['5-29 0:00', '5-31 23:59'],
    ]);
    expect(range({ period: 'custom', since: at(6, 17, 0), until: at(6, 17, 0) })[1]).toBe('6-17 15:30');
  });
  it('puts a run at midnight into the new day', () => {
    const last = statRun({ created: at(6, 16, 23, 59) + 59_999 }),
      first = statRun({ created: at(6, 17, 0) });
    expect(select([last, first], filters({ period: '1' }), NOW)).toEqual([first]);
  });
  it('keeps the borders of days over a clock change', () => {
    // Europe moves its clocks in the last weeks of March and October; other zones pass trivially.
    for (const [month, day] of [[3, 29], [10, 25]] as const) {
      const now = at(month, day + 2, 12),
        { from } = rangeOf(filters({ period: '7' }), [], now);
      expect(startOf(from)).toBe(from);
      const { columns } = bins([], from, now, 50);
      expect(columns).toHaveLength(7);
      for (const column of columns) {
        expect(startOf(column.from)).toBe(column.from);
        expect(plusDays(column.from, 1) - 1).toBe(column.to);
      }
    }
  });
});

describe('indicators', () => {
  it('keeps running, unknown and unconfirmed launches out of the share without a failure', () => {
    const { total, unconfirmed } = report(
      [
        statRun(),
        statRun(),
        statRun({ outcome: 'failed' }),
        statRun({ outcome: 'stopped' }),
        statRun({ outcome: 'running', finished: null }),
        statRun({ outcome: 'unknown', finished: null }),
        statRun({ outcome: 'unconfirmed', workerId: null }),
      ],
      catalogue(),
      filters(),
      NOW,
    );
    expect(total).toMatchObject({ runs: 6, done: 2, bad: 2, failed: 1, stopped: 1, ended: 4, running: 1, unknown: 1 });
    expect(unconfirmed).toBe(1);
  });
  it('never makes the share of one profile 100 % because of the profile filter', () => {
    const runs = [statRun(), statRun({ profileId: 'tester' }), statRun({ profileId: 'tester' }), statRun({ projectId: 'site' })];
    const share = (patch: Partial<Filters>) =>
      report(runs, catalogue(), filters(patch), NOW).agents.find((row) => row.profileId === 'coder')!.share;
    expect(share({})).toBe(0.5);
    expect(share({ profile: 'coder' })).toBe(0.5);
    expect(share({ profile: 'coder', project: 'shop' })).toBeCloseTo(1 / 3);
    const { projectBase } = report(runs, catalogue(), filters({ profile: 'coder' }), NOW);
    expect([...projectBase]).toEqual([['shop', 3], ['site', 1]]);
  });
  it('says there is no data instead of zero', () => {
    const { total, agents, was } = report([], catalogue(), filters(), NOW);
    expect(total).toMatchObject({ runs: 0, ended: 0, median: null, longest: null, fresh: null, last: null });
    expect(agents.every((row) => row.share === null)).toBe(true);
    expect(was!.runs).toBe(0);
    expect(report([], catalogue(), filters({ period: 'all' }), NOW).was).toBeNull();
  });
  it('measures time only where both ends are known and in order', () => {
    expect(elapsed(statRun())).toBe(60_000);
    expect(elapsed(statRun({ finished: null }))).toBeNull();
    expect(elapsed(statRun({ created: null, finished: 5 }))).toBeNull();
    expect(elapsed(statRun({ finished: 1 }))).toBeNull();
    expect([median([]), median([3]), median([9, 1, 2]), median([4, 1, 2, 9])]).toEqual([null, 3, 2, 3]);
  });
  it('splits tokens into new input, output and cache and shows the coverage', () => {
    const { total } = report(
      [
        statRun({ tokens: { fresh: 100, output: 20, cache: 900 } }),
        statRun({ tokens: { fresh: 300, output: 40, cache: 0 } }),
        statRun(),
      ],
      null,
      filters(),
      NOW,
    );
    expect(total).toMatchObject({ known: 2, runs: 3, fresh: 200, input: 170, output: 30, sumInput: 340, sumOutput: 60, sumCache: 900 });
  });
});

describe('agents', () => {
  const runs = [
    statRun(),
    statRun({ profileId: 'tester', name: 'Tester', created: at(1, 5) }),
    statRun({ profileId: 'old', name: 'Old role', projectId: 'site' }),
    statRun({ profileId: 'lost', name: 'Lost' }),
    statRun({ profileId: 'lost', name: 'Lost before', created: at(6, 1) }),
  ];
  const rows = (patch: Partial<Filters> = {}, all = runs, names: ReturnType<typeof catalogue> | null = catalogue()) =>
    Object.fromEntries(report(all, names, filters(patch), NOW).agents.map((row) => [row.name, row]));
  it('keeps every profile of the catalogue and says why it has no runs', () => {
    const found = rows();
    expect(Object.keys(found)).toEqual(['Coder', 'Tester', 'Writer', 'Old role', 'Lost']);
    expect([found.Coder!.empty, found.Tester!.empty, found.Writer!.empty]).toEqual([null, 'period', 'never']);
    expect(found.Tester!.lastEver).toBe(at(1, 5));
    expect(rows({ project: 'site' }).Coder!.empty).toBe('filters');
    expect(found.Lost!.deleted).toBe(true);
  });
  it('shows a deleted profile only with its runs', () => {
    expect(rows({ project: 'shop' })['Old role']).toBeUndefined();
    expect(rows({ profile: 'old', project: 'shop' })['Old role']).toMatchObject({ runs: 0, deleted: true });
  });
  it('names the first obstacle for the chosen project', () => {
    expect(rows().Coder!.access).toBeNull();
    expect(rows({ project: 'site' }).Coder!.access).toBe('not_assigned');
    expect(rows({ project: 'site' }).Writer!.access).toBe('profile_off');
    expect(rows({ project: 'gone' }).Coder!.access).toBeUndefined();
  });
  it('works without the catalogue', () => {
    const found = rows({}, runs, null);
    expect(Object.keys(found)).toEqual(['Coder', 'Tester', 'Old role', 'Lost']);
    expect(Object.values(found).every((row) => row.access === undefined && !row.deleted)).toBe(true);
  });
});

it('gives the same number of runs in every section for any filters', () => {
  const pick = <T>(values: readonly T[], index: number) => values[index % values.length]!;
  const runs = Array.from({ length: 600 }, (_, i) =>
    statRun({
      created: i % 97 === 0 ? null : NOW - i * 7 * HOUR,
      profileId: pick(['coder', 'tester', 'old', 'lost'], i * 7),
      projectId: pick(['shop', 'site', null], i * 5),
      model: pick(['gpt', 'claude', null], i * 11),
      outcome: pick(['done', 'done', 'failed', 'stopped', 'running', 'unknown', 'unconfirmed'] as const, i * 3),
    }),
  );
  let checked = 0;
  for (const period of ['1', '7', '30', '90', 'all', 'custom'] as Period[])
    for (const project of ['', 'shop', 'none'])
      for (const profile of ['', 'coder'])
        for (const model of ['', 'claude'])
          for (const outcome of ['', 'done', 'bad', 'running', 'unknown', 'unconfirmed'] as const) {
            const asked = filters({ period, project, profile, model, outcome, ...(period === 'custom' ? { since: at(4, 2, 0), until: at(5, 9, 0) } : {}) });
            const found = report(runs, catalogue(), asked, NOW),
              { rows } = found;
            expect(select(runs, asked, NOW)).toEqual(rows);
            expect(found.agents.reduce((n, row) => n + row.runs, 0)).toBe(rows.length);
            expect(counts(rows, (run) => run.projectId ?? 'none').reduce((n, item) => n + item.count, 0)).toBe(rows.length);
            for (const limit of [5, 40, 400])
              expect(bins(rows, found.from, found.to, limit).columns.reduce((n, bin) => n + bin.done + bin.bad + bin.other, 0)).toBe(
                rows.length - found.undated,
              );
            checked += rows.length;
          }
  expect(checked).toBeGreaterThan(5000);
});
it('joins days into whole weeks when they do not fit', () => {
  const day = bins([], at(6, 1), NOW, 20);
  expect([day.days, day.columns.length]).toEqual([1, 17]);
  const week = bins([], at(6, 1), NOW, 10);
  expect([week.days, week.columns.length]).toEqual([7, 3]);
  expect(week.columns.map((bin) => text(bin.from))).toEqual(['6-1 0:00', '6-4 0:00', '6-11 0:00']);
  expect(bins([], at(1, 1), NOW, 6)).toMatchObject({ days: 28 });
});
it('opens the runs of one column by its days', () => {
  const runs = Array.from({ length: 40 }, (_, i) => statRun({ created: NOW - i * 20 * HOUR }));
  const found = report(runs, null, filters({ period: '90' }), NOW);
  for (const bin of bins(found.rows, found.from, found.to, 14).columns)
    expect(select(runs, filters({ period: 'custom', since: bin.from, until: startOf(bin.to) }), NOW)).toHaveLength(bin.all);
});

describe('address', () => {
  const again = (place: StatsPlace) => {
    const { subPath, search } = statsAddress(place);
    return readStatsPlace(subPath, search);
  };
  it('returns the same place', () => {
    const places: StatsPlace[] = [
      statsHome(),
      { view: 'agents', only: 'idle', filters: filters({ period: '7', model: 'a b/c&d', outcome: 'bad' }) },
      { view: 'projects', only: '', filters: filters({ period: 'custom', since: at(5, 2, 0), until: at(5, 9, 0), project: 'none' }) },
      { view: 'agent', only: '', filters: filters({ profile: 'a/b ?%', period: 'all' }) },
    ];
    for (const place of places) expect(again(place)).toEqual(place);
    expect(statsAddress(statsHome())).toEqual({ subPath: 'stats', search: '' });
  });
  it('replaces damaged values by the default ones', () => {
    const read = (search: string) => readFilters(new URLSearchParams(search), '30');
    for (const search of ['period=5', 'period=custom', 'period=custom&since=2026-02-31&until=2026-03-01', 'period=custom&since=2026-05-09&until=2026-05-02', 'outcome=x'])
      expect(read(search), search).toEqual(filters());
    expect(readStatsPlace('stats/unknown')).toEqual(statsHome());
    expect(readStatsPlace('stats/agent/%')).toMatchObject({ view: 'agents' });
    expect(readStatsPlace('runs')).toBeNull();
    expect(readStatsPlace('')).toBeNull();
  });
  it('writes only what differs from the default period', () => {
    const write = (value: Filters, period: Period) => {
      const query = new URLSearchParams();
      writeFilters(query, value, period);
      return query.toString();
    };
    expect(write(filters(), '30')).toBe('');
    expect(write(filters(), 'all')).toBe('period=30');
  });
});
