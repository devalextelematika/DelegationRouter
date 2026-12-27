// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import type { PluginComposerScope } from '@get-bb/plugin-sdk/app';
import { loadPluginApp, renderSlot, type RenderSlotOptions } from '@get-bb/plugin-sdk/testing/app';
import { activityRun, liveThread } from './activity-fixture.js';
import { ActivityBanner, ActivityRow, runOf, setViewerReady } from './activity-row.js';
import { registerActivity } from './activity-slots.js';
import type { ActivityRun, LiveThread } from './activity-types.js';

afterEach(() => {
  cleanup();
  setViewerReady(false);
  vi.restoreAllMocks();
});

type Setup = { runs?: ActivityRun[]; live?: LiveThread[]; options?: Partial<RenderSlotOptions> };

const workers = (live: LiveThread[]) =>
  live.map((thread) => ({
    ...thread,
    experimental_statusChangedAt: thread.statusChangedAt,
    parentThreadId: 'manager',
    originPluginId: 'delegation-router',
  }));

function renderRow({ runs = [], live = [], options }: Setup) {
  return renderSlot(
    { component: ActivityRow },
    { threadId: 'manager', projectId: 'project', environment: null },
    {
      settings: { activityMap: true },
      rpc: { 'activity.runs': () => ({ runs, truncated: false }) },
      sidebarThreads: { threads: workers(live) },
      ...options,
    } as RenderSlotOptions,
  );
}
const run = (name: string, patch: Partial<ActivityRun> = {}) => activityRun(name, patch);
const agents = async (slot: ReturnType<typeof renderRow>) =>
  within(await slot.findByRole('region', { name: 'Agents' }));

it('counts only working agents and lists the others with their state', async () => {
  const slot = renderRow({
    runs: ['Tester', 'Builder', 'Asking', 'Lost', 'New', 'Ready'].map((name) => run(name)),
    live: [
      liveThread('worker-Tester'),
      liveThread('worker-Builder', { status: 'stopping' }),
      liveThread('worker-Asking', { hasPendingInteraction: true }),
      liveThread('worker-Lost', { runtimeStatus: 'waiting-for-host' }),
      liveThread('worker-New', { status: 'starting' }),
      liveThread('worker-Ready', { status: 'idle' }),
    ],
  });
  const row = await agents(slot);
  expect(row.getByText('Working: 2')).toBeTruthy();
  expect(row.getAllByRole('button').map((button) => button.textContent)).toEqual([
    'Tester',
    'Builder',
    'Askingwaiting for permission or an answer',
    'Lostno connection',
    'Newstarting',
    'Agent map',
  ]);
  expect(slot.queryByText('Ready')).toBeNull();
  expect(slot.inspection.sdkCalls).toEqual([]);
});

it('shows a few names of many agents and the number of the rest', async () => {
  const names = Array.from({ length: 14 }, (_, index) => `Agent ${index + 1}`);
  const row = await agents(
    renderRow({
      runs: names.map((name) => run(name)),
      live: names.map((name) => liveThread(`worker-${name}`)),
    }),
  );
  expect(row.getByText('Working: 14')).toBeTruthy();
  expect(row.getAllByRole('button')).toHaveLength(5);
  expect(row.getByText('+10').title).toContain('Agent 14');
});

const recorded = (status: string, resultState = 'valid') => ({
  executionState: 'finished',
  resultState,
  outcome: { status, seq: 9, at: 1000 },
});

it('says that all agents have finished and names failures, also by the Router record', async () => {
  const row = await agents(
    renderRow({
      runs: [
        run('Live'),
        run('Archived', recorded('completed')),
        run('Refused', { workerId: null, executionState: 'not_started' }),
        run('Broken', recorded('failed', 'error')),
        run('Crashed'),
        run('Stopped', recorded('interrupted', 'pending')),
        run('Empty', recorded('completed', 'error')),
        // It worked again on another model, the record did not change.
        run('Repeated', recorded('failed', 'error')),
      ],
      live: [
        liveThread('worker-Live', { status: 'idle' }),
        liveThread('worker-Crashed', { status: 'error' }),
        liveThread('worker-Stopped', { status: 'idle', statusChangedAt: 1000 }),
        liveThread('worker-Empty', { status: 'idle', statusChangedAt: 1000 }),
        liveThread('worker-Repeated', { status: 'idle', statusChangedAt: 2000 }),
      ],
    }),
  );
  expect(row.getByText('All agents have finished').textContent).toBe('All agents have finished· 8');
  expect(row.queryByText(/Working/)).toBeNull();
  expect(row.getAllByRole('button').map((button) => button.textContent)).toEqual([
    'Refusednot started',
    'Brokenerror',
    'Crashederror',
    'Stoppedstopped',
    'Agent map',
  ]);
});

