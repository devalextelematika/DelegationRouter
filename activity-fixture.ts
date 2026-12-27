import type { ActivityEvent, ActivityInput, ActivityRun, LiveThread } from './activity-types.js';

/** Synthetic BB events and the two situations of docs/agent-activity-map/demo-v3.html. */

export const MANAGER = 'manager';
/** 26 December 2026, 14:00 local time. */
export const START = new Date(2026, 11, 26, 14).getTime();
export const at = (minutes: number) => START + Math.round(minutes * 60_000);

/** An event that has no thread and no seq yet. Its time is in minutes from START. */
export type Draft = {
  minute: number;
  type: string;
  data: Record<string, unknown>;
  scope: ActivityEvent['scope'];
};

const THREAD_SCOPE = { kind: 'thread' };
const turnScope = (turnId: string) => ({ kind: 'turn', turnId });

/** Orders drafts by time and numbers them. Drafts of the same time keep their order. */
export function threadEvents(threadId: string, drafts: readonly Draft[]): ActivityEvent[] {
  return [...drafts]
    .sort((a, b) => a.minute - b.minute)
    .map(({ minute, type, data, scope }, index) => ({
      threadId,
      seq: index + 1,
      createdAt: at(minute),
      type,
      data,
      scope,
    }));
}

export function turn(
  id: string,
  from: number,
  to: number | null,
  outcome: 'completed' | 'failed' | 'interrupted' = 'completed',
  error?: string,
): Draft[] {
  const started = {
    minute: from,
    type: 'turn/started',
    data: { providerThreadId: 'provider-thread' },
    scope: turnScope(id),
  };
  if (to === null) return [started];
  const data = {
    providerThreadId: 'provider-thread',
    status: outcome,
    ...(error && { error: { message: error } }),
  };
  return [started, { minute: to, type: 'turn/completed', data, scope: turnScope(id) }];
}

/** A turn of an agent nested inside the provider. BB marks only its start. */
export function nestedTurn(id: string, from: number, to: number): Draft[] {
  const [started, completed] = turn(id, from, to);
  return [{ ...started, data: { ...started.data, parentToolCallId: 'tool-call' } }, completed];
}

export type InteractionKind = 'interaction' | 'permissionGrant' | 'userQuestion';

export function interaction(
  id: string,
  minute: number,
  status: 'pending' | 'resolving' | 'resolved' | 'interrupted',
  kind: InteractionKind = 'interaction',
): Draft {
  const state = { status, statusReason: null, resolution: null };
  const data = kind === 'interaction' ? { interaction: { id, ...state } } : { interactionId: id, ...state };
  return { minute, type: `system/${kind}/lifecycle`, data, scope: THREAD_SCOPE };
}

export function wait(id: string, from: number, to: number | null, kind?: InteractionKind): Draft[] {
  const pending = interaction(id, from, 'pending', kind);
  if (to === null) return [pending];
  return [pending, interaction(id, to, 'resolving', kind), interaction(id, to, 'resolved', kind)];
}

export const interrupt = (minute: number, reason = 'manual-stop', cause?: 'host-connection-lost'): Draft => ({
  minute,
  type: 'system/thread/interrupted',
  data: { reason, ...(cause && { cause }) },
  scope: THREAD_SCOPE,
});

export const systemError = (minute: number, message: string): Draft => ({
  minute,
  type: 'system/error',
  data: { message },
  scope: THREAD_SCOPE,
});

export const item = (minute: number, type: 'item/started' | 'item/completed' = 'item/started'): Draft => ({
  minute,
  type,
  data: { item: { type: 'commandExecution', id: `item-${minute}` } },
  scope: THREAD_SCOPE,
});

/** A message to a thread; `extra` overrides the fields of a user message. */
export const request = (minute: number, prompt: string, extra: Record<string, unknown> = {}): Draft => ({
  minute,
  type: 'client/turn/requested',
  data: {
    requestId: `request-${minute}`,
    initiator: 'user',
    senderThreadId: null,
    source: 'tell',
    input: [{ type: 'text', text: prompt }],
    ...extra,
  },
  scope: THREAD_SCOPE,
});

