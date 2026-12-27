import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { StateIcon } from './activity-icons.js';
import { startedAt } from './activity-layout.js';
import type { ActivityMap, ActivityRun, Lane, LaneReason, LaneState } from './activity-types.js';
import { fallbackReason } from './fallback-text.js';
import { useTranslate } from './language.js';
import { dateClock, duration, fill, type Translate } from './time-text.js';

export const STATE_TEXT: Record<LaneState, string> = {
  start: 'starting',
  run: 'working',
  wait: 'waiting',
  lost: 'no connection',
  done: 'has finished',
  fail: 'error',
  unknown: 'no data',
};
export const REASON_TEXT: Record<LaneReason, string> = {
  approval: 'waiting for permission or an answer',
  queue: 'waiting in the queue',
  background: 'waiting for background agents',
  failed: 'error',
  stopped: 'stopped',
  'host-lost': 'stopped, the machine was disconnected',
  'not-started': 'not started',
  rejected: 'result not accepted',
};
export const WAIT_TEXT: Partial<Record<LaneReason, string>> = {
  approval: 'Your permission or answer in the Worker chat.',
  queue: 'BB will send the message when the queue allows it.',
  background: 'Background agents of the Worker are still running.',
};

export function stateText({ state, reason, run }: Lane, t: Translate) {
  if (reason !== null) return t(REASON_TEXT[reason]);
  return t(state === 'unknown' && run.workerId === null ? 'outcome unknown' : STATE_TEXT[state]);
}

export const FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';
export const LINK = `shrink-0 cursor-pointer rounded-sm underline decoration-muted-foreground underline-offset-4 hover:decoration-foreground ${FOCUS}`;

type Answer = { text: string } | { lists: { title: string; items: string[] }[] };

export const LIST_TITLES = { findings: 'Findings', references: 'References', uncertainties: 'Uncertainties' };

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function researchAnswer(value: Record<string, unknown> | null): Answer | null {
  if (!Array.isArray(value?.findings)) return null;
  const lists = Object.entries(LIST_TITLES).map(([key, title]) => {
    const items: unknown = value[key];
    return {
      title,
      items: Array.isArray(items) ? items.filter((item): item is string => typeof item === 'string') : [],
    };
  });
  const filled = lists.filter(({ items }) => items.length);
  return filled.length ? { lists: filled } : null;
}

/** The stored JSON may be cut in the middle; then nothing is taken from it. */
export function readAnswer(result: string | null): Answer | null {
  const value = result === null ? null : parseObject(result);
  const output = value?.output;
  if (typeof output !== 'string') return researchAnswer(value);
  return researchAnswer(parseObject(output)) ?? (output.trim() ? { text: output } : null);
}

const LONG_TEXT = 220;
const LONG_LINES = 4;

function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const t = useTranslate();
  const long = text.length > LONG_TEXT || text.split('\n').length > LONG_LINES;
  return (
    <>
      <p className={`whitespace-pre-wrap wrap-anywhere ${long && !open ? 'line-clamp-3' : ''}`}>{text}</p>
      {long && (
        <button type="button" className={LINK} aria-expanded={open} onClick={() => setOpen(!open)}>
          {t(open ? 'Collapse' : 'Show in full')}
        </button>
      )}
    </>
  );
}

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{title}</dt>
      <dd className="min-w-0 space-y-1 wrap-anywhere">{children}</dd>
    </>
  );
}

function timeText(lane: Lane, dated: boolean, t: Translate) {
  const { intervals } = lane;
  const spent = (waiting: boolean) =>
    intervals
      .filter(({ kind }) => (kind === 'wait') === waiting)
      .reduce((sum, { from, to }) => sum + to - from, 0);
  const start = startedAt(lane),
    worked = spent(false),
    waited = spent(true);
  const stretches = intervals.filter(({ from }, index) => intervals[index - 1]?.to !== from).length;
  const begun = lane.run.workerId === null ? 'requested at {time}' : 'started at {time}';
  return [
    start === null ? t('start time unknown') : fill(t(begun), { time: dateClock(start, dated) }),
    worked > 0 && fill(t('worked {time}'), { time: duration(worked, t) }),
    waited > 0 && fill(t('waited {time}'), { time: duration(waited, t) }),
    stretches > 1 && fill(t('stretches: {n}'), { n: stretches }),
  ]
    .filter(Boolean)
    .join(', ');
}

