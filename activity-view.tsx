import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { AgentCard, FOCUS, LINK, REASON_TEXT, stateText } from './activity-card.js';
import { ACTIVITY_COLORS, StateIcon } from './activity-icons.js';
import { laneTracks, mapRows, rowOf, rowStates, rowTone, startedAt, type Row, type TrackKind } from './activity-layout.js';
import {
  Axis,
  axisHeight,
  boundaries,
  dateClock,
  duration,
  EDGE,
  fill,
  mapScale,
  Plot,
  TrackBar,
  type Translate,
} from './activity-plot.js';
import { Overview, type TimeWindow } from './activity-overview.js';
import type { ActivityMap, ActivityViewProps, Lane, Mark } from './activity-types.js';
import { useTranslate } from './language.js';

/** From this width the page shows one line per lane and two columns in the card. */
const WIDE = 780;
/** A narrow lane gives the whole line to the model and effort. */
const NARROW = 400;

/** The last visible size of an element; a hidden tab keeps it. */
function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth: width, offsetHeight: height } = element;
      if (width > 0)
        setSize((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

type HeaderProps = {
  ref: Ref<HTMLDivElement>;
  map: ActivityMap;
  past: number | null;
  dated: boolean;
  sticky: boolean;
  children: ReactNode;
};

function Header({ ref, map, past, dated, sticky, children }: HeaderProps) {
  const t = useTranslate();
  const working = map.lanes.filter(({ state }) => state === 'run').length;
  return (
    <div
      ref={ref}
      className={`flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 bg-background pt-3 pb-1.5 ${
        sticky ? 'sticky top-0 z-[5]' : ''
      }`}
    >
      <p>
        <span className={past === null ? '' : 'font-semibold'}>{momentText(map.at, past, dated, t)}</span>{' '}
        <span className="text-muted-foreground">
          · {fill(t('Working: {n}'), { n: working })} · {fill(t('Runs: {n}'), { n: map.lanes.length })}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">{children}</div>
    </div>
  );
}

const momentText = (at: number, past: number | null, dated: boolean, t: Translate) =>
  fill(t(past === null ? 'Now, {time}' : 'Moment {time}'), { time: dateClock(at, dated) });

/** The widest plot in pixels. It ends the enlarging. */
const WIDEST = 20_000;

/** How many times wider the whole plot must be for the window to fill the room. Breaks do not grow, hence the steps. */
function zoomOf(present: ActivityMap, room: number, [from, to]: TimeWindow) {
  let zoom = 1;
  for (let step = 0; step < 6; step += 1) {
    const { x } = mapScale(present, room * zoom);
    zoom = Math.min(WIDEST / room, (zoom * (room - 2 * EDGE)) / Math.max(0.01, x(to) - x(from)));
  }
  return Math.max(1, zoom);
}

function markText({ kind, reason, from, to, open }: Mark, t: Translate) {
  if (kind === 'fail') return t(reason === null ? 'error' : REASON_TEXT[reason]);
  const time = duration(to - from, t);
  if (kind === 'quiet') return fill(t('{time} without events'), { time });
  return fill(t(open ? 'has been waiting for {time}' : 'waited {time}'), { time });
}

/** Room for the names of the built-in profiles and for `shortModel` with the effort. */
function labelWidth(width: number, wide: boolean) {
  const [least, share, most] = wide ? [288, 0.3, 340] : width < NARROW ? [158, 0, 158] : [160, 0.34, 220];
  return Math.round(Math.min(most, Math.max(least, width * share)));
}

/** Without the parts that say nothing new; the title and the card show the full id. */
const shortModel = (model: string) => model.replace(/^.*\//, '').replace(/^claude-(?=.)/, '');

type AttentionProps = { map: ActivityMap; numbers: ReadonlyMap<string, number>; onPick(mark: Mark): void };

function Attention({ map, numbers, onPick }: AttentionProps) {
  const t = useTranslate();
  if (!map.marks.length) return null;
  const lanes = new Map(map.lanes.map((lane) => [lane.run.id, lane]));
  return (
    <div className="mb-2.5 flex max-h-28 shrink-0 flex-wrap items-center gap-1.5 overflow-y-auto p-1 text-xs">
      <span className="font-semibold">{fill(t('Worth a look: {n}'), { n: map.marks.length })}</span>
      {map.marks.map((mark) => {
        const lane = lanes.get(mark.runId)!;
        const number = numbers.get(mark.runId);
        const name = [lane.run.name, number && fill(t('Run {n}'), { n: number })].filter(Boolean).join(' · ');
        const color = mark.kind === 'fail' ? ACTIVITY_COLORS.lost : ACTIVITY_COLORS.wait;
        return (
          <button
            key={`${mark.runId} ${mark.kind} ${mark.from}`}
            type="button"
            className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 text-left hover:bg-muted ${FOCUS}`}
            style={{ borderColor: `color-mix(in srgb, ${color} 55%, transparent)` }}
            onClick={() => onPick(mark)}
          >
            <StateIcon state={mark.kind} />
            <span className="min-w-0 wrap-anywhere">
              {name}: {markText(mark, t)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

type RowProps = {
  row: Row;
  wide: boolean;
  indent: boolean;
  dated: boolean;
  scrollMargin: number;
  selected: boolean;
  open: boolean;
  tabStop: boolean;
  onSelect(runId: string): void;
  onToggle(name: string): void;
};

const variant = ({ run }: Lane) => `${run.model} ${run.reasoning}`;
const spare = ({ run }: Lane, t: Translate) => (run.fallback ? `↪ ${t('fallback model')}` : null);

/** Beside a run only what differs from the latest run and, where both fit, the time of the launch. */
function rowDetails({ kind, blocks, latest }: Row, wide: boolean, dated: boolean, t: Translate) {
  const { lane } = blocks.at(-1)!;
  const { model } = lane.run;
  // A narrow list has no room for the mark, the model and its reasoning; the card shows all three.
  const reasoning = lane.run.fallback && !wide ? null : lane.run.reasoning;
  const shown = model === null ? t('model unknown') : shortModel(model);
  if (kind === 'run') {
    const start = wide || variant(lane) === variant(latest) ? startedAt(lane) : null;
    return {
      main: model === latest.run.model ? null : shown,
      rest: [
        spare(lane, t),
        reasoning === latest.run.reasoning ? null : reasoning,
        start === null ? null : dateClock(start, dated),
      ],
    };
  }
  const others = new Set(blocks.map((block) => variant(block.lane))).size - 1;
  return { main: shown, rest: [spare(lane, t), reasoning, others > 0 ? `+${others}` : null] };
}

function Count({ value, open }: { value: number; open: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-border bg-background px-1.5 text-[10.5px] leading-4 font-semibold">
      {value}
      <svg aria-hidden="true" width="8" height="8" viewBox="0 0 8 8" fill="none" strokeWidth="1.5">
        <path d={open ? 'M1 2.5L4 5.5L7 2.5' : 'M2.5 1L5.5 4L2.5 7'} stroke="currentColor" />
      </svg>
    </span>
  );
}

/** One button for every kind of row: a profile keeps the focus when its second run starts. */
function RowName(props: RowProps) {
  const { row, wide, indent, dated, scrollMargin, selected, open, tabStop, onSelect, onToggle } = props;
  const t = useTranslate();
  const { kind, blocks } = row;
  const { lane, number } = blocks.at(-1)!;
  const { run } = lane;
  const group = kind === 'group',
    child = kind === 'run';
  const states = rowStates(row);
  const tone = rowTone(row);
  const active = states.some((state) => state === 'run' || state === 'wait' || state === 'lost');
  const name = child ? fill(t('Run {n}'), { n: number }) : run.name;
  const full = child ? `${run.name} · ${name}` : name;
  const { main, rest } = rowDetails(row, wide, dated, t);
  const details = rest.filter((part) => part !== null).join(' · ');
  const inline = wide || child;
  const models = [...new Map(blocks.map((block) => [variant(block.lane), block.lane.run])).values()].map(
    ({ model, reasoning }) => [model, reasoning].filter(Boolean).join(' · '),
  );
  // A group names every state in it once.
  const stateNames = states.map((state) => {
    const same = blocks.filter((block) => block.lane.state === state);
    return stateText(same.at(-1)!.lane, t);
  });
  const counter = group && <Count value={blocks.length} open={open} />;
  const count = group && fill(t('Runs: {n}'), { n: blocks.length });
  return (
    <button
      type="button"
      data-row={row.key}
      data-kind={kind}
      data-run={group ? undefined : run.id}
      data-state={states.join(' ')}
      tabIndex={tabStop ? 0 : -1}
      aria-pressed={group ? undefined : selected}
      aria-expanded={group ? open : undefined}
      aria-label={[child ? `${run.name}, ${name}` : name, ...stateNames, count, run.model, run.fallback && t('fallback model'), run.reasoning]
        .filter(Boolean)
        .join(', ')}
      title={[full, count, ...(group ? models : [run.model, run.reasoning])].filter(Boolean).join(' · ')}
      className={`flex w-full min-w-0 cursor-pointer border-t border-l-4 border-t-border pr-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring ${
        child ? 'pl-5' : 'pl-1.5'
      } ${inline ? 'items-center justify-between gap-2' : 'flex-col justify-center'} ${
        tone || selected ? 'text-foreground' : 'text-muted-foreground'
      } ${selected && !group ? 'ring-1 ring-foreground ring-inset' : ''}`}
      style={{
        height: row.height,
        scrollMarginTop: scrollMargin,
        borderLeftColor: tone ?? 'transparent',
        background: tone && `color-mix(in srgb, ${tone} 20%, var(--background))`,
      }}
      onClick={() => (group ? onToggle(run.name) : onSelect(run.id))}
    >
      <span className={`flex max-w-full min-w-0 items-center gap-1.5 ${child ? 'shrink-0' : ''}`}>
        {states.map((state) => (
          <StateIcon key={state} state={state} />
        ))}
        <span
          className={`truncate ${indent && !child ? '' : 'text-[12.5px]'} ${active ? 'font-bold' : 'font-medium'} ${
            states[0] === 'fail' ? 'text-foreground' : ''
          }`}
        >
          {name}
        </span>
        {wide && counter}
      </span>
      <span
        className={`flex min-w-0 items-center text-[11px] text-muted-foreground ${
          child ? '' : wide ? 'max-w-[58%] shrink-0' : indent ? 'max-w-full pl-5' : 'max-w-full'
        }`}
      >
        {main !== null && <span className="truncate">{main}</span>}
        {details && (
          <span className="shrink-0 whitespace-pre">
            {main !== null && ' · '}
            {details}
          </span>
        )}
        {/* A narrow list leaves the whole first line to the name. */}
        {!wide && counter && <span className="ml-1.5 flex shrink-0 text-foreground">{counter}</span>}
      </span>
    </button>
  );
}

type NamesProps = Pick<
  RowProps,
  'wide' | 'indent' | 'dated' | 'scrollMargin' | 'onSelect' | 'onToggle'
> & {
  ref: Ref<HTMLDivElement>;
  rows: readonly Row[];
  managerHeight: number;
  selected: string | null;
  open: ReadonlySet<string>;
};

function Names({ ref, rows, managerHeight, selected, open, ...shared }: NamesProps) {
  const t = useTranslate();
  /** The row with the focus; outside the list Tab returns to the selected agent. */
  const [focused, setFocused] = useState<string | null>(null);
  const selectedRow = rowOf(rows, selected);
  const stop = rows.find(({ key }) => key === focused) ?? selectedRow ?? rows[0];

  function move(event: KeyboardEvent<HTMLDivElement>) {
    const button = (event.target as Element).closest('button');
    const expanded = button?.getAttribute('aria-expanded');
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      if (!expanded) return;
      event.preventDefault();
      if ((expanded === 'true') === (event.key === 'ArrowLeft')) button!.click();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    buttons[buttons.indexOf(button!) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
  }
  function leave(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
  }
  return (
    <div
      ref={ref}
      role="group"
      aria-label={t('Agents')}
      className="sticky left-0 z-[2] col-start-1 row-start-2 min-w-0 border-r border-border bg-background"
      onKeyDown={move}
      onFocus={(event) => setFocused(event.target.getAttribute('data-row'))}
      onBlur={leave}
    >
      <div
        className="flex items-center gap-1.5 border-t border-l-4 border-t-border border-l-transparent px-1.5 text-muted-foreground"
        style={{ height: managerHeight }}
      >
        <StateIcon state="manager" />
        <span className="truncate font-medium">{t('Manager')}</span>
      </div>
      {rows.map((row) => (
        <RowName
          key={row.key}
          {...shared}
          row={row}
          selected={row === selectedRow}
          open={open.has(row.key)}
          tabStop={row === stop}
        />
      ))}
    </div>
  );
}

function LegendArrow({ up = false }: { up?: boolean }) {
  return (
    <svg aria-hidden="true" width="10" height="14" viewBox="0 0 10 14" fill="none" strokeWidth="1">
      <path
        d={up ? 'M5.5 13V2M2.5 5l3-3 3 3' : 'M5.5 1v11M2.5 9l3 3 3-3'}
        stroke={up ? ACTIVITY_COLORS.ok : 'var(--foreground)'}
      />
    </svg>
  );
}

/** The links are drawn, and so explained, only for the selected run. */
const Legend = memo(function Legend({ map, lane: chosen }: { map: ActivityMap; lane: Lane | undefined }) {
  const t = useTranslate();
  const kinds = new Set(map.lanes.flatMap((lane) => laneTracks(lane, map.at).map(({ kind }) => kind)));
  const bars: [TrackKind, string][] = [
    ['run', t(map.live ? 'working now' : 'at work')],
    ['old', t('finished')],
    ['wait', t('waiting')],
    ['lost', t('no data')],
    ['quiet', t('no events')],
  ];
  return (
    <ul aria-label={t('Legend')} className="mt-2 flex shrink-0 flex-wrap gap-x-3.5 gap-y-1 text-[11.5px]">
      {bars.map(([kind, title]) =>
        kinds.has(kind) ? (
          <li key={kind} className="flex items-center gap-1.5 text-muted-foreground">
            <svg aria-hidden="true" width="20" height="14">
              <TrackBar x={0} y={7} width={20} kind={kind} />
            </svg>
            {title}
          </li>
        ) : null,
      )}
      {!!chosen?.launches.length && (
        <li className="flex items-center gap-1.5 text-muted-foreground">
          <LegendArrow /> {t('launch')}
        </li>
      )}
      {!!chosen?.deliveries.length && (
        <li className="flex items-center gap-1.5 text-muted-foreground">
          <LegendArrow up /> {t('result received')}
        </li>
      )}
    </ul>
  );
});

function MapBody(props: ActivityViewProps) {
  const { map, present, moment: past, onMoment, selected, request = 0, onSelect } = props;
  const { layout, status, onOpenThread, onOpenPage } = props;
  const t = useTranslate();
  /** The enlarged part of the page: its left end and how much wider the whole plot is. */
  const [view, setView] = useState<{ from: number; zoom: number } | null>(null);
  /** Names of the profiles whose runs are shown one by one. */
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const header = useRef<HTMLDivElement>(null),
    frame = useRef<HTMLDivElement>(null),
    names = useRef<HTMLDivElement>(null),
    plot = useRef<SVGSVGElement>(null),
    revealed = useRef('');
  const { width } = useSize(frame);
  const { height: headerHeight } = useSize(header);

  const page = layout === 'page';
  const wide = page && width >= WIDE;
  const label = labelWidth(width, wide);
  const row = wide ? 28 : 46;
  const top = page ? 0 : headerHeight;
  // One pixel stays free, so that rounding never causes a scroll bar.
  const room = width - label - 1;
  const whole = useMemo(() => (room > 0 ? mapScale(present, room) : null), [present, room]);
  const zoom = view?.zoom ?? 1;
  const scale = useMemo(() => (zoom > 1 && whole ? mapScale(present, room * zoom) : whole), [present, room, zoom, whole]);
  const shown: TimeWindow | null =
    view && scale && [view.from, scale.time(scale.x(view.from) + room - 2 * EDGE)];
  const steps = useMemo(() => boundaries(present), [present]);
  const dated = !!steps.length && new Date(steps[0]).toDateString() !== new Date(present.at).toDateString();
  const lane = map.lanes.find(({ run }) => run.id === selected);
  const rows = useMemo(() => mapRows({ present, map, scale, row, open }), [present, map, scale, row, open]);
  const height = rows.reduce((sum, item) => sum + item.height, row);
  const groups = rows.filter(({ kind }) => kind === 'group');
  const numbers = new Map(
    groups.flatMap(({ blocks }) => blocks.map((block) => [block.lane.run.id, block.number] as const)),
  );
  const allOpen = groups.every(({ key }) => open.has(key));

  function toggle(name: string) {
    const next = new Set(open);
    if (!next.delete(name)) next.add(name);
    setOpen(next);
  }
  const showLane = (runId: string) => {
    const index = rows.indexOf(rowOf(rows, runId)!);
    // The first child is the Manager.
    names.current?.children[index + 1]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  // A newly selected agent is shown once, as soon as the plot gives the map its full size.
  useLayoutEffect(() => {
    const key = `${request} ${selected}`;
    if (key === revealed.current || !lane || !scale) return;
    revealed.current = key;
    showLane(lane.run.id);
  });

  function scrollPlot(left: number) {
    if (!view || !scale || !frame.current) return;
    const place = Math.max(0, Math.min(scale.width + 2 * EDGE - room, left));
    frame.current.scrollLeft = place;
    setView({ ...view, from: scale.time(place) });
  }
  // A new width or new data keep the left end of the enlarged part in its place.
  useLayoutEffect(() => {
    if (view && scale && frame.current) frame.current.scrollLeft = scale.x(view.from);
  }, [scale]);

  /** Scrolls the enlarged plot unless some of the time is in sight. `before` pixels stay free on the left. */
  function showTime(spans: readonly (readonly [from: number, to: number])[], before: number) {
    const box = frame.current;
    if (!view || !box || !scale || !spans.length) return;
    const left = box.scrollLeft,
      right = left + room;
    const x = (time: number) => EDGE + scale.x(time);
    if (spans.some(([from, to]) => x(to) >= left && x(from) <= right)) return;
    scrollPlot(x(spans[0][0]) - before);
  }
  useLayoutEffect(() => showTime([[map.at, map.at]], room / 2), [past]);

  function showWindow(next: TimeWindow | null) {
    if (!next) return setView(null);
    const wanted = zoomOf(present, room, next);
    // Moving the window keeps the scale, so only the plot has to scroll.
    const same = view && Math.abs(wanted / view.zoom - 1) < 0.01;
    if (same && scale && frame.current) frame.current.scrollLeft = scale.x(next[0]);
    setView({ from: next[0], zoom: same ? view.zoom : wanted });
  }
  function followScroll() {
    if (!view || !scale || !frame.current) return;
    const from = scale.time(frame.current.scrollLeft);
    // The browser rounds the position; that is not a movement.
    if (Math.abs(scale.x(from) - scale.x(view.from)) > 1) setView({ ...view, from });
  }

  function pickLane(runId: string) {
    onSelect(runId);
    const picked = map.lanes.find(({ run }) => run.id === runId)!;
    const start = startedAt(picked);
    const spans = picked.intervals.map(({ from, to }) => [from, to] as const);
    showTime(spans.length || start === null ? spans : [[start, start]], 60);
  }
  function pickMark(mark: Mark) {
    onSelect(mark.runId);
    showLane(mark.runId);
    showTime([[mark.from, mark.to]], 60);
  }
  function returnToPresent() {
    onMoment(null);
    // The pressed button disappears.
    plot.current?.focus({ preventScroll: true });
  }

  const back = past !== null && (
    <button type="button" className={LINK} onClick={returnToPresent}>
      {t('Back to the present')}
    </button>
  );
  const mapHeight = axisHeight(dated) + height;
  return (
    <>
      <Header ref={header} map={map} past={past} dated={dated} sticky={!page}>
        {back}
        {groups.length > 0 && (
          <button
            type="button"
            className={LINK}
            onClick={() => setOpen(new Set(allOpen ? [] : groups.map(({ key }) => key)))}
          >
            {t(allOpen ? 'Collapse all' : 'Expand all')}
          </button>
        )}
        {view && (
          <button type="button" className={LINK} onClick={() => setView(null)}>
            {t('Whole work')}
          </button>
        )}
        {!page && !back && onOpenPage && (
          <button type="button" className={LINK} onClick={onOpenPage}>
            {t('Whole map')}
          </button>
        )}
      </Header>
      <Attention map={map} numbers={numbers} onPick={pickMark} />
      {whole && (page || present.lanes.length > 1) && (
        <Overview
          present={present}
          scale={whole}
          label={label}
          dated={dated}
          window={shown}
          onWindow={page ? showWindow : undefined}
        />
      )}
      <div
        ref={frame}
        onScroll={followScroll}
        data-frame=""
        className={page ? 'overflow-auto rounded-md border border-border' : ''}
        style={page ? { minHeight: Math.min(mapHeight, 320) } : undefined}
      >
        <div className="grid w-max min-w-full" style={{ gridTemplateColumns: `${label}px max-content` }}>
          <div className="sticky left-0 z-[4] col-start-1 row-start-1 bg-background" style={{ top }} />
          {scale && <Axis scale={scale} at={present.at} past={past} dated={dated} top={top} />}
          <Names
            ref={names}
            rows={rows}
            managerHeight={row}
            selected={selected}
            open={open}
            wide={wide}
            indent={width >= NARROW}
            dated={dated}
            scrollMargin={top + axisHeight(dated)}
            onSelect={pickLane}
            onToggle={toggle}
          />
          {scale && (
            <Plot
              ref={plot}
              map={map}
              scale={scale}
              rows={rows}
              height={height}
              now={present.at}
              past={past}
              steps={steps}
              valueText={momentText(map.at, past, dated, t)}
              dated={dated}
              selected={selected}
              onMoment={onMoment}
              onSelect={pickLane}
            />
          )}
        </div>
      </div>
      <Legend map={map} lane={lane} />
      {lane && (
        <AgentCard
          key={lane.run.id}
          lane={lane}
          number={numbers.get(lane.run.id) ?? null}
          map={map}
          dated={dated}
          loading={status === 'loading'}
          docked={!page}
          present={present.lanes.find(({ run }) => run.id === selected)}
          wide={wide}
          onOpenThread={onOpenThread}
        />
      )}
    </>
  );
}

/** Fills its place and scrolls inside: BB gives a flush tab and a page no scrolling of their own. */
export function ActivityView(props: ActivityViewProps) {
  const { present, layout, status, connected, incomplete, truncated, onRetry } = props;
  const t = useTranslate();
  const notices = [
    status === 'loading' && present.lanes.length > 0 && t('Loading…'),
    !connected && t('No connection to BB. The map shows the last known data.'),
    incomplete && t('Some events were not read. The map may be incomplete.'),
    truncated && t('The latest 100 runs are shown.'),
  ].filter((text) => text !== false);
  return (
    <section
      aria-label={t('Agent activity map')}
      className={`relative h-full min-h-0 min-w-0 overflow-y-auto px-4 pb-4 text-[13px] leading-[1.45] text-foreground tabular-nums ${
        // A lane scrolled into view must not end under the docked card.
        layout === 'page' ? 'flex flex-col' : 'scroll-pb-[45%]'
      }`}
    >
      {status === 'error' && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 pt-3">
          {t('The activity data could not be read.')}
          <button type="button" className={LINK} onClick={onRetry}>
            {t('Retry')}
          </button>
        </div>
      )}
      {notices.length > 0 && (
        <div role="status" className="shrink-0 space-y-1 pt-3 text-xs text-muted-foreground">
          {notices.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
      {present.lanes.length > 0 ? (
        <MapBody {...props} />
      ) : (
        status !== 'error' && (
          <p role="status" className="pt-3 text-muted-foreground">
            {t(status === 'loading' ? 'Loading…' : 'No agents were started in this chat.')}
          </p>
        )
      )}
    </section>
  );
}
