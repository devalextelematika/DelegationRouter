// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { experimental_useAppPanel } from '@get-bb/plugin-sdk/app';
import { renderSlot, type RenderSlotOptions } from '@get-bb/plugin-sdk/testing/app';
import { activityRun, at, launch, liveThread, threadEvents, turn } from './activity-fixture.js';
import { ActivityPage, ActivityTab, ActivityViewer } from './activity-map.js';
import { ACTIVITY_TAB, ActivityRow, setViewerReady } from './activity-row.js';
import type { ActivityRun, ActivityViewProps } from './activity-types.js';

const view = vi.hoisted(() => ({ props: undefined as unknown }));
vi.mock('./activity-view.js', () => ({
  ActivityView: (props: unknown) => {
    view.props = props;
    return 'the map';
  },
}));
const shown = () => view.props as ActivityViewProps;

afterEach(() => {
  cleanup();
  setViewerReady(false);
  view.props = undefined;
});

const runs: Record<string, ActivityRun[]> = {
  first: [activityRun('a', { createdAt: at(-9) }), activityRun('b', { createdAt: at(-9) })],
  second: [activityRun('c', { createdAt: at(-9) })],
  'with space': [activityRun('d', { createdAt: at(-9) })],
  empty: [],
};
const list = vi.fn(async ({ threadId }: { threadId: string }) =>
  threadEvents(threadId, threadId.startsWith('worker-') ? [launch(-9), ...turn('t', -8, -5)] : []),
);
const thread = (id: string) => ({ status: 'ready', thread: { id, projectId: 'project' } });

const options = (patch: Partial<RenderSlotOptions> = {}) =>
  ({
    settings: { activityMap: true },
    rpc: {
      'activity.runs': ({ managerId }: { managerId: string }) => ({
        runs: runs[managerId],
        truncated: false,
      }),
    },
    threads: Object.fromEntries(Object.keys(runs).map((id) => [id, thread(id)])),
    sdk: { threads: { events: { list } }, subscribe: () => () => {} },
    ...patch,
  }) as unknown as RenderSlotOptions;

function Open({ runId }: { runId: string }) {
  const panel = experimental_useAppPanel();
  const open = () => panel.openTab({ tab: ACTIVITY_TAB, target: { runId } });
  return <button onClick={open}>open {runId}</button>;
}
function Tab({ threadId }: { threadId: string }) {
  return (
    <>
      <ActivityTab threadId={threadId} environment={null} />
      <Open runId="a" />
      <Open runId="b" />
    </>
  );
}
const renderTab = (threadId = 'first', patch?: Partial<RenderSlotOptions>) =>
  renderSlot(
    { component: Tab },
    { threadId },
    options({ experimental_panel: { openTab: () => true }, ...patch }),
  );
const renderPage = (subPath: string, patch?: Partial<RenderSlotOptions>) =>
  renderSlot({ component: ActivityPage }, { subPath }, options(patch));
const ready = () => waitFor(() => expect(shown()?.status).toBe('ready'));
const lanes = () => shown().present.lanes.map(({ run }) => run.id);

it('passes the map to the view and leads to the chats and the page', async () => {
  const slot = renderTab();
  await ready();
  expect(lanes()).toEqual(['a', 'b']);
  expect(shown()).toMatchObject({ layout: 'panel', moment: null, selected: null });
  expect(shown()).toMatchObject({ connected: true, incomplete: false, truncated: false });
  shown().onOpenThread('worker-a');
  shown().onOpenPage!();
  expect(slot.inspection.navigateCalls).toEqual([
    { method: 'toThread', threadId: 'worker-a', options: { split: true } },
    { method: 'toPluginPanel', path: 'activity', options: { subPath: 'first' } },
  ]);
});

it('keeps the chosen moment and agent until a name is opened from the row', async () => {
  const slot = renderTab();
  await ready();
  act(() => shown().onMoment(at(-6)));
  act(() => shown().onSelect('b'));
  expect(shown()).toMatchObject({ moment: at(-6), selected: 'b', map: { at: at(-6), live: false } });
  expect(shown().present.live).toBe(true);

  fireEvent.click(slot.getByText('open a'));
  expect(shown()).toMatchObject({ moment: null, selected: 'a', map: { live: true } });
  act(() => shown().onSelect('b'));
  expect(shown().selected).toBe('b');
  fireEvent.click(slot.getByText('open a'));
  expect(shown().selected).toBe('a');
});

it('opens the page with the agent from its address', async () => {
  renderSlot({ component: ActivityPage }, { subPath: 'first', experimental_search: '?run=b' }, options());
  await ready();
  expect(shown().selected).toBe('b');
  act(() => shown().onSelect('a'));
  expect(shown().selected).toBe('a');
});