/** `unseen`: the result was returned to the Manager at an unknown time, so the map has no arrow for it. */
function Result({ run, unseen }: { run: ActivityRun; unseen: boolean }) {
  const t = useTranslate();
  const answer = readAnswer(run.result);
  return (
    <Row title={t('Result')}>
      {answer === null ? (
        <p>{t('The full answer is in the Worker chat.')}</p>
      ) : 'text' in answer ? (
        <LongText text={answer.text} />
      ) : (
        answer.lists.map(({ title, items }) => (
          <div key={title}>
            <p className="text-muted-foreground">{t(title)}</p>
            <LongText text={items.join('\n')} />
          </div>
        ))
      )}
      {unseen && (
        <p className="text-muted-foreground">{t('The result was returned to the Manager.')}</p>
      )}
    </Row>
  );
}

function Outcome({ lane, map, current, loading, dated }: OutcomeProps) {
  const { state, reason, lastEventAt, error, run, deliveries } = lane;
  const t = useTranslate();
  const last = lastEventAt === null ? null : dateClock(lastEventAt, dated);
  switch (state) {
    case 'fail':
      if (error === null && reason !== 'failed') return null;
      return (
        <Row title={t('Error')}>
          {error === null ? t('The error text was not recorded.') : <LongText text={t(error)} />}
        </Row>
      );
    case 'done':
      if (!current) return null;
      if (lane.settled) return <Result run={run} unseen={map.live && run.issued && !deliveries.length} />;
      return <Row title={t('Result')}>{t('The full answer is in the Worker chat.')}</Row>;
    case 'wait':
      return (
        <Row title={t('Waits for')}>
          {t(map.live ? ((reason && WAIT_TEXT[reason]) ?? 'The reason is unknown.') : 'It needed a permission or an answer.')}
        </Row>
      );
    case 'lost':
      return (
        <Row title={t('Connection')}>
          {last && <p>{fill(t('Last known event at {time}.'), { time: last })}</p>}
          <p>{t('The work is not confirmed.')}</p>
        </Row>
      );
    case 'unknown':
      return loading ? null : (
        <Row title={t('Data')}>
          {last
            ? fill(t('Last known event at {time}.'), { time: last })
            : t('BB returned no events of this agent.')}
        </Row>
      );
    case 'run':
      if (!map.live || lane.lastActionAt === null) return null;
      return <Row title={t('Last event')}>{fill(t('Last known event at {time}.'), { time: last! })}</Row>;
    default:
      return null;
  }
}

function Silence({ lane, dated }: { lane: Lane; dated: boolean }) {
  const t = useTranslate();
  const spans = lane.intervals.filter(({ kind }) => kind === 'quiet');
  if (!spans.length) return null;
  return (
    <Row title={t('Silence')}>
      {spans.map(({ from, to, open }) => (
        <p key={from}>
          {open
            ? fill(t('no events since {from}'), { from: dateClock(from, dated) })
            : fill(t('no events from {from} to {to}'), { from: dateClock(from, dated), to: dateClock(to, dated) })}
        </p>
      ))}
    </Row>
  );
}

const SHOWN_NAMES = 3;

/** Only facts: these results had reached the Manager, whether or not the task used them. */
function Before({ lane, map }: { lane: Lane; map: ActivityMap }) {
  const t = useTranslate();
  const start = startedAt(lane);
  if (start === null) return null;
  const names = map.lanes
    .filter((other) => other !== lane && other.deliveries.some((time) => time <= start))
    .map(({ run }) => run.name);
  if (!names.length) return null;
  const hidden = names.length - SHOWN_NAMES;
  return (
    <Row title={t('Before the launch')}>
      <span title={names.join(', ')}>
        {t('the Manager had received results from:')} {names.slice(-SHOWN_NAMES).join(', ')}
        {hidden > 0 && ` ${fill(t('and {n} more'), { n: hidden })}`}
      </span>
    </Row>
  );
}

function slotText({ state, occupied }: Lane) {
  if (state === 'run') return occupied ? null : 'The slot is free.';
  return occupied ? 'The slot is occupied.' : null;
}

type TipProps = { lane: Lane; number: number | null; dated: boolean; x: number; y: number };