export const workerPrompt = (task: string) =>
  [
    'Work in the calling Manager environment.',
    'Profile: P',
    'Profile instructions: Be careful.',
    'Profile output requirements: Short.',
    `Task: ${task}`,
    'Expected: Result',
    'Scope: bounded to task',
  ].join('\n');

/** The spawn request as BB stores it for a Worker started by the Router. */
export const launch = (minute: number, task = 'Task text'): Draft =>
  request(minute, workerPrompt(task), { source: 'spawn', originPluginId: 'delegation-router' });

export const managerMessage = (minute: number, prompt = 'Continue'): Draft =>
  request(minute, prompt, { initiator: 'agent', senderThreadId: MANAGER });

export const reject = (minute: number, requestId: string, message: string): Draft => ({
  minute,
  type: 'client/turn/rejected',
  data: { requestId, reason: 'provider', message },
  scope: THREAD_SCOPE,
});

type Outcome = { threadId: string; status: 'completed' | 'failed' | 'interrupted' };

/** The notice BB sends to the Manager: one Worker or a batch. */
export function notice(minute: number, outcomes: readonly Outcome[]): Draft {
  const [first, ...rest] = outcomes;
  const system = { initiator: 'system', requestId: `notice-${minute}-${first.threadId}` };
  if (rest.length)
    return request(minute, 'Child threads finished', {
      ...system,
      systemMessageKind: 'child-outcome-batch',
      systemMessageSubject: { kind: 'thread-batch', count: outcomes.length, outcomes },
    });
  return request(minute, 'Child thread finished', {
    ...system,
    systemMessageKind: `child-${first.status}`,
    systemMessageSubject: { kind: 'thread', threadId: first.threadId, threadName: first.threadId },
  });
}

export function activityRun(id: string, patch: Partial<ActivityRun> = {}): ActivityRun {
  return {
    id,
    workerId: `worker-${id}`,
    name: id,
    model: 'test-model',
    reasoning: 'medium',
    serviceTier: null,
    fallback: null,
    createdAt: START,
    executionState: 'running',
    resultState: 'pending',
    issued: false,
    outcome: null,
    result: null,
    diagnostic: null,
    ...patch,
  };
}

export function liveThread(id: string, patch: Partial<LiveThread> = {}): LiveThread {
  return {
    id,
    status: 'active',
    runtimeStatus: patch.status ?? 'active',
    queuedWork: 'none',
    hasPendingInteraction: false,
    activity: { backgroundAgents: 0 },
    statusChangedAt: 0,
    ...patch,
  };
}

type DemoWorker = {
  id: string;
  name: string;
  model: string;
  effort: string;
  task: string;
  /** The result, or the error when `failed` is set. */
  outcome: string;
  turns: [from: number, to: number][];
  wait?: [from: number, to: number];
  quiet?: [from: number, to: number];
  failed?: boolean;
};

const SONNET = 'Sonnet 5.6',
  GPT = 'GPT-6.1',
  LUNA = 'GPT-6 Luna';

const TWO_WORKING: DemoWorker[] = [
  {
    id: 'r',
    name: 'Исследователь',
    model: SONNET,
    effort: 'medium',
    task: 'Найти все места, откуда запускаются тесты, и причину двойного запуска.',
    outcome:
      'Кнопка блокируется только после ответа сервера. Второе нажатие успевает создать ещё одно задание.',
    turns: [[2.2, 6]],
  },
  {
    id: 'v',
    name: 'Ревьюер',
    model: SONNET,
    effort: 'high',
    task: 'Проверить защиту от повторного нажатия и обработку ошибок.',
    outcome: 'Замечаний нет. После ошибки кнопка снова доступна.',
    turns: [
      [3.2, 8.6],
      [142.2, 145],
    ],
  },
  {
    id: 't',
    name: 'Тестировщик',
    model: GPT,
    effort: 'medium',
    task: 'Проверить два быстрых нажатия и повтор после ошибки.',
    outcome: 'Оба сценария прошли: 12 проверок из 12.',
    turns: [[140.2, 152]],
  },
  {
    id: 'b',
    name: 'Сборщик',
    model: LUNA,
    effort: 'low',
    task: 'Собрать текущую версию и вернуть итог.',
    outcome: 'Сборка готова, ошибок нет.',
    turns: [[143.2, 154]],
    wait: [145.5, 147.6],
  },
];