it('does not call unconfirmed work finished', async () => {
  const row = await agents(renderRow({ runs: [run('Gone', { executionState: 'unknown' })] }));
  expect(row.getByText('No agents are working')).toBeTruthy();
});

it('shows unfinished agents as lost while BB is not connected', async () => {
  const slot = renderRow({
    runs: [run('Tester'), run('Ready')],
    live: [liveThread('worker-Tester'), liveThread('worker-Ready', { status: 'idle' })],
  });
  await agents(slot);
  await slot.behavior.setRealtimeConnectionState('reconnecting');
  const row = await agents(slot);
  expect(row.getByText('Working: 0')).toBeTruthy();
  expect(row.getAllByRole('button').map((button) => button.textContent)).toEqual([
    'Testerno connection',
    'Agent map',
  ]);
});

it.each([
  ['the map is turned off', { settings: { activityMap: false } }, 0],
  ['the settings are not loaded', { settings: undefined }, 0],
  ['the thread list is loading', { sidebarThreads: { status: 'loading' } }, 0],
  ['the chat has no runs', { rpc: { 'activity.runs': () => ({ runs: [], truncated: false }) } }, 1],
  [
    'the runs cannot be read',
    {
      rpc: {
        'activity.runs': () => {
          throw new Error('no answer');
        },
      },
    },
    1,
  ],
])('takes no space when %s', async (_name, options, calls) => {
  const slot = renderRow({ runs: [run('Tester')], options: options as Partial<RenderSlotOptions> });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(slot.container.textContent).toBe('');
  expect(slot.inspection.rpcCalls).toHaveLength(calls);
  expect(slot.inspection.sdkCalls).toEqual([]);
});

it('opens the tab, selects the clicked agent and falls back to the page', async () => {
  const setup = { runs: [run('Tester')], live: [liveThread('worker-Tester')] };
  const accepted = { openTab: () => true, toggleTab: () => true };
  const slot = renderRow({ ...setup, options: { experimental_panel: accepted } });
  fireEvent.click(await slot.findByRole('button', { name: 'Tester' }));
  fireEvent.click(slot.getByRole('button', { name: 'Agent map' }));
  const tab = { id: 'activity', context: { kind: 'thread' }, availability: 'fixed' };
  expect(slot.inspection.experimental_panelCalls).toMatchObject([
    { method: 'openTab', options: { tab, target: { runId: 'Tester' } } },
    { method: 'toggleTab', options: { tab } },
  ]);
  expect(slot.inspection.navigateCalls).toEqual([]);
  cleanup();

  const declined = renderRow(setup);
  fireEvent.click(await declined.findByRole('button', { name: 'Tester' }));
  fireEvent.click(declined.getByRole('button', { name: 'Agent map' }));
  const page = { method: 'toPluginPanel', path: 'activity', options: { subPath: 'manager' } };
  expect(declined.inspection.navigateCalls).toEqual([
    { ...page, options: { subPath: 'manager', experimental_search: 'run=Tester' } },
    page,
  ]);
  expect([runOf('?run=Tester'), runOf('run=a%20b'), runOf(''), runOf()]).toEqual(['Tester', 'a b', null, null]);
});

const viewerCall = {
  method: 'experimental_openFilePreview',
  options: {
    target: { kind: 'thread-storage', threadId: 'manager', path: 'Agent map' },
    location: null,
    opener: 'activity',
  },
};
const viewerTab = (threadId: string, pluginTab = 'file-opener:activity') => ({
  key: 'map',
  title: 'Agent map',
  status: null,
  closable: true,
  detail: {
    kind: 'plugin' as const,
    pluginId: 'delegation-router',
    tab: { id: pluginTab, context: { kind: 'nav-panel' as const, panelId: 'dashboard' }, availability: 'action' as const },
    params: { path: 'Agent map', source: { kind: 'thread-storage', threadId } },
  },
});
const renderOnOtherPage = (options: Partial<RenderSlotOptions> = {}) => {
  setViewerReady(true);
  return renderRow({
    runs: [run('Tester')],
    live: [liveThread('worker-Tester')],
    options: { openFilePreview: () => true, ...options },
  });
};

it('opens the map in the side panel of a page of another plugin', async () => {
  const slot = renderOnOtherPage();
  fireEvent.click(await slot.findByRole('button', { name: 'Tester' }));
  fireEvent.click(slot.getByRole('button', { name: 'Agent map' }));
  expect(slot.inspection.navigateCalls).toEqual([viewerCall, viewerCall]);
});

