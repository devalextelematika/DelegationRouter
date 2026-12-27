// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { loadPluginApp, renderSlot } from '@get-bb/plugin-sdk/testing/app';
import { useTranslate } from './language.js';
import { catalogue, NOW, statRun } from './stats-fixture.js';
import type { StatRun } from './stats-model.js';
import { accessText, answerTexts, outcomeTexts, periodTexts } from './stats-text.js';

let width = 700;
const measures = new Set<() => void>();
beforeEach(() => {
  width = 700;
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly measure: () => void) {}
      observe() {
        measures.add(this.measure);
      }
      disconnect() {
        measures.delete(this.measure);
      }
    },
  );
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => width);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const DAY = 86_400_000;
const pageRun = (run: StatRun) => ({
  id: run.id,
  managerId: run.managerId,
  managerTitle: 'Chat',
  workerId: run.workerId,
  name: run.name,
  model: run.model,
  fallback: null,
  created: new Date(run.created!).toISOString(),
  updated: new Date(run.created!).toISOString(),
  finished: run.finished,
  state: run.outcome === 'running' ? 'running' : run.outcome === 'unconfirmed' ? 'not_started' : 'finished',
  resultState: 'valid',
  diagnostic: null,
  issued: false,
  result: null,
});
type Options = {
  runs?: StatRun[];
  subPath?: string;
  search?: string;
  language?: string;
  rpc?: Record<string, (input: any) => unknown>;
  events?: (input: { threadId: string; types: string[] }) => Promise<unknown[]>;
};
async function open({ runs = [], subPath = 'stats', search = '', language = 'en', rpc = {}, events = async () => [] }: Options = {}) {
  const app = await loadPluginApp(() => import('./app.js')),
    list = vi.fn(events);
  const slot = renderSlot(app.navPanels[0]!, { subPath, experimental_search: search } as any, {
    settings: { enabled: true, language },
    sdk: { threads: { events: { list } } } as any,
    rpc: {
      'stats.runs': () => ({ runs, truncated: false }),
      'stats.catalogue': catalogue,
      'runs.page': ({ ids, offset }: any) =>
        ids ? ids.map((id: string) => pageRun(runs.find((run) => run.id === id)!)) : runs.slice(offset, offset + 21).map(pageRun),
      'profiles.list': () => ({ items: [], nextCursor: null }),
      'profiles.status': () => [],
      'profiles.vendors': () => [],
      ...rpc,
    },
  });
  if (subPath.startsWith('stats')) await slot.findByRole('group', { name: language === 'ru' ? 'Разделы' : 'Sections' });
  const calls = (method: string) => slot.inspection.rpcCalls.filter((call) => call.method === method);
  const places = () =>
    slot.inspection.navigateCalls
      .filter((call: any) => call.method === 'toPluginPanel')
      .map((call: any) => [call.options.subPath ?? '', call.options.experimental_search ?? '', call.options.replace ?? false]);
  return { slot, list, calls, places };
}
const journal = () => [
  ...Array.from({ length: 23 }, (_, i) => statRun({ created: NOW - i * 3_600_000 })),
  statRun({ outcome: 'failed', created: NOW - 2 * DAY }),
  statRun({ outcome: 'stopped', created: NOW - 2 * DAY, projectId: 'site', profileId: 'old', name: 'Old role' }),
  statRun({ outcome: 'running', finished: null, answer: null }),
  statRun({ outcome: 'unconfirmed', workerId: null, finished: null, answer: null }),
  statRun({ created: NOW - 40 * DAY }),
];
const tile = (slot: any, name: string) => slot.getByRole('button', { name: new RegExp(`^${name}`) }) as HTMLElement;

