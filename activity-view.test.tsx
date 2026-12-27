// @vitest-environment jsdom
import { act, cleanup, fireEvent } from '@testing-library/react';
import { definePluginApp } from '@get-bb/plugin-sdk/app';
import { loadPluginApp, renderSlot } from '@get-bb/plugin-sdk/testing/app';
import { readFileSync } from 'node:fs';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LIST_TITLES, readAnswer, REASON_TEXT, STATE_TEXT, WAIT_TEXT } from './activity-card.js';
import {
  activityRun,
  at,
  interrupt,
  launch,
  liveThread,
  longWork,
  managerMessage,
  repeatedRuns,
  threadEvents,
  turn,
  twoWorking,
  wait,
} from './activity-fixture.js';
import { ACTIVITY_COLORS } from './activity-icons.js';
import { buildMap } from './activity-model.js';
import { laneTracks, LINE, mapRows, type Row } from './activity-layout.js';
import { boundaries, mapScale } from './activity-plot.js';
import type { ActivityInput, ActivityViewProps } from './activity-types.js';
import { ActivityView } from './activity-view.js';
import { useTranslate } from './language.js';

const LABEL = 160;
const EDGE = 8;
let width = 440;
let resize: () => void;
const scrolled = vi.fn();

beforeEach(() => {
  width = 440;
  const measures = new Set<() => void>();
  resize = () => measures.forEach((measure) => measure());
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
  // This jsdom has no pointer events.
  vi.stubGlobal('PointerEvent', window.PointerEvent ?? window.MouseEvent);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30);
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this.getAttribute('data-run'));
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  scrolled.mockReset();
});

type Options = Partial<Omit<ActivityViewProps, 'map' | 'present'>> & { language?: 'ru' | 'en' };

/** Renders the view with a parent that keeps the moment and the selected agent, as the map does. */
async function show(input: ActivityInput, { language = 'en', ...options }: Options = {}) {
  const calls = { onMoment: vi.fn(), onRetry: vi.fn(), onOpenThread: vi.fn(), onOpenPage: vi.fn() };
  let update: (next: ActivityInput) => void, open: (runId: string) => void;
  function Host() {
    const [shown, setShown] = useState(input);
    const [moment, setMoment] = useState(options.moment ?? null);
    const [selected, setSelected] = useState(options.selected ?? null);
    const [request, setRequest] = useState(0);
    update = setShown;
    open = (runId) => {
      setSelected(runId);
      setRequest(request + 1);
    };
    const present = buildMap(shown);
    return (
      <ActivityView
        layout="panel"
        status="ready"
        connected
        incomplete={false}
        truncated={false}
        {...calls}
        {...options}
        present={present}
        map={moment === null ? present : buildMap(shown, moment)}
        moment={moment}
        onMoment={(value) => {
          calls.onMoment(value);
          setMoment(value);
        }}
        selected={selected}
        request={request}
        onSelect={setSelected}
      />
    );
  }
  const app = await loadPluginApp(
    definePluginApp((builder) => {
      builder.slots.navPanel({ id: 'map', title: 'Map', icon: 'GitBranch', path: 'map', component: Host });
    }),
  );
  const ui = renderSlot(app.navPanels[0], { subPath: '' }, { settings: { language } });
  const all = (selector: string) => [...ui.container.querySelectorAll<HTMLElement>(selector)];
  return {
    ...ui,
    ...calls,
    all,
    text: () => ui.container.textContent!,
    lane: (id: string) => ui.container.querySelector<HTMLElement>(`button[data-run="${id}"]`)!,
    tracks: (id: string) => all(`g[data-lane="${id}"] [data-track]`).map((node) => node.dataset.track),
    states: () =>
      Object.fromEntries(all('button[data-run]').map((node) => [node.dataset.run, node.dataset.state])),
    plot: () => ui.getByRole('slider'),
    card: () => Object.fromEntries(all('dt').map((node) => [node.textContent, node.nextSibling!.textContent])),
    update: (next: ActivityInput) => act(() => update(next)),
    /** A click on the name in the row under the chat header. */
    open: (runId: string) => act(() => open(runId)),
  };
}

/** Enlarges the second half of the work, then moves the window to its end. */
function enlarge(ui: Awaited<ReturnType<typeof show>>) {
  const strip = ui.getByRole('group', { name: /^Shown part of the work/ });
  fireEvent.keyDown(strip, { key: '+' });
  fireEvent.keyDown(strip, { key: 'ArrowRight' });
  fireEvent.keyDown(strip, { key: 'ArrowRight' });
  return strip;
}

/** One finished run; events and the record can be replaced. */
function single(patch: Parameters<typeof activityRun>[1] = {}, drafts = [launch(0), ...turn('t', 1, 4)]) {
  const input: ActivityInput = {
    managerId: 'manager',
    runs: [activityRun('a', { name: 'Reviewer', executionState: 'finished', resultState: 'valid', ...patch })],
    events: { 'worker-a': threadEvents('worker-a', drafts) },
    live: { 'worker-a': liveThread('worker-a', { status: 'idle' }) },
    connected: true,
    silences: {},
    toolDeliveries: {},
    now: at(10),
  };
  return input;
}

it('shows two working agents, their models and only their current stretches in blue', async () => {
  const ui = await show(twoWorking(), { selected: 't' });
  expect(ui.text()).toContain('Now, 16:30 · Working: 2 · Runs: 4');
  expect(ui.states()).toEqual({ r: 'done', v: 'done', t: 'run', b: 'run' });
  expect(ui.tracks('v')).toEqual(['old', 'old']);
  expect(ui.tracks('t')).toEqual(['run']);
  expect(ui.tracks('b')).toEqual(['run', 'wait', 'run']);
  expect(ui.all('[data-tint]').map((node) => node.dataset.tint)).toEqual(['run', 'run']);
  expect(ui.lane('b').getAttribute('aria-label')).toBe('Сборщик, working, GPT-6 Luna, low');
  expect(ui.lane('b').textContent).toBe('СборщикGPT-6 Luna · low');
  // Only the selected run shows its links.
  expect(ui.all('[data-link]').map((node) => node.dataset.link)).toEqual(['launch']);
  fireEvent.click(ui.lane('v'));
  expect(ui.all('[data-link]').map((node) => node.dataset.link)).toEqual([
    'launch',
    'launch',
    'delivery',
    'delivery',
  ]);
  // Two hours without work take one labelled break.
  expect(ui.all('[data-break]')).toHaveLength(1);
  expect(ui.all('[data-axis] text').map((node) => node.textContent)).toEqual(['14:00', '2 h', '16:30']);
  expect(ui.queryByText(/Worth a look/)).toBeNull();
});