it('opens the page when BB declines the viewer too', async () => {
  const slot = renderOnOtherPage({ openFilePreview: () => false });
  fireEvent.click(await slot.findByRole('button', { name: 'Agent map' }));
  expect(slot.inspection.navigateCalls.map(({ method }) => method)).toEqual([
    'experimental_openFilePreview',
    'toPluginPanel',
  ]);
});

it.each([
  ['closes the panel that shows this map', true, viewerTab('manager'), true],
  ['opens the map over the map of another chat', true, viewerTab('other'), false],
  ['opens the map over another viewer', true, viewerTab('manager', 'file-opener:notes'), false],
  ['opens the map in a closed panel', false, viewerTab('manager'), false],
])('%s', async (_name, open, tab, closes) => {
  const close = vi.fn(() => true);
  const panelTabs = { open, selectedKey: 'map', tabs: [tab] };
  const slot = renderOnOtherPage({
    experimental_panel: { close, getTabs: () => panelTabs },
    experimental_panelTabs: panelTabs,
  });
  fireEvent.click(await slot.findByRole('button', { name: 'Agent map' }));
  expect(close).toHaveBeenCalledTimes(closes ? 1 : 0);
  expect(slot.inspection.navigateCalls).toEqual(closes ? [] : [viewerCall]);
});

const threadScope = { kind: 'thread', threadId: 'manager', projectId: 'project', environmentId: null } as const;
const renderBanner = (
  component: () => ReactNode,
  scope: PluginComposerScope = threadScope,
  activityMap = true,
) =>
  renderSlot({ component }, {}, {
    settings: { activityMap },
    composer: { scope },
    rpc: { 'activity.runs': () => ({ runs: [run('Tester')], truncated: false }) },
    sidebarThreads: { threads: workers([liveThread('worker-Tester')]) },
  } as unknown as RenderSlotOptions);

it('shows the row above the message box of a chat without a header', async () => {
  const slot = renderBanner(ActivityBanner);
  fireEvent.click(await slot.findByRole('button', { name: 'Tester' }));
  expect(slot.inspection.navigateCalls).toMatchObject([
    { method: 'toPluginPanel', options: { subPath: 'manager', experimental_search: 'run=Tester' } },
  ]);
  expect(slot.inspection.rpcCalls).toHaveLength(1);
});

it('does not repeat the row while the header of the same chat shows it', async () => {
  let toggle = (_shown: boolean) => {};
  let threadId = 'manager';
  const Chat = () => {
    const [header, setHeader] = useState(true);
    toggle = setHeader;
    return (
      <>
        <ActivityBanner />
        {header && <ActivityRow threadId={threadId} projectId="project" environment={null} />}
      </>
    );
  };
  const slot = renderBanner(Chat);
  await agents(slot);
  expect(slot.getAllByRole('region', { name: 'Agents' })).toHaveLength(1);
  expect(slot.container.querySelector('.border-b')).toBeTruthy();
  act(() => toggle(false));
  await agents(slot);
  expect(slot.container.querySelector('.border-b')).toBeNull();
  cleanup();

  // The header of another chat does not hide it.
  threadId = 'other';
  const both = renderBanner(Chat);
  await waitFor(() => expect(both.getAllByRole('region', { name: 'Agents' })).toHaveLength(2));
});

it.each([
  ['the map is off', threadScope, false],
  ['the chat is new', { kind: 'new-thread', projectId: 'project' }, true],
  ['a queued message is edited', { ...threadScope, kind: 'queued-message', queuedMessageId: 'q' }, true],
])('adds nothing above the message box when %s', async (_name, scope, activityMap) => {
  const slot = renderBanner(ActivityBanner, scope as PluginComposerScope, activityMap);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(slot.container.textContent).toBe('');
  expect(slot.inspection.rpcCalls).toEqual([]);
});