it('opens the runs behind every number with the same count and returns', async () => {
  const { slot, places, calls } = await open({ runs: journal() });
  const runs = await slot.findByRole('button', { name: /^Runs ?26/ });
  expect(runs.textContent).toContain('+2,500 % to the previous period');
  expect(tile(slot, 'Finished without a failure').textContent).toContain('92 %23 of 25');
  expect(tile(slot, 'Finished without a failure').textContent).toContain('Still running: 1');
  expect(tile(slot, 'Profiles with runs').textContent).toContain('1 of 3');
  fireEvent.click(runs);
  await slot.findByText('Runs found: 26');
  expect(slot.getAllByRole('row')).toHaveLength(21);
  expect(calls('runs.page').at(-1)!.input).toHaveProperty('ids.length', 20);
  fireEvent.click(slot.getByRole('button', { name: 'Next' }));
  await waitFor(() => expect(slot.getAllByRole('row')).toHaveLength(7));
  expect((slot.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(slot.getByRole('button', { name: /Back to statistics/ }));
  fireEvent.click(await slot.findByRole('button', { name: 'Look into them: Not finished: 2' }));
  await slot.findByText('Runs found: 2');
  expect(places()).toEqual([
    ['runs', 'period=30', false],
    ['runs', 'from=20&period=30', true],
    ['stats', '', false],
    ['runs', 'period=30&outcome=bad', false],
  ]);
  // One reading serves the statistics and the list, so their numbers cannot drift apart.
  expect(calls('stats.runs')).toHaveLength(1);
});

it('keeps the run list as it was while no filter is used', async () => {
  const { slot, calls } = await open({ runs: journal(), subPath: 'runs' });
  await slot.findByRole('table', { name: 'Runs' });
  expect(calls('runs.page').map((call) => call.input)).toEqual([{ offset: 0, attention: false }]);
  expect(calls('stats.runs')).toHaveLength(0);
  fireEvent.click(slot.getByRole('button', { name: 'Filters' }));
  const outcomes = async () => {
    fireEvent.click(await slot.findByRole('button', { name: 'More filters' }));
    return slot.getByRole('combobox', { name: 'Outcome' });
  };
  fireEvent.change(await outcomes(), { target: { value: 'unconfirmed' } });
  await slot.findByText('Runs found: 1');
  expect(slot.getByText('Not started')).toBeTruthy();
  fireEvent.click(slot.getByRole('button', { name: 'Reset filters' }));
  await waitFor(() => expect(calls('runs.page').at(-1)!.input).toEqual({ offset: 0, attention: false }));
});
it('does not break the plain run list when the recorded runs cannot be read', async () => {
  const { slot } = await open({
    runs: journal(),
    subPath: 'runs',
    search: '?period=7',
    rpc: {
      'stats.runs': () => {
        throw new Error('damaged');
      },
    },
  });
  expect((await slot.findByRole('alert')).textContent).toContain('The filters could not be loaded');
  expect((slot.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(slot.getByRole('button', { name: 'Reset filters' }));
  await waitFor(() => expect(slot.getAllByRole('row').length).toBeGreaterThan(20));
});
it('names the launches a filter leaves out, also among those that need attention', async () => {
  const refused = statRun({ outcome: 'unconfirmed', workerId: null, finished: null, answer: null, attention: true });
  const { slot, calls } = await open({ runs: [...journal(), refused], subPath: 'runs', search: '?attention=1&period=7' });
  await slot.findByText('Runs found: 0');
  expect(slot.getByText(/not counted as runs: 1/)).toBeTruthy();
  fireEvent.click(slot.getByRole('button', { name: 'Show' }));
  await slot.findByText('Runs found: 1');
  await waitFor(() => expect(calls('runs.page').at(-1)?.input).toEqual({ ids: [refused.id] }));
});
it('asks for nothing when no run matches', async () => {
  const { slot, calls } = await open({ runs: journal(), subPath: 'runs', search: '?model=gone' });
  await slot.findByText('No runs for these conditions.');
  expect(calls('runs.page')).toHaveLength(0);
});

it('chooses a day with the keyboard, opens it and offers a table', async () => {
  const { slot, places } = await open({ runs: journal() });
  const chart = await slot.findByRole('group', { name: /^Runs by day/ });
  fireEvent.keyDown(chart, { key: 'ArrowLeft' });
  expect(slot.getByText(/^Jun 17\. Runs: 17\./)).toBeTruthy();
  fireEvent.keyDown(chart, { key: 'ArrowLeft' });
  fireEvent.keyDown(chart, { key: 'Enter' });
  await slot.findByText('Runs found: 7');
  expect(places().at(-1)).toEqual(['runs', 'period=custom&since=2026-06-16&until=2026-06-16', false]);
  fireEvent.click(slot.getByRole('button', { name: /Back to statistics/ }));
  fireEvent.click(await slot.findByRole('button', { name: 'Show table' }));
  const rows = within(slot.getByRole('table', { name: 'Runs by day' })).getAllByRole('row');
  expect(rows).toHaveLength(31);
  expect([...rows[1]!.querySelectorAll('td')].map((cell) => cell.textContent)).toEqual(['Jun 17', '16', '0', '1']);
});
it('joins days into weeks in a narrow window', async () => {
  width = 200;
  const { slot } = await open({ runs: journal() });
  expect(await slot.findByText('Runs by day, one column is 7 days')).toBeTruthy();
});

it('lists every profile with its obstacle, sorts and searches', async () => {
  const { slot } = await open({ runs: journal(), subPath: 'stats/agents' });
  const names = async () => {
    const table = await slot.findByRole('table', { name: 'Agents' });
    return within(table).getAllByRole('row').slice(1).map((row) => row.querySelector('button')!.textContent);
  };
  expect(await names()).toEqual(['Coder', 'Old role', 'Tester', 'Writer']);
  const table = slot.getByRole('table', { name: 'Agents' });
  // Beside the zero in a wide table, under the name in a narrow one.
  for (const text of ['Never launched · Profile is off', 'Never launched · Can be launched now']) {
    const [narrow, wide] = within(table).getAllByText(text);
    expect(narrow!.className).toContain('@3xl:hidden');
    expect([wide!.tagName, wide!.getAttribute('colspan')]).toEqual(['TD', '5']);
  }
  expect(within(table).getByText('Only in history')).toBeTruthy();
  fireEvent.click(slot.getByRole('button', { name: 'Agent' }));
  expect(await names()).toEqual(['Coder', 'Old role', 'Tester', 'Writer']);
  fireEvent.click(slot.getByRole('button', { name: 'Agent' }));
  expect(await names()).toEqual(['Writer', 'Tester', 'Old role', 'Coder']);
  fireEvent.change(slot.getByRole('searchbox'), { target: { value: 'te' } });
  expect(await names()).toEqual(['Writer', 'Tester']);
  expect(slot.getByText(/Launches without a confirmed start, not counted as runs: 1/)).toBeTruthy();
});

const usage = (fresh: number, output: number, cache: number) => [
  {
    type: 'thread/tokenUsage/updated',
    data: { tokenUsage: { total: { totalTokens: fresh + cache, inputTokens: fresh + cache - output, cachedInputTokens: cache, outputTokens: output } } },
  },
];
it('reads the missing tokens only for the agents and says what they mean', async () => {
  const runs = [
    statRun({ workerId: 'one', tokens: { fresh: 100, output: 10, cache: 5000 } }),
    statRun({ workerId: 'two' }),
    statRun({ workerId: 'three' }),
    statRun({ workerId: 'four', outcome: 'running', finished: null }),
    statRun({ workerId: 'zero-several-turns' }),
    statRun({ workerId: 'zz-no-turns' }),
  ];
  const { slot, list } = await open({
    runs,
    events: async ({ threadId, types }) => {
      if (threadId === 'three') throw new Error('gone');
      if (types[0] === 'turn/completed')
        return Array.from({ length: threadId === 'two' ? 1 : threadId === 'zz-no-turns' ? 0 : 2 }, () => ({ type: 'turn/completed', data: {} }));
      return usage(300, 30, 9000);
    },
  });
  await slot.findByRole('button', { name: /^Runs ?6/ });
  const sections = slot.getByRole('group', { name: 'Sections' });
  fireEvent.click(within(sections).getByRole('button', { name: 'Projects' }));
  await slot.findByRole('table', { name: 'Agents by project' });
  expect(list).not.toHaveBeenCalled();
  fireEvent.click(within(sections).getByRole('button', { name: 'Agents' }));
  await waitFor(() => expect(slot.getByRole('table', { name: 'Agents' }).textContent).toContain('200*'));
  expect(list.mock.calls.map(([input]) => input).sort((a, b) => a.threadId.localeCompare(b.threadId))).toMatchObject([
    { threadId: 'three', types: ['turn/completed'], order: 'desc', limit: '2' },
    { threadId: 'two', types: ['turn/completed'] },
    { threadId: 'two', types: ['thread/tokenUsage/updated'], order: 'desc', limit: '1' },
    // The total of several turns may be incomplete, so it is not even read.
    { threadId: 'zero-several-turns', types: ['turn/completed'] },
    { threadId: 'zz-no-turns', types: ['turn/completed'] },
  ]);
  expect(slot.getByText('without repeated reading of the cache')).toBeTruthy();
  fireEvent.click(slot.getByRole('button', { name: 'Coder' }));
  await slot.findByRole('heading', { name: 'Coder' });
  expect(slot.getByText(/^The cache is what the model has already read/).textContent).toContain('Data for 2 of 6.');
  expect(slot.getByText('Repeated reading of the cache').closest('div')!.textContent).toContain('14K');
  expect(list).toHaveBeenCalledTimes(5);
});

it('shows the card of an agent from its address and opens the profile editor', async () => {
  const get = vi.fn(() => {
    throw new Error('stop here');
  });
  const { slot, places } = await open({
    runs: [
      ...journal(),
      statRun({ outcome: 'failed', reason: 'worker_turn_changed', answer: null }),
      statRun({ answer: 'rejected', reason: 'worker_model_mismatch' }),
      statRun({ answer: 'unread', fallback: true }),
    ],
    subPath: 'stats/agent/coder',
    search: '?period=7',
    rpc: { 'profiles.get': get },
  });
  expect((await slot.findByRole('heading', { level: 2 })).textContent).toBe('Coder');
  expect(slot.getByText(/^Why not finished/).textContent).toBe(
    'Why not finished. The Worker started another turn: 1. Reason not recorded: 1.',
  );
  expect(slot.getByText(/^Why rejected/).textContent).toBe('Why rejected. The Worker ran on another model: 1.');
  expect(slot.getByText('On the fallback model: 1')).toBeTruthy();
  expect(slot.getByText(/^An unread answer is usual/)).toBeTruthy();
  fireEvent.click(slot.getByRole('button', { name: 'Shop: 28, 100 %' }));
  await slot.findByText('Runs found: 28');
  expect(places().at(-1)).toEqual(['runs', 'period=7&project=shop&profile=coder', false]);
  fireEvent.click(slot.getByRole('button', { name: /Back to statistics/ }));
  fireEvent.click(await slot.findByRole('button', { name: 'Open profile' }));
  await waitFor(() => expect(get).toHaveBeenCalledWith({ profileId: 'coder' }));
});

it('counts a cell of the matrix as the runs it opens', async () => {
  const { slot } = await open({ runs: journal(), subPath: 'stats/projects' });
  const table = await slot.findByRole('table', { name: 'Agents by project' });
  expect((within(table).getByRole('button', { name: 'Coder, Site: 0. Not connected to the project' }) as HTMLButtonElement).disabled).toBe(true);
  expect(within(table).queryByText('Writer')).toBeNull();
  fireEvent.click(slot.getByRole('button', { name: 'Share in the project' }));
  fireEvent.click(within(table).getByRole('button', { name: 'Coder, Shop: 100 %' }));
  await slot.findByText('Runs found: 25');
});

it('keeps the previous numbers when an update fails', async () => {
  let fail = false;
  const runs = journal();
  const { slot } = await open({
    runs,
    rpc: {
      'stats.runs': () => {
        if (fail) throw new Error('busy');
        return { runs, truncated: true };
      },
    },
  });
  await slot.findByRole('button', { name: /^Runs ?26/ });
  expect(slot.getByText(/Only the latest runs are read: 28/)).toBeTruthy();
  fail = true;
  fireEvent.click(slot.getByRole('button', { name: 'Refresh' }));
  expect((await slot.findByRole('alert')).textContent).toContain('The previous numbers are shown.');
  expect(slot.getByRole('button', { name: /^Runs ?26/ })).toBeTruthy();
  fail = false;
  fireEvent.click(slot.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(slot.queryByRole('alert')).toBeNull());
});
it('works without the catalogue and with an empty journal', async () => {
  const broken = await open({
    runs: journal(),
    subPath: 'stats/agents',
    rpc: {
      'stats.catalogue': () => {
        throw new Error('offline');
      },
    },
  });
  const table = await broken.slot.findByRole('table', { name: 'Agents' });
  expect(within(table).getByRole('button', { name: 'Old role' })).toBeTruthy();
  expect(broken.slot.getByText(/Availability could not be read\./)).toBeTruthy();
  cleanup();
  const { slot } = await open();
  expect((await slot.findByText('No runs for these conditions.')).tagName).toBe('P');
  expect(slot.getByText('No data')).toBeTruthy();
  expect(slot.container.textContent).not.toMatch(/NaN|undefined|null|Infinity/);
});

it('shows no English words in the Russian interface', async () => {
  for (const subPath of ['stats', 'stats/agents', 'stats/agent/coder', 'stats/projects', 'runs']) {
    const { slot } = await open({ runs: journal(), subPath, search: subPath === 'runs' ? '?period=30' : '', language: 'ru' });
    await slot.findByRole('group', { name: 'Фильтры' });
    await waitFor(() => expect(slot.queryByText('Загрузка…')).toBeNull());
    const shown = slot.container.textContent!.replace(/Coder|Tester|Writer|Old role|Shop|Site|gpt|Router|Chat/g, ' ');
    expect(shown.match(/[A-Za-z]{3,}/g), subPath).toBeNull();
    cleanup();
  }
});
it('has a Russian text for every named value', () => {
  const texts = [
    ...Object.values(periodTexts),
    ...Object.values(outcomeTexts),
    ...Object.values(answerTexts),
    ...([null, undefined, 'profile_off', 'model_not_configured', 'not_assigned', 'project_closed', 'projects_closed', 'unavailable'] as const).map(
      (access) => accessText(access),
    ),
    accessText(null, true),
  ];
  const Probe = () => {
    const t = useTranslate();
    return (
      <ul>
        {texts.map((text, index) => (
          <li key={index}>{t(text)}</li>
        ))}
      </ul>
    );
  };
  const shown = [...renderSlot({ component: Probe } as any, {}, { settings: { language: 'ru' } }).container.querySelectorAll('li')];
  expect(shown.map((item) => item.textContent!).filter((text) => !/[а-я]/.test(text))).toEqual([]);
});
it('opens the statistics of one profile from the profile list', async () => {
  const { slot, places } = await open({
    runs: journal(),
    subPath: '',
    rpc: {
      'profiles.list': () => ({
        items: [{ profileId: 'coder', name: 'Coder', revision: 1, valid: true, enabled: true, diagnostic: null, selection: null, projectScope: { mode: 'all', count: 0 } }],
        nextCursor: null,
      }),
    },
  });
  fireEvent.click(await slot.findByRole('button', { name: 'Actions Coder' }));
  fireEvent.click(slot.getByRole('menuitem', { name: 'Statistics Coder' }));
  expect((await slot.findByRole('heading', { level: 2 })).textContent).toBe('Coder');
  expect(places()).toEqual([['stats/agent/coder', '', false]]);
});