const source = (threadId: string | null) => ({
  kind: 'thread-storage' as const,
  threadId,
  environmentId: null,
  projectId: null,
});
const renderViewer = (threadId: string | null, patch?: Partial<RenderSlotOptions>) =>
  renderSlot({ component: ActivityViewer }, { source: source(threadId) }, options(patch));

it('shows the map of the chat in the viewer and follows the names of the row', async () => {
  setViewerReady(true);
  const Both = () => (
    <>
      <ActivityRow threadId="first" projectId="project" environment={null} />
      <ActivityViewer source={source('first')} />
    </>
  );
  const live = ['a', 'b'].map((id) => ({
    ...liveThread(`worker-${id}`),
    parentThreadId: 'first',
    originPluginId: 'delegation-router',
  }));
  const slot = renderSlot(
    { component: Both },
    {},
    options({ openFilePreview: () => true, sidebarThreads: { threads: live } } as unknown as Partial<RenderSlotOptions>),
  );
  await ready();
  expect(lanes()).toEqual(['a', 'b']);
  expect(shown()).toMatchObject({ layout: 'panel', selected: null });
  fireEvent.click(await slot.findByRole('button', { name: 'b' }));
  expect(shown().selected).toBe('b');
  act(() => shown().onSelect('a'));
  act(() => shown().onMoment(at(-6)));
  fireEvent.click(slot.getByRole('button', { name: 'b' }));
  expect(shown()).toMatchObject({ selected: 'b', moment: null });
  shown().onOpenPage!();
  expect(slot.inspection.navigateCalls.at(-1)).toEqual({
    method: 'toPluginPanel',
    path: 'activity',
    options: { subPath: 'first' },
  });
});

it('reads nothing in a hidden viewer, with the map turned off or without a chat', async () => {
  const hidden = renderViewer('second', { tabVisible: false });
  const off = renderViewer('second', { settings: { activityMap: false } });
  const none = renderViewer(null);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  for (const slot of [hidden, off, none]) expect(slot.inspection.rpcCalls).toEqual([]);
  expect(off.getByText('The map is turned off in settings.')).toBeTruthy();
  expect(none.getByText('No agents were started in this chat.')).toBeTruthy();
});

it('forgets the moment and the agent of another chat', async () => {
  const slot = renderTab();
  await ready();
  act(() => shown().onMoment(at(-6)));
  act(() => shown().onSelect('b'));
  view.props = undefined;
  slot.lifecycle.rerender(<Tab threadId="second" />);
  await ready();
  expect(lanes()).toEqual(['c']);
  expect(shown()).toMatchObject({ moment: null, selected: null });
});

it('reads nothing in a hidden tab or with the map turned off', async () => {
  list.mockClear();
  const hidden = renderTab('first', { tabVisible: false });
  const off = renderTab('first', { settings: { activityMap: false } });
  const page = renderPage('first', { settings: { activityMap: false } });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  for (const slot of [hidden, off, page]) {
    expect(slot.inspection.rpcCalls).toEqual([]);
    expect(slot.inspection.sdkCalls).toEqual([]);
  }
  expect(page.getByText('The map is turned off in settings.')).toBeTruthy();
  expect(off.container.textContent).toBe('open aopen b');
});

it('says nothing about the setting before it is loaded', () => {
  const slot = renderPage('first', { settings: undefined });
  expect(slot.queryByText(/map/)).toBeNull();
});

it('opens the page by its address and leads back to the chat', async () => {
  const slot = renderPage('with%20space');
  await ready();
  expect(lanes()).toEqual(['d']);
  expect(shown().layout).toBe('page');
  expect(shown().onOpenPage).toBeUndefined();
  act(() => shown().onMoment(at(-6)));
  act(() => shown().onSelect('d'));
  expect(shown()).toMatchObject({ moment: at(-6), selected: 'd' });
  fireEvent.click(slot.getByRole('button', { name: /Back to the chat/ }));
  expect(slot.inspection.navigateCalls).toEqual([{ method: 'toThread', threadId: 'with space' }]);
});

it.each(['', 'unknown', 'empty', '%E0%A4%A'])('says that the address %j has no agents', async (subPath) => {
  const slot = renderPage(subPath);
  expect(await slot.findByText('No agents were started in this chat.')).toBeTruthy();
  expect(slot.inspection.sdkCalls).toEqual([]);
});

it('reports a chat that cannot be read', () => {
  renderPage('first', { threads: { first: { status: 'error', thread: null } } });
  expect(shown().status).toBe('error');
});