const LONG_WORK: DemoWorker[] = [
  {
    id: 'a1',
    name: 'Исследователь 1',
    model: SONNET,
    effort: 'medium',
    task: 'Описать текущий порядок оплаты заказа.',
    outcome: 'Оплата проходит через три модуля, схема в отчёте.',
    turns: [[1, 7]],
  },
  {
    id: 'a2',
    name: 'Исследователь 2',
    model: SONNET,
    effort: 'medium',
    task: 'Собрать ограничения платёжного сервиса.',
    outcome: 'Найдено пять ограничений, важнее всего срок ответа 30 секунд.',
    turns: [[1.5, 9]],
  },
  {
    id: 'a3',
    name: 'Кодер 1',
    model: GPT,
    effort: 'high',
    task: 'Перенести оплату в отдельный модуль.',
    outcome: 'Модуль выделен, изменено 9 файлов.',
    turns: [[12, 31]],
  },
  {
    id: 'a4',
    name: 'Ревьюер 1',
    model: SONNET,
    effort: 'high',
    task: 'Проверить новый модуль оплаты.',
    outcome: 'Два замечания исправлены, новых нет.',
    turns: [
      [33, 41],
      [58, 62],
    ],
  },
  {
    id: 'a5',
    name: 'Тестировщик 1',
    model: GPT,
    effort: 'medium',
    task: 'Прогнать проверки оплаты.',
    outcome: 'Не запустилась тестовая среда: порт занят.',
    turns: [[33.5, 37]],
    failed: true,
  },
  {
    id: 'a6',
    name: 'Аналитик сбоев',
    model: SONNET,
    effort: 'high',
    task: 'Выяснить, почему не запустилась тестовая среда.',
    outcome: 'Порт занят прошлым запуском, среда теперь закрывается сама.',
    turns: [[39, 45]],
  },
  {
    id: 'a7',
    name: 'Тестировщик 2',
    model: GPT,
    effort: 'medium',
    task: 'Повторить проверки оплаты.',
    outcome: 'Прошли 48 проверок из 48.',
    turns: [[47, 56]],
  },
  {
    id: 'a8',
    name: 'Сборщик',
    model: LUNA,
    effort: 'low',
    task: 'Собрать версию для проверки в браузере.',
    outcome: 'Сборка готова.',
    turns: [[206, 211]],
  },
  {
    id: 'a9',
    name: 'Браузерный QA',
    model: GPT,
    effort: 'medium',
    task: 'Пройти оплату в браузере.',
    outcome: 'Оплата проходит, снимки приложены.',
    turns: [[207, 233]],
    wait: [209, 227],
  },
  {
    id: 'b1',
    name: 'Документатор',
    model: LUNA,
    effort: 'medium',
    task: 'Обновить описание оплаты.',
    outcome: 'Описание обновлено, две страницы.',
    turns: [[212, 219]],
  },
  {
    id: 'b2',
    name: 'Регрессии',
    model: SONNET,
    effort: 'medium',
    task: 'Сравнить поведение со старой версией.',
    outcome: 'Отличий в расчётах нет.',
    turns: [[235, 262]],
    quiet: [240, 253],
  },
  {
    id: 'b3',
    name: 'Ревьюер 2',
    model: SONNET,
    effort: 'high',
    task: 'Проверить обработку отказов сервиса.',
    outcome: 'Нужен повтор при обрыве связи.',
    turns: [[236, 243]],
  },
  {
    id: 'b4',
    name: 'Кодер 2',
    model: GPT,
    effort: 'high',
    task: 'Добавить повтор при обрыве связи.',
    outcome: '',
    turns: [[264, 290]],
  },
  {
    id: 'b5',
    name: 'Тестировщик 3',
    model: GPT,
    effort: 'medium',
    task: 'Подготовить проверки повтора оплаты.',
    outcome: '',
    turns: [[268, 290]],
  },
];