it('keeps an earlier turn of a working agent grey', async () => {
  const input = twoWorking();
  input.live['worker-v'] = liveThread('worker-v');
  input.events['worker-v'] = threadEvents('worker-v', [
    launch(3),
    ...turn('one', 3.2, 8.6),
    managerMessage(142),
    ...turn('two', 142.2, null),
  ]);
  const ui = await show(input);
  expect(ui.tracks('v')).toEqual(['old', 'run']);
});

it('lists the deviations of the long work and leads to their agents', async () => {
  const ui = await show(longWork(), { selected: 'b5', layout: 'page' });
  const list = ui.getByText('Worth a look: 3').parentElement!;
  const buttons = [...list.querySelectorAll('button')];
  expect(buttons.map((node) => node.textContent)).toEqual([
    'Тестировщик 1: error',
    'Браузерный QA: waited 18 min',
    'Регрессии: 13 min without events',
  ]);
  expect(ui.all('[data-mark]').map((node) => node.dataset.mark)).toEqual(['fail', 'wait', 'quiet']);
  expect(ui.tracks('b2')).toEqual(['old', 'quiet', 'old']);
  expect(ui.states()).toMatchObject({ a5: 'fail', b4: 'run', b5: 'run' });

  scrolled.mockReset();
  fireEvent.click(buttons[1]);
  expect(scrolled).toHaveBeenCalledWith('a9');
  expect(ui.lane('a9').getAttribute('aria-pressed')).toBe('true');
  expect(ui.getByRole('heading').textContent).toBe('Браузерный QA');
  expect(ui.card()).toMatchObject({ Time: 'started at 17:26, worked 8 min, waited 18 min' });
});

/** The Router accepted the last turn of the run. */
function setResult(input: ActivityInput, index: number, output: string) {
  const run = input.runs[index];
  const last = input.events[run.workerId!].filter(({ type }) => type === 'turn/completed').at(-1)!;
  run.executionState = 'finished';
  run.outcome = { status: 'completed', seq: last.seq, at: last.createdAt };
  run.result = JSON.stringify({ status: 'completed', output });
}

it('shows a past moment without later facts and returns to the present', async () => {
  const input = longWork();
  setResult(input, 8, 'Later result');
  const ui = await show(input, { selected: 'a9', moment: at(215) });
  expect(ui.text()).toContain('Moment 17:35 · Working: 1 · Runs: 10');
  expect(ui.lane('b2')).toBeNull();
  expect(ui.states()).toMatchObject({ a8: 'done', a9: 'wait', b1: 'run' });
  expect(ui.getByText('Браузерный QA: has been waiting for 6 min')).toBeTruthy();
  expect(ui.queryByText(/Регрессии/)).toBeNull();
  expect(ui.card()).toMatchObject({ 'Waits for': 'It needed a permission or an answer.' });
  expect(ui.text()).not.toContain('Later result');
  expect(ui.text()).toContain('at work');
  expect(ui.queryByRole('button', { name: 'Whole map' })).toBeNull();

  fireEvent.click(ui.getByRole('button', { name: 'Back to the present' }));
  expect(ui.onMoment).toHaveBeenLastCalledWith(null);
  expect(ui.text()).toContain('Now, 18:34 · Working: 2 · Runs: 14');
  expect(ui.card().Result).toBe('Later result');
  expect(document.activeElement).toBe(ui.plot());
});

it('hides the result at a moment after which the agent worked again', async () => {
  const input = twoWorking();
  setResult(input, 1, 'Second answer');
  const ui = await show(input, { selected: 'v', moment: at(100) });
  expect(ui.states()).toMatchObject({ v: 'done' });
  expect(ui.card()).not.toHaveProperty('Result');
  cleanup();
  const later = await show(input, { selected: 'v', moment: at(146) });
  expect(later.card().Result).toBe('Second answer');
});

it('does not move the lanes when a moment is selected', async () => {
  const ui = await show(twoWorking());
  const place = () =>
    ui.all('g[data-lane="r"] rect').map((node) => [node.getAttribute('x'), node.getAttribute('width')]);
  const before = place();
  fireEvent.keyDown(ui.plot(), { key: 'ArrowLeft' });
  expect(ui.onMoment).toHaveBeenCalled();
  expect(place()).toEqual(before);
});

it('selects the time under the pointer and the present at the right end', async () => {
  const input = twoWorking();
  const ui = await show(input);
  const scale = mapScale(buildMap(input), width - LABEL - 1);
  const click = (x: number) => {
    fireEvent.click(ui.plot(), { clientX: EDGE + x });
    return ui.onMoment.mock.lastCall![0] as number | null;
  };
  expect(Math.abs(click(scale.x(at(5)))! - at(5))).toBeLessThan(10);
  expect(click(0)).toBe(at(2));
  expect(click(scale.x(at(150)) - 2)).toBeNull();
});