it('gives white names on the blue pill enough contrast', async () => {
  const slot = renderRow({ runs: [run('Tester')], live: [liveThread('worker-Tester')] });
  const color = (await slot.findByRole('button', { name: 'Tester' })).className.match(/bg-\[#(\w{6})\]/)![1];
  const [r, g, b] = color.match(/../g)!.map((part) => {
    const value = parseInt(part, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  expect(1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)).toBeGreaterThan(4.5);
});

it('registers the row, the fixed tab and the hidden page after the former places', async () => {
  const app = await loadPluginApp(() => import('./app.js'));
  expect(app.settingsSections.map(({ id }) => id)).toEqual(['worker-model']);
  expect(app.pendingInteractions.map(({ id }) => id)).toEqual(['research-consent']);
  expect(app.threadHeaderRows).toMatchObject([{ id: 'activity' }]);
  expect(app.composerCustomizations).toMatchObject([
    { id: 'activity', scopes: ['thread'], banners: [{ id: 'activity', chrome: 'bare' }] },
  ]);
  expect(app.navPanels[1].experimental_headerTitle).toBeTypeOf('function');
  expect(app.tabs).toMatchObject([
    { id: 'activity', title: 'Agents', context: { kind: 'thread' }, availability: 'fixed' },
  ]);
  expect(app.fileOpeners).toMatchObject([{ id: 'activity', title: 'Agent map', extensions: [] }]);
  const { validate } = app.tabs[0].experimental_target!;
  expect([{ runId: 'r' }, { runId: 1 }, null, 'r', []].map((value) => validate(value))).toEqual([
    true,
    false,
    false,
    false,
    false,
  ]);
  expect(app.navPanels.map(({ id }) => id)).toEqual(['profiles', 'activity']);
  expect(app.navPanels[1]).toMatchObject({
    path: 'activity',
    title: 'Agent activity map',
    experimental_hideFromNavigation: true,
  });
});

it('shows the switch of the map in the BB settings section', async () => {
  const app = await loadPluginApp(() => import('./app.js'));
  const slot = renderSlot(app.settingsSections[0], {}, { settings: { enabled: true, activityMap: true } });
  expect(slot.getAllByRole('switch')).toHaveLength(2);
  expect(slot.getByRole('switch', { name: 'Agent activity map' }).getAttribute('aria-checked')).toBe('true');
});

it('shows the tab only for an enabled map and a chat with runs', async () => {
  const app = await loadPluginApp(() => import('./app.js'));
  const tab = app.tabs[0];
  const useVisible = tab.useVisible as (props: object) => boolean;
  const Probe = () => <p>{useVisible({ threadId: 'manager', environment: null }) ? 'shown' : 'hidden'}</p>;
  const visible = (runs: ActivityRun[], activityMap = true) =>
    renderSlot(
      { component: Probe },
      {},
      {
        settings: { activityMap },
        rpc: { 'activity.runs': () => ({ runs, truncated: false }) },
        threads: { manager: { status: 'ready', thread: { id: 'manager', projectId: 'project' } } },
      } as unknown as RenderSlotOptions,
    );
  await visible([run('Tester')]).findByText('shown');
  cleanup();
  const empty = visible([]);
  await waitFor(() => expect(empty.inspection.rpcCalls).toHaveLength(1));
  expect(empty.queryByText('hidden')).toBeTruthy();
  cleanup();
  const off = visible([run('Tester')], false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(off.queryByText('hidden')).toBeTruthy();
  expect(off.inspection.rpcCalls).toEqual([]);
});

type Builder = Parameters<typeof registerActivity>[0];

it('keeps the former places when BB has no experimental ones', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { default: plugin } = await import('./app.js');
  const slots = { settingsSection: vi.fn(), pendingInteraction: vi.fn(), navPanel: vi.fn() };
  plugin.setup({ slots } as unknown as Builder);
  expect(slots.settingsSection).toHaveBeenCalledOnce();
  expect(slots.pendingInteraction).toHaveBeenCalledOnce();
  expect(slots.navPanel.mock.calls.map(([{ id }]) => id)).toEqual(['profiles', 'activity']);
  expect(warn).toHaveBeenCalledTimes(4);
});

it('skips only the place that throws', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const slots = {
    experimental_threadHeaderRow: vi.fn(() => {
      throw new Error('changed');
    }),
    experimental_tab: vi.fn(),
    fileOpener: vi.fn(),
    navPanel: vi.fn(),
  };
  const composer = { customize: vi.fn() };
  registerActivity({ slots, composer } as unknown as Builder);
  expect(composer.customize).toHaveBeenCalledOnce();
  expect(slots.experimental_tab).toHaveBeenCalledOnce();
  expect(slots.navPanel).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledOnce();
});

it('registers only the row when BB cannot load parts of a plugin', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.resetModules();
  vi.doMock('@get-bb/plugin-sdk/app', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    experimental_lazy: undefined,
  }));
  const { registerActivity: register } = await import('./activity-slots.js');
  const slots = { experimental_threadHeaderRow: vi.fn(), experimental_tab: vi.fn(), navPanel: vi.fn() };
  register({ slots } as unknown as Builder);
  expect(slots.experimental_threadHeaderRow).toHaveBeenCalledOnce();
  expect(slots.experimental_tab).not.toHaveBeenCalled();
  expect(slots.navPanel).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(4);
  vi.doUnmock('@get-bb/plugin-sdk/app');
});