/** The main facts beside the pointer. Its place is counted from the section of the map, so the plot cannot cut it. */
export function AgentTip({ lane, number, dated, x, y }: TipProps) {
  const t = useTranslate();
  const box = useRef<HTMLDivElement>(null);
  const { run } = lane;
  useLayoutEffect(() => {
    const tip = box.current!;
    const root = tip.closest('section')!;
    const place = root.getBoundingClientRect();
    const left = x - place.left,
      top = y - place.top;
    // Beyond the middle it stands on the other side of the pointer.
    tip.style.left = `${left > root.clientWidth / 2 ? Math.max(4, left - tip.offsetWidth - 10) : left + 10}px`;
    tip.style.top = `${root.scrollTop + (top > root.clientHeight / 2 ? top - tip.offsetHeight - 10 : top + 16)}px`;
  });
  return (
    <div
      ref={box}
      aria-hidden="true"
      data-tip=""
      className="pointer-events-none absolute top-0 left-0 z-10 w-max max-w-60 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs shadow-md"
    >
      <p className="font-semibold wrap-anywhere">
        {[run.name, number && fill(t('Run {n}'), { n: number })].filter(Boolean).join(' · ')}
      </p>
      <p>{stateText(lane, t)}</p>
      <p className="text-muted-foreground">{timeText(lane, dated, t)}</p>
      <p className="text-muted-foreground wrap-anywhere">
        {[run.model, run.fallback && t('fallback model'), run.reasoning].filter(Boolean).join(' · ')}
      </p>
    </div>
  );
}

type CardProps = {
  lane: Lane;
  map: ActivityMap;
  dated: boolean;
  /** The events are not read yet. */
  loading: boolean;
};
type OutcomeProps = CardProps & {
  /** Nothing happened after the shown moment. */
  current: boolean;
};

type AgentCardProps = CardProps & {
  /** The same lane in the present: a past moment shows a result only if nothing happened later. */
  present: Lane | undefined;
  /** The place among the runs of the same profile, null for a single run. */
  number: number | null;
  wide: boolean;
  docked: boolean;
  onOpenThread(threadId: string): void;
};

export function AgentCard(props: AgentCardProps) {
  const { lane, map, dated, loading, present, number, wide, docked, onOpenThread } = props;
  const t = useTranslate();
  const { run, state, task, intervals } = lane;
  const { workerId } = run;
  const current = map.live || present?.lastEventAt === lane.lastEventAt;
  const slot = map.live ? slotText(lane) : null;
  const details = [number && fill(t('Run {n}'), { n: number }), stateText(lane, t), run.model, run.reasoning, run.serviceTier].filter(Boolean);
  return (
    <section
      aria-label={run.name}
      className={`grid shrink-0 gap-2 bg-background ${wide ? 'mt-1 pt-2' : 'mt-2.5 border-t border-border pt-3'} ${
        // In the tab the card stays in sight below any number of agents and scrolls inside.
        docked ? 'sticky -bottom-4 z-[5] max-h-[45%] overflow-y-auto pb-4' : ''
      }`}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StateIcon state={state} />
        <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{run.name}</h3>
        <span className="min-w-0 text-xs text-muted-foreground wrap-anywhere">{details.join(' · ')}</span>
        {workerId !== null && (
          <button type="button" className={`ml-auto ${LINK}`} onClick={() => onOpenThread(workerId)}>
            {t('Open the Worker chat')}
          </button>
        )}
      </header>
      <dl
        className={`grid gap-x-2.5 gap-y-1.5 ${
          wide ? 'grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]' : 'grid-cols-[80px_minmax(0,1fr)]'
        }`}
      >
        <Row title={t('Time')}>{timeText(lane, dated, t)}</Row>
        {run.fallback && (
          <Row title={t('Model')}>
            {t('Fallback model')}: {fallbackReason(run.fallback, t)}
          </Row>
        )}
        {task !== null && (
          <Row title={t('Task')}>
            <LongText text={task} />
          </Row>
        )}
        <Outcome lane={lane} map={map} dated={dated} current={current} loading={loading} />
        <Silence lane={lane} dated={dated} />
        {intervals.some(({ unconfirmed }) => unconfirmed) && (
          <Row title={t('Note')}>{t('The end of the work is not confirmed.')}</Row>
        )}
        {slot && <Row title={t('Slot')}>{t(slot)}</Row>}
        <Before lane={lane} map={map} />
      </dl>
    </section>
  );
}