it('steps through the event boundaries with the keyboard', async () => {
  const input = single({}, [launch(0), ...turn('t', 1, 4)]);
  const ui = await show(input, { selected: 'a' });
  const plot = ui.plot();
  const press = (key: string) => {
    fireEvent.keyDown(plot, { key });
    return ui.onMoment.mock.lastCall?.[0];
  };
  expect(plot.getAttribute('aria-valuetext')).toBe('Now, 14:10');
  expect(press('ArrowLeft')).toBe(at(4));
  expect(plot.getAttribute('aria-valuetext')).toBe('Moment 14:04');
  expect(press('ArrowLeft')).toBe(at(1));
  expect(ui.states()).toEqual({ a: 'run' });
  expect(press('ArrowRight')).toBe(at(4));
  expect(press('ArrowRight')).toBeNull();
  expect(press('Home')).toBe(at(0));
  const calls = ui.onMoment.mock.calls.length;
  press('ArrowLeft');
  press('a');
  expect(ui.onMoment).toHaveBeenCalledTimes(calls);
  expect(press('End')).toBeNull();
});

it('walks the lanes with the arrows and has one tab stop for any number of them', async () => {
  const stops = (ui: Awaited<ReturnType<typeof show>>) =>
    ui
      .all('button, [tabindex]')
      // Links and the attention list are ordinary buttons outside the lanes and the plot.
      .filter((node) => node.tabIndex >= 0 && !node.parentElement!.matches('.flex-wrap'));
  const few = await show(single(), { selected: 'a' });
  const count = stops(few).length;
  cleanup();

  const ui = await show(longWork(), { selected: 'b4' });
  expect(stops(ui)).toHaveLength(count);
  expect(ui.lane('b4').tabIndex).toBe(0);
  ui.lane('b4').focus();
  fireEvent.keyDown(ui.lane('b4'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(ui.lane('b5'));
  fireEvent.keyDown(ui.lane('b5'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(ui.lane('b5'));
  expect([ui.lane('b4').tabIndex, ui.lane('b5').tabIndex]).toEqual([-1, 0]);
  expect(ui.lane('b5').getAttribute('aria-pressed')).toBe('false');
  // Enter presses a native button.
  expect(ui.lane('b5').tagName).toBe('BUTTON');
  fireEvent.click(ui.lane('b5'));
  expect(ui.lane('b5').getAttribute('aria-pressed')).toBe('true');
  ui.plot().focus();
  expect(ui.lane('b5').tabIndex).toBe(0);
  expect(stops(ui)).toHaveLength(count);
});

it('keeps the enlarged part, focus, scroll, moment and the expanded task when new data comes', async () => {
  const input = longWork();
  const task = 'Long '.repeat(100);
  input.events['worker-b5'] = threadEvents('worker-b5', [launch(267.8, task), ...turn('t', 268, null)]);
  const ui = await show(input, { selected: 'b5', layout: 'page' });
  enlarge(ui);
  fireEvent.click(ui.getByRole('button', { name: 'Show in full' }));
  const frame = ui.all('[data-frame]')[0];
  frame.scrollLeft = 123;
  frame.scrollTop = 45;
  fireEvent.scroll(frame);
  ui.lane('a3').focus();
  scrolled.mockReset();
  ui.update({ ...input, now: at(275) });
  expect(ui.text()).toContain('Now, 18:35');
  expect(ui.getByRole('button', { name: 'Whole work' })).toBeTruthy();
  expect(ui.getByRole('button', { name: 'Collapse' })).toBeTruthy();
  // The left end keeps its time while the scale takes in the new minute.
  expect(Math.abs(frame.scrollLeft - 123)).toBeLessThan(3);
  expect(frame.scrollTop).toBe(45);
  expect(ui.all('[data-frame]')[0]).toBe(frame);
  expect(document.activeElement).toBe(ui.lane('a3'));
  expect(ui.lane('b5').getAttribute('aria-pressed')).toBe('true');
  expect(scrolled).not.toHaveBeenCalled();
});

it('stretches the enlarged page sideways under fixed names and time', async () => {
  width = 1100;
  const ui = await show(longWork(), { layout: 'page' });
  const size = () => Number(ui.plot().getAttribute('width'));
  expect(size()).toBeLessThan(width);
  expect(ui.lane('a1').style.height).toBe('28px');
  enlarge(ui);
  expect(size()).toBeGreaterThan(width);
  expect(ui.all('[data-frame]')[0].className).toContain('overflow-auto');
  expect(ui.all('[data-axis]')[0].getAttribute('class')).toMatch(/\bsticky\b/);
  expect(ui.getByRole('group', { name: 'Agents' }).className).toMatch(/\bsticky left-0\b/);
  expect(ui.queryByRole('button', { name: 'Whole map' })).toBeNull();
});

it('follows the width of its place and puts the time under the fixed panel header', async () => {
  const ui = await show(twoWorking());
  expect(Number(ui.plot().getAttribute('width'))).toBe(440 - LABEL - 1);
  width = 320;
  act(resize);
  expect(Number(ui.plot().getAttribute('width'))).toBe(320 - 158 - 1);
  // A hidden tab has no width and keeps the last plot.
  width = 0;
  act(resize);
  expect(Number(ui.plot().getAttribute('width'))).toBe(320 - 158 - 1);
  expect(ui.all('[data-axis]')[0].style.top).toBe('30px');
  fireEvent.click(ui.getByRole('button', { name: 'Whole map' }));
  expect(ui.onOpenPage).toHaveBeenCalledOnce();
});

it('does not show the answer of an earlier turn as the result of the last one', async () => {
  const input = twoWorking();
  setResult(input, 1, 'First answer');
  input.runs[1].outcome!.seq -= 1;
  input.runs[1].issued = true;
  const card = (await show(input, { selected: 'v' })).card();
  expect(card.Result).toBe('The full answer is in the Worker chat.');
});

it('shows the time of the last action only when the actions are read', async () => {
  const input = twoWorking();
  expect((await show(input, { selected: 't' })).card()).not.toHaveProperty('Last event');
  cleanup();
  const events = input.events['worker-t'];
  const last = events.at(-1)!;
  const action = { ...last, seq: last.seq + 1, type: 'item/started', data: {}, createdAt: input.now - 2 * 60_000 };
  input.events['worker-t'] = [...events, action];
  expect((await show(input, { selected: 't' })).card()['Last event']).toMatch(/^Last known event at \d\d:\d\d\.$/);
});

it('says that events are still loading instead of claiming that there are none', async () => {
  const input = { ...single(), events: {}, live: {} };
  const ui = await show(input, { selected: 'a', status: 'loading' });
  expect(ui.text()).toContain('Loading…');
  expect(ui.card()).not.toHaveProperty('Data');
});

it('shows short model names and the full id in the title and the card', async () => {
  const ui = await show(single({ model: 'claude-sonnet-5-6' }), { selected: 'a' });
  expect(ui.lane('a').textContent).toBe('Reviewersonnet-5-6 · medium');
  expect(ui.lane('a').title).toBe('Reviewer · claude-sonnet-5-6 · medium');
  expect(ui.text()).toContain('claude-sonnet-5-6');
});

it('shows only facts in the card of a finished agent', async () => {
  const input = twoWorking();
  input.runs[2].executionState = 'finished';
  const ui = await show(input, { selected: 't' });
  expect(ui.card()).toEqual({
    Time: 'started at 16:20, worked 10 min',
    Task: 'Проверить два быстрых нажатия и повтор после ошибки.',
    Slot: 'The slot is free.',
    'Before the launch': 'the Manager had received results from: Исследователь, Ревьюер',
  });
  fireEvent.click(ui.getByRole('button', { name: 'Open the Worker chat' }));
  expect(ui.onOpenThread).toHaveBeenCalledWith('worker-t');
  fireEvent.click(ui.lane('v'));
  expect(ui.card()).toMatchObject({ Time: 'started at 14:03, worked 8 min, stretches: 2' });
  // The result of the first agent came after this launch.
  expect(ui.card()).not.toHaveProperty('Before the launch');
});

it('reads the stored answer only when its JSON is whole', async () => {
  expect(readAnswer(JSON.stringify({ output: 'Text' }))).toEqual({ text: 'Text' });
  const research = { findings: ['One', 'Two'], references: ['file.ts'], uncertainties: [] };
  const lists = [
    { title: 'Findings', items: ['One', 'Two'] },
    { title: 'References', items: ['file.ts'] },
  ];
  expect(readAnswer(JSON.stringify(research))).toEqual({ lists });
  expect(readAnswer(JSON.stringify({ output: JSON.stringify(research) }))).toEqual({ lists });
  for (const other of [null, '', '"text"', 'null', '{"output":""}', '{"findings":"no"}'])
    expect(readAnswer(other)).toBeNull();

  const cut = JSON.stringify({ output: 'Cut answer '.repeat(300) }).slice(0, 2000);
  const ui = await show(single({ result: cut, issued: true }), { selected: 'a' });
  expect(ui.card().Result).toBe(
    'The full answer is in the Worker chat.The result was returned to the Manager.',
  );
  expect(ui.text()).not.toContain('Cut answer');
});

it('shows a task and a result with markup as plain text', async () => {
  const markup = '<img src=x onerror="alert(1)"><b>bold</b>';
  const input = single({ result: JSON.stringify({ output: markup }) }, [launch(0, markup), ...turn('t', 1, 4)]);
  const ui = await show(input, { selected: 'a' });
  expect(ui.card()).toMatchObject({ Task: markup, Result: markup });
  expect(ui.all('img, b')).toEqual([]);
});

it('collapses a long task until it is asked for', async () => {
  const input = single({}, [launch(0, 'Step\n'.repeat(9) + 'End'), ...turn('t', 1, 4)]);
  const ui = await show(input, { selected: 'a' });
  const button = ui.getByRole('button', { name: 'Show in full' });
  const task = button.previousElementSibling!;
  expect(task.className).toContain('line-clamp-3');
  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(task.className).not.toContain('line-clamp-3');
});

const open = [launch(0), ...turn('t', 1, null)];
const cardCases: [string, ActivityInput, string, Record<string, string>][] = [
  [
    'error',
    single({}, [launch(0), ...turn('t', 1, 4, 'failed', 'Port is busy')]),
    'error · test-model · medium',
    { Error: 'Port is busy' },
  ],
  ['stop', single({}, [...open, interrupt(4)]), 'stopped · test-model · medium', {}],
  [
    'not started',
    {
      ...single({ workerId: null, executionState: 'not_started', diagnostic: 'Model is off' }),
      events: {},
    },
    'not started · test-model · medium',
    { Error: 'Model is off', Time: 'requested at 14:00' },
  ],
  [
    'waiting for permission',
    {
      ...single({ executionState: 'running' }, [...open, ...wait('w', 3, null)]),
      live: { 'worker-a': liveThread('worker-a', { hasPendingInteraction: true }) },
    },
    'waiting for permission or an answer · test-model · medium',
    { 'Waits for': 'Your permission or answer in the Worker chat.', Slot: 'The slot is occupied.' },
  ],
  [
    'lost',
    {
      ...single({ executionState: 'running' }, open),
      live: { 'worker-a': liveThread('worker-a', { runtimeStatus: 'waiting-for-host' }) },
    },
    'no connection · test-model · medium',
    { Connection: 'Last known event at 14:01.The work is not confirmed.', Slot: 'The slot is occupied.' },
  ],
  [
    'no data',
    { ...single(), events: {}, live: {} },
    'no data · test-model · medium',
    { Data: 'BB returned no events of this agent.', Time: 'started at 14:00' },
  ],
  [
    'unknown outcome',
    { ...single({ workerId: null, executionState: 'unknown', createdAt: 0 }), events: {} },
    'outcome unknown · test-model · medium',
    { Time: 'start time unknown', Slot: 'The slot is occupied.' },
  ],
  [
    'silence and an end without a record',
    {
      ...single({}, [...open, managerMessage(9)]),
      silences: { 'worker-a': [[at(1), at(9)]] },
    },
    'has finished · test-model · medium',
    { Result: 'The full answer is in the Worker chat.', Silence: 'no events from 14:01 to 14:09', Note: 'The end of the work is not confirmed.' },
  ],
  [
    'rejected result',
    single({
      executionState: 'finished',
      resultState: 'error',
      outcome: { status: 'completed', seq: 3, at: at(4) },
      diagnostic: 'Worker output is empty.',
    }),
    'result not accepted · test-model · medium',
    { Error: 'Worker output is empty.' },
  ],
];
it.each(cardCases)('describes the state: %s', async (_name, input, state, rows) => {
  const ui = await show(input, { selected: 'a' });
  expect(ui.getByRole('heading').nextSibling!.textContent).toBe(state);
  expect(ui.card()).toMatchObject(rows);
  const optional = ['Error', 'Result', 'Waits for', 'Connection', 'Data', 'Slot', 'Silence', 'Note'];
  const expected = Object.keys(rows).filter((key) => optional.includes(key));
  const extra = state.startsWith('finished') ? ['Result'] : state.startsWith('outcome') ? ['Data'] : [];
  expect(Object.keys(ui.card()).filter((key) => optional.includes(key)).sort()).toEqual(
    [...new Set([...expected, ...extra])].sort(),
  );
});

it('draws a lost agent up to the shown moment without blue', async () => {
  const input = { ...twoWorking(), connected: false };
  const ui = await show(input, { connected: false });
  expect(ui.states()).toEqual({ r: 'done', v: 'done', t: 'lost', b: 'lost' });
  expect(ui.tracks('b')).toEqual(['old', 'wait', 'old', 'lost']);
  const present = buildMap(input);
  expect(laneTracks(present.lanes[3], present.at).at(-1)).toMatchObject({ from: at(147.6), to: at(150) });
  expect(ui.text()).toContain('No connection to BB.');
  expect(ui.text()).toContain('Working: 0');
});

it('explains only the kinds of marks that are on the map', async () => {
  const legend = (ui: Awaited<ReturnType<typeof show>>) =>
    [...ui.getByRole('list', { name: 'Legend' }).children].map((node) => node.textContent!.trim());
  const ui = await show(single());
  expect(legend(ui)).toEqual(['finished']);
  fireEvent.click(ui.lane('a'));
  expect(legend(ui)).toEqual(['finished', 'launch']);
  cleanup();
  expect(legend(await show(longWork(), { selected: 'a1' }))).toEqual([
    'working now',
    'finished',
    'waiting',
    'no events',
    'launch',
    'result received',
  ]);
});

it('ignores unknown times in the scale and reaches the present while an agent works', () => {
  const input = twoWorking();
  input.runs.push(activityRun('x', { createdAt: 0, workerId: null, executionState: 'not_started' }));
  const working = buildMap(input);
  const scale = mapScale(working, 400);
  expect(scale.time(0)).toBe(at(0.5));
  expect(scale.time(scale.width)).toBe(at(150));
  expect(boundaries(working)[0]).toBe(at(2));

  const done = mapScale(buildMap({ ...single(), now: at(600) }), 400);
  expect(done.time(done.width)).toBe(at(5.5));
  expect(done.breaks).toEqual([]);
  const lost = single({ executionState: 'running' }, open);
  const present = mapScale(buildMap({ ...lost, live: {}, connected: false, now: at(600) }), 400);
  expect(present.time(present.width)).toBe(at(600));
});

it('shows the date when the work spans several days', async () => {
  const input = single({}, [launch(0), ...turn('t', 1, 4), managerMessage(1500), ...turn('u', 1501, null)]);
  input.live['worker-a'] = liveThread('worker-a');
  input.now = at(1510);
  const ui = await show(input, { selected: 'a' });
  const date = (minute: number) =>
    new Date(at(minute)).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit' });
  expect(ui.text()).toContain(`Now, ${date(1510)} 15:10`);
  expect(ui.card().Time).toContain(`started at ${date(0)} 14:00`);
  const labels = ui.all('[data-axis] text').map((node) => node.textContent);
  expect(labels).toEqual(expect.arrayContaining([date(0), date(1510), '25 h']));
});

it('draws a hundred lanes', async () => {
  const input = twoWorking();
  for (let index = 0; index < 96; index += 1) {
    const id = `n${index}`;
    input.runs.push(activityRun(id, { createdAt: at(index) }));
    const drafts = [launch(index), ...turn('t', index + 0.2, index + 5)];
    input.events[`worker-${id}`] = threadEvents(`worker-${id}`, drafts);
  }
  const ui = await show(input, { truncated: true });
  expect(ui.all('button[data-run]')).toHaveLength(100);
  expect(ui.text()).toContain('The latest 100 runs are shown.');
});

it('reports loading, errors, an empty chat and incomplete data', async () => {
  const empty = { ...single(), runs: [] };
  const loading = await show(empty, { status: 'loading' });
  expect(loading.getByRole('status').textContent).toBe('Loading…');
  cleanup();
  const none = await show(empty);
  expect(none.getByRole('status').textContent).toBe('No agents were started in this chat.');
  cleanup();
  const failed = await show(single(), { status: 'error', incomplete: true });
  expect(failed.getByRole('alert').textContent).toContain('The activity data could not be read.');
  expect(failed.getByRole('status').textContent).toBe('Some events were not read. The map may be incomplete.');
  expect(failed.lane('a')).toBeTruthy();
  fireEvent.click(failed.getByRole('button', { name: 'Retry' }));
  expect(failed.onRetry).toHaveBeenCalledOnce();
});

it('has a Russian text for every key', async () => {
  const files = ['activity-view.tsx', 'activity-plot.tsx', 'activity-card.tsx', 'activity-overview.tsx'];
  const source = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  // Every string inside a t(...) call, a choice between two strings included.
  const called = [...source.matchAll(/\bt\(([^()]*)\)/g)].flatMap(([, argument]) =>
    [...argument.matchAll(/'([^']+)'/g)].map(([, text]) => text),
  );
  const values = [STATE_TEXT, REASON_TEXT, WAIT_TEXT, LIST_TITLES].flatMap((texts) => Object.values(texts));
  const keys = [
    ...new Set([...called, ...values, 'The slot is free.', 'The slot is occupied.', 'The reason is unknown.']),
  ].filter((key) => !['unknown', 'loading'].includes(key));
  expect(keys.length).toBeGreaterThan(70);
  const translated: Record<string, string> = {};
  function Probe() {
    const t = useTranslate();
    for (const key of keys) translated[key] = t(key);
    return null;
  }
  await loadPluginApp(definePluginApp(() => {}));
  renderSlot({ component: Probe }, {}, { settings: { language: 'ru' } });
  expect(keys.filter((key) => !/[а-яё]/i.test(translated[key]))).toEqual([]);
});

it('leaves no English text in the Russian map', async () => {
  const input = longWork();
  for (const run of input.runs) Object.assign(run, { name: 'Имя', model: null, reasoning: null });
  const ui = await show(input, { language: 'ru', selected: 'b2', connected: false, truncated: true });
  const labels = ui.all('[aria-label], [title], [aria-valuetext]').flatMap((node) =>
    ['aria-label', 'title', 'aria-valuetext'].map((name) => node.getAttribute(name) ?? ''),
  );
  expect([ui.text(), ...labels].join(' ').replaceAll('BB', '')).not.toMatch(/[a-z]{2,}/i);
});

it('keeps bars and icons visible on both themes, also on the tinted rows', () => {
  const linear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const luminance = ([r, g, b]: number[]) =>
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) + 0.05;
  const contrast = (a: number[], b: number[]) => {
    const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return light / dark;
  };
  const mix = (over: number[], under: number[], share: number) =>
    over.map((value, index) => value * share + under[index] * (1 - share));
  const rgb = (hex: string) => hex.match(/\w\w/g)!.map((part) => parseInt(part, 16) / 255);
  // Background and muted text of the standard BB themes.
  for (const [background, muted] of [
    [rgb('#ffffff'), rgb('#545454')],
    [rgb('#151515'), rgb('#b8b8b8')],
  ]) {
    for (const [state, hex] of Object.entries(ACTIVITY_COLORS)) {
      const color = rgb(hex);
      const row = state === 'ok' ? background : mix(color, background, 0.2);
      expect(contrast(color, row), `${state} on ${background}`).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(mix(muted, background, 0.62), background)).toBeGreaterThanOrEqual(2.9);
    // The number of a run on its finished bar.
    expect(contrast(rgb('#111111'), mix(muted, background, 0.62))).toBeGreaterThanOrEqual(3);
  }
});

it('keeps the card of the tab in sight and shows the same agent again on a new request', async () => {
  const ui = await show(longWork(), { selected: 'a1' });
  expect(ui.getByRole('region', { name: 'Исследователь 1' }).className).toContain('sticky');
  const before = scrolled.mock.calls.length;
  ui.update(longWork());
  expect(scrolled).toHaveBeenCalledTimes(before);
  ui.open('a1');
  expect(scrolled).toHaveBeenCalledTimes(before + 1);
});

it('brings the chosen moment and the work of the chosen agent into the enlarged view', async () => {
  width = 1100;
  const ui = await show(longWork(), { layout: 'page' });
  enlarge(ui);
  const frame = ui.all('[data-frame]')[0];
  const right = frame.scrollLeft;
  expect(right).toBeGreaterThan(500);
  fireEvent.keyDown(ui.plot(), { key: 'Home' });
  expect(frame.scrollLeft).toBeLessThan(100);
  fireEvent.keyDown(ui.plot(), { key: 'End' });
  expect(frame.scrollLeft).toBeCloseTo(right, 0);
  fireEvent.click(ui.lane('a1'));
  expect(frame.scrollLeft).toBeLessThan(100);
  // Its work is already in sight.
  const left = frame.scrollLeft;
  fireEvent.click(ui.lane('a2'));
  expect(frame.scrollLeft).toBe(left);
});

const kinds = (ui: Awaited<ReturnType<typeof show>>) => ui.all('[data-row]').map((node) => node.dataset.row);
const bar = (ui: Awaited<ReturnType<typeof show>>, id: string) => ui.all(`g[data-lane="${id}"]`)[0];
const header = (ui: Awaited<ReturnType<typeof show>>, name: string) => ui.all(`[data-row="${name}"]`)[0];

it('gives every profile one row and every run its own numbered bar', async () => {
  width = 1100;
  const ui = await show(repeatedRuns(), { layout: 'page' });
  expect(ui.text()).toContain('Working: 1 · Runs: 10');
  expect(kinds(ui)).toEqual(['Coder', 'Code Reviewer', 'Tester', 'Architect']);
  expect(ui.all('g[data-lane]')).toHaveLength(10);
  expect(bar(ui, 'c3').querySelector('[data-number]')!.textContent).toBe('3');
  expect(bar(ui, 'c3').querySelector('desc')!.textContent).toBe('Coder · Run 3 · 14:55 · GPT-6.1 · high');
  // A profile with one run stays an ordinary agent.
  expect(ui.lane('a1').textContent).toBe('ArchitectSonnet 5.6 · high');
  expect(bar(ui, 'a1').querySelector('[data-number]')).toBeNull();
  // The group is blue while one of its runs works and names the other model.
  const reviewer = header(ui, 'Code Reviewer');
  expect(reviewer.dataset.state).toBe('run');
  expect(reviewer.getAttribute('aria-label')).toBe(
    'Code Reviewer, working, Runs: 4, Sonnet 5.6, high',
  );
  expect(reviewer.textContent).toBe('Code Reviewer4Sonnet 5.6 · high · +1');
  expect(reviewer.title).toContain('GPT-6 Luna · high');
  expect(ui.tracks('r1')).toEqual(['old']);
  expect(ui.tracks('r4')).toEqual(['run']);
  expect(ui.all('[data-tint]')).toHaveLength(1);
});

it('puts only runs of the same time on separate lines', () => {
  const present = buildMap(repeatedRuns());
  const scale = mapScale(present, 800);
  const lines = (rows: Row[]) =>
    Object.fromEntries(rows.map(({ key, blocks }) => [key, blocks.map(({ y }) => y - blocks[0].y)]));
  const options = { present, map: present, scale, row: 28, open: new Set<string>() };
  const rows = mapRows(options);
  expect(lines(rows)).toEqual({
    Coder: [0, 0, 0],
    'Code Reviewer': [0, LINE, 0, 0],
    Tester: [0, 0],
    Architect: [0],
  });
  expect(rows.map(({ top, height }) => [top, height])).toEqual([[28, 28], [56, 46], [102, 28], [130, 28]]);
  // A past moment keeps the lines and the numbers, and the later profiles are absent.
  const past = mapRows({ ...options, map: buildMap(repeatedRuns(), at(26)) });
  expect(past.map(({ key, top, height }) => [key, top, height])).toEqual([
    ['Coder', 28, 28],
    ['Code Reviewer', 56, 46],
  ]);
  expect(past[1].blocks.map(({ number, y }) => [number, y])).toEqual(
    rows[1].blocks.slice(0, 2).map(({ number, y }) => [number, y]),
  );
});

it('selects a run by its bar and a moment beside the bars', async () => {
  const ui = await show(repeatedRuns());
  fireEvent.click(bar(ui, 'r3').querySelector('rect')!);
  expect(ui.onMoment).not.toHaveBeenCalled();
  expect(ui.getByRole('heading').textContent).toBe('Code Reviewer');
  expect(ui.getByRole('heading').nextSibling!.textContent).toBe('Run 3 · has finished · GPT-6 Luna · high');
  expect(ui.all('[data-highlight]').map((node) => node.dataset.highlight)).toEqual(['r3']);
  // Another run shows its links while the pointer is on it.
  fireEvent.mouseOver(bar(ui, 'c1').querySelector('rect')!);
  expect(ui.all('[data-highlight]').map((node) => node.dataset.highlight)).toEqual(['c1', 'r3']);
  fireEvent.mouseOver(ui.plot());
  expect(ui.all('[data-highlight]').map((node) => node.dataset.highlight)).toEqual(['r3']);
  fireEvent.click(ui.plot(), { clientX: 60 });
  expect(ui.onMoment).toHaveBeenCalledOnce();
});

it('opens a profile into its runs with the mouse and the keyboard', async () => {
  const ui = await show(repeatedRuns(), { selected: 'r2' });
  const reviewer = header(ui, 'Code Reviewer');
  expect(reviewer.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(reviewer);
  expect(kinds(ui)).toEqual(['Coder', 'Code Reviewer', 'r1', 'r2', 'r3', 'r4', 'Tester', 'Architect']);
  expect(ui.lane('r2').getAttribute('aria-pressed')).toBe('true');
  expect(ui.lane('r2').textContent).toBe('Run 214:23');
  // Only the run on another model names it.
  expect(ui.lane('r3').textContent).toBe('Run 3GPT-6 Luna');
  // The row of the group keeps the whole history; the links lead to the row of the run.
  expect(ui.all('g[data-lane="r2"]')).toHaveLength(2);
  expect(ui.all('[data-outline]')).toHaveLength(2);
  expect(ui.all('[data-link="launch"]')).toHaveLength(1);

  reviewer.focus();
  fireEvent.keyDown(reviewer, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(ui.lane('r1'));
  fireEvent.keyDown(ui.lane('r1'), { key: 'ArrowUp' });
  fireEvent.keyDown(reviewer, { key: 'ArrowRight' });
  expect(reviewer.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(reviewer, { key: 'ArrowLeft' });
  expect(reviewer.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(reviewer);
  // The selected run stays selected inside its group.
  expect(ui.all('[data-highlight]').map((node) => node.dataset.highlight)).toEqual(['r2']);
});

it('opens and closes all profiles at once and keeps them open for new data', async () => {
  const input = repeatedRuns();
  const ui = await show(input);
  fireEvent.click(ui.getByRole('button', { name: 'Expand all' }));
  expect(ui.all('[data-kind="run"]')).toHaveLength(9);
  ui.update({ ...input, now: at(81) });
  expect(ui.all('[data-kind="run"]')).toHaveLength(9);
  fireEvent.click(ui.getByRole('button', { name: 'Collapse all' }));
  expect(ui.all('[data-kind="run"]')).toHaveLength(0);
  cleanup();
  // Nothing to open while every profile has one run.
  const single = await show(twoWorking());
  expect(single.queryByRole('button', { name: 'Expand all' })).toBeNull();
});

it('leads from a deviation to the run inside a closed group', async () => {
  const ui = await show(repeatedRuns());
  fireEvent.click(ui.getByRole('button', { name: 'Tester · Run 1: error' }));
  expect(ui.getByRole('heading').textContent).toBe('Tester');
  expect(ui.all('[data-highlight]').map((node) => node.dataset.highlight)).toEqual(['t1']);
  expect(scrolled).toHaveBeenCalled();
});

it('names every active state of a group and shows a run without known work', async () => {
  const input = repeatedRuns();
  input.live['worker-r3'] = liveThread('worker-r3', { hasPendingInteraction: true });
  input.events['worker-r1'] = [];
  delete input.live['worker-r1'];
  const ui = await show(input);
  expect(header(ui, 'Code Reviewer').dataset.state).toBe('run wait');
  expect(header(ui, 'Code Reviewer').getAttribute('aria-label')).toContain(
    'working, waiting for permission or an answer',
  );
  expect(ui.tracks('r1')).toEqual([]);
  expect(bar(ui, 'r1').querySelector('circle')).toBeTruthy();
});

it('keeps the focus on a profile when its second run starts', async () => {
  const input = repeatedRuns();
  const ui = await show({ ...input, runs: input.runs.filter(({ id }) => id !== 'c2' && id !== 'c3') });
  ui.lane('c1').focus();
  ui.update(input);
  expect(document.activeElement).toBe(header(ui, 'Coder'));
});

it('leaves no English text in the Russian groups', async () => {
  const input = repeatedRuns();
  for (const run of input.runs) Object.assign(run, { name: run.name.length > 6 ? 'Ревьюер' : 'Кодер', model: null, reasoning: null });
  const ui = await show(input, { language: 'ru', selected: 'c1' });
  fireEvent.click(ui.getByRole('button', { name: 'Раскрыть все' }));
  const labels = ui.all('[aria-label], [title]').flatMap((node) => [node.getAttribute('aria-label'), node.title]);
  expect([ui.text(), ...labels].join(' ').replace(/BB|Task c1|Ready/g, '')).not.toMatch(/[a-z]{2,}/i);
});

it('marks a run on the fallback model in its row and explains it in the card', async () => {
  const input = twoWorking();
  const [first, ...rest] = input.runs;
  const ui = await show(
    { ...input, runs: [{ ...first!, fallback: { model: 'gpt-6.2-sol', reason: 'limit' } }, ...rest] },
    { selected: first!.id },
  );
  const marked = ui.all('[data-row]').filter((row) => row.textContent!.includes('↪ fallback model'));
  expect(marked.map((row) => row.getAttribute('data-run'))).toEqual([first!.id]);
  expect(marked[0]!.textContent).not.toContain(first!.reasoning!);
  expect(marked[0]!.getAttribute('aria-label')).toContain('fallback model');
  expect(ui.text()).toContain('Fallback model: gpt-6.2-sol has used up its limit');
});

const strip = (ui: Awaited<ReturnType<typeof show>>) => ui.getByRole('group', { name: /^Shown part of the work/ });
const shownPart = (ui: Awaited<ReturnType<typeof show>>) => ui.all('[data-overview] [role=status]')[0].textContent;

it('shows how many agents worked at the same time', async () => {
  const { concurrency } = await import('./activity-layout.js');
  // The wait of the build agent from 16:25:30 to 16:27:36 is not work.
  expect(concurrency(buildMap(twoWorking())).map(({ count }) => count)).toEqual([1, 2, 1, 0, 1, 2, 3, 2, 1, 2, 0]);
  const ui = await show(twoWorking());
  expect(ui.text()).toContain('At the same time: up to 3');
  // The panel shows the load, only the page has a window.
  expect(ui.queryByRole('group', { name: /^Shown part of the work/ })).toBeNull();
  cleanup();
  expect((await show(single())).all('[data-overview]')).toEqual([]);
});

it('enlarges the part drawn with the pointer, moves it and returns to the whole work', async () => {
  width = 1100;
  const ui = await show(longWork(), { layout: 'page' });
  const whole = Number(ui.plot().getAttribute('width'));
  const scale = mapScale(buildMap(longWork()), whole);
  const drag = (from: number, to: number) => {
    fireEvent.pointerDown(strip(ui), { button: 0, clientX: EDGE + from });
    fireEvent.pointerMove(strip(ui), { clientX: EDGE + to });
    fireEvent.pointerUp(strip(ui), { clientX: EDGE + to });
  };
  const time = (x: number) => new Date(scale.time(x)).toTimeString().slice(0, 5);
  const frame = ui.all('[data-frame]')[0];
  drag(500, 400);
  expect(shownPart(ui)).toBe(`${time(400)} – ${time(500)}`);
  const plot = Number(ui.plot().getAttribute('width'));
  expect(plot).toBeGreaterThan(whole * 5);
  // Inside the window the pointer moves it and keeps the scale.
  drag(450, 550);
  expect(shownPart(ui)).toBe(`${time(500)} – ${time(600)}`);
  expect(Number(ui.plot().getAttribute('width'))).toBe(plot);
  // The scrolled plot moves the window.
  frame.scrollLeft = 0;
  fireEvent.scroll(frame);
  expect(shownPart(ui)).toMatch(new RegExp(`^${time(0)}`));
  expect(Number(ui.plot().getAttribute('width'))).toBe(plot);
  // A click beside the window ends it.
  drag(700, 700);
  expect(shownPart(ui)).toBe('');
  expect(Number(ui.plot().getAttribute('width'))).toBe(whole);
  expect(ui.queryByRole('button', { name: 'Whole work' })).toBeNull();
});

it('changes the window with the keyboard', async () => {
  width = 1100;
  const ui = await show(longWork(), { layout: 'page' });
  const size = () => Number(ui.plot().getAttribute('width'));
  const whole = size();
  const press = (key: string) => fireEvent.keyDown(strip(ui), { key });
  press('+');
  const once = size();
  press('+');
  expect(size()).toBeGreaterThan(once);
  const before = shownPart(ui);
  press('ArrowLeft');
  expect(shownPart(ui)).not.toBe(before);
  press('-');
  press('-');
  expect(size()).toBe(whole);
  press('+');
  press('Escape');
  expect(size()).toBe(whole);
  expect(shownPart(ui)).toBe('');
});

it('writes the length beside a bar and the facts beside the pointer', async () => {
  width = 1100;
  const ui = await show(longWork(), { layout: 'page' });
  const lengths = (id: string) => ui.all(`g[data-lane="${id}"] [data-length]`).map((node) => node.textContent);
  expect(lengths('a3')).toEqual(['19 min']);
  // The second stretch ends right before the break.
  expect(lengths('a4')[0]).toBe('8 min');
  const target = bar(ui, 'a3');
  fireEvent.mouseOver(target);
  fireEvent.pointerMove(target, { pointerType: 'mouse', clientX: 300, clientY: 40 });
  const tip = ui.all('[data-tip]')[0];
  expect(tip.textContent).toBe('Кодер 1has finishedstarted at 14:11, worked 19 minGPT-6.1 · high');
  // The links are thin.
  expect(ui.all('[data-link]').map((node) => node.getAttribute('stroke-width'))).toEqual(['1', '1']);
  fireEvent.mouseLeave(ui.plot());
  expect(ui.all('[data-tip]')).toEqual([]);
});