/** Three profiles take turns, as in a real chat; two reviews run at the same time. */
const REPEATED: DemoWorker[] = (
  [
    ['c1', 'Coder', GPT, 'high', 1, 22],
    ['r1', 'Code Reviewer', SONNET, 'high', 23, 28],
    ['r2', 'Code Reviewer', SONNET, 'high', 24, 31],
    ['t1', 'Tester', GPT, 'medium', 32, 36],
    ['c2', 'Coder', GPT, 'high', 37, 46],
    ['r3', 'Code Reviewer', LUNA, 'high', 47, 51],
    ['t2', 'Tester', GPT, 'medium', 52, 55],
    ['c3', 'Coder', GPT, 'high', 56, 72],
    ['r4', 'Code Reviewer', SONNET, 'high', 73, 90],
    ['a1', 'Architect', SONNET, 'high', 74, 78],
  ] as const
).map(([id, name, model, effort, from, to]) => ({
  id,
  name,
  model,
  effort,
  task: `Task ${id}`,
  outcome: id === 't1' ? 'Port is busy' : 'Ready',
  turns: [[from, to]],
  failed: id === 't1',
}));

/** The demo starts a message 0.2 minutes before its turn and delivers an outcome 0.1 minutes after it. */
const LAUNCH_LEAD = 0.2;
const DELIVERY_LAG = 0.1;

function demoWorkerDrafts({ task, turns, wait: waiting, failed, outcome }: DemoWorker): Draft[] {
  const drafts = turns.flatMap(([from, to], index) => [
    index ? managerMessage(from - LAUNCH_LEAD) : launch(from - LAUNCH_LEAD, task),
    ...(failed ? turn(`turn-${index}`, from, to, 'failed', outcome) : turn(`turn-${index}`, from, to)),
  ]);
  return waiting ? [...drafts, ...wait('approval', ...waiting)] : drafts;
}

/** The Manager works around every launch and delivery; overlapping turns are one turn. */
function demoManagerDrafts(workers: readonly DemoWorker[]): Draft[] {
  const busy = workers
    .flatMap(({ turns }) =>
      turns.flatMap(([from, to]) => [
        [from - LAUNCH_LEAD - 0.8, from],
        [to + DELIVERY_LAG, to + DELIVERY_LAG + 0.8],
      ]),
    )
    .sort((a, b) => a[0] - b[0]);
  const merged: number[][] = [];
  for (const [from, to] of busy) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const notices = workers.flatMap((worker) =>
    worker.turns.map(([, to]) =>
      notice(to + DELIVERY_LAG, [
        { threadId: `worker-${worker.id}`, status: worker.failed ? 'failed' : 'completed' },
      ]),
    ),
  );
  return [...notices, ...merged.flatMap(([from, to], index) => turn(`manager-${index}`, from, to))];
}

function demoInput(workers: readonly DemoWorker[], now: number): ActivityInput {
  const known = (drafts: Draft[]) => drafts.filter((draft) => draft.minute <= now);
  const input: ActivityInput = {
    managerId: MANAGER,
    runs: [],
    events: { [MANAGER]: threadEvents(MANAGER, known(demoManagerDrafts(workers))) },
    live: {},
    connected: true,
    silences: {},
    toolDeliveries: {},
    now: at(now),
  };
  for (const worker of workers) {
    const { id, name, model, effort, turns, quiet, failed, outcome } = worker;
    const threadId = `worker-${id}`;
    const running = turns.some(([, to]) => to > now);
    const state = running ? 'active' : failed ? 'error' : 'idle';
    input.runs.push(
      activityRun(id, {
        name,
        model,
        reasoning: effort,
        createdAt: at(turns[0][0] - LAUNCH_LEAD),
        executionState: running ? 'running' : 'finished',
        resultState: running ? 'pending' : failed ? 'error' : 'valid',
        result: running || failed ? null : outcome,
      }),
    );
    input.events[threadId] = threadEvents(threadId, known(demoWorkerDrafts(worker)));
    input.live[threadId] = liveThread(threadId, { status: state });
    if (quiet) input.silences[threadId] = [[at(quiet[0]), at(quiet[1])]];
  }
  return input;
}

/** Demo situation «Двое работают», shown at 16:30. */
export const twoWorking = () => demoInput(TWO_WORKING, 150);
/** Demo situation «Длинная работа» with 14 runs. */
export const longWork = () => demoInput(LONG_WORK, 274);
/** Ten runs of four profiles; the fourth review still works. */
export const repeatedRuns = () => demoInput(REPEATED, 80);
