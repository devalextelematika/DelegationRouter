import { memo, useId, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type Ref } from 'react';
import { AgentTip } from './activity-card.js';
import { ACTIVITY_COLORS } from './activity-icons.js';
import {
  BLOCK,
  DOT,
  laneTracks,
  LINE,
  MIN_BAR,
  rowStates,
  rowTone,
  recordedAt,
  startedAt,
  TONES,
  type Block,
  type Row,
  type Track,
  type TrackKind,
} from './activity-layout.js';
import { timeScale } from './activity-model.js';
import type { ActivityMap, Lane, Mark, TimeScale } from './activity-types.js';
import { useTranslate } from './language.js';
import { clock, dateClock, day, duration, fill, type Translate } from './time-text.js';

export { clock, dateClock, duration, fill, type Translate };

const MUTED = 'var(--muted-foreground)';
const MINUTE = 60_000;
/** Time shown around every interval, so that its edges and arrows are not at the border. */
const PAD = 1.5 * MINUTE;
/** Pixels at both sides of the scale, enough for half of a mark. */
export const EDGE = 8;

/** A break has room for one number only. */
function breakLabel(ms: number, t: Translate) {
  const hours = Math.round(ms / MINUTE / 60);
  return ms < 60 * MINUTE || hours >= 48 ? duration(ms, t) : fill(t('{n} h'), { n: hours });
}

/** Without events the ledger still proves when an existing Worker was launched. */
function launchTimes(lane: Lane) {
  const recorded = recordedAt(lane);
  return lane.launches.length || lane.run.workerId === null || recorded === null ? lane.launches : [recorded];
}

/** Moments at which the map changes, oldest first. */
export function boundaries(present: ActivityMap) {
  const times = present.lanes.flatMap((lane) => [
    ...(startedAt(lane) === null ? [] : [startedAt(lane)!]),
    ...lane.launches,
    ...lane.deliveries,
    ...lane.intervals.flatMap(({ from, to }) => [from, to]),
  ]);
  return [...new Set(times)].filter((time) => time < present.at).sort((a, b) => a - b);
}

export function mapScale(present: ActivityMap, width: number) {
  const { at, lanes } = present;
  const spans = lanes.flatMap((lane) => {
    const start = startedAt(lane);
    const points = [...(start === null ? [] : [start]), ...lane.launches, ...lane.deliveries];
    return [...lane.intervals.map(({ from, to }) => [from, to]), ...points.map((time) => [time, time])];
  });
  if (!spans.length || lanes.some(({ state }) => TONES[state])) spans.push([at, at]);
  return timeScale(
    spans.map(([from, to]) => [from - PAD, Math.min(to + PAD, at)] as const),
    width - 2 * EDGE,
  );
}

/** Finished work: one calm fill, strong enough beside both backgrounds. */
const OLD = 'color-mix(in oklab, var(--muted-foreground) 62%, var(--background))';

/** The hatching of compressed idle time. */
export function Idle({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line y2="6" stroke="var(--border)" strokeWidth="2" />
      </pattern>
    </defs>
  );
}

/** One stretch around the line `y`. */
export function TrackBar({ x, y, width, kind }: { x: number; y: number; width: number; kind: TrackKind }) {
  const size = Math.max(MIN_BAR, width);
  if (kind === 'run' || kind === 'old')
    return (
      <rect
        data-track={kind}
        x={x}
        y={y - BLOCK / 2}
        width={size}
        height={BLOCK}
        rx="4"
        fill={kind === 'run' ? ACTIVITY_COLORS.run : OLD}
      />
    );
  if (kind === 'quiet')
    return (
      <line
        data-track={kind}
        x1={x}
        x2={x + size}
        y1={y}
        y2={y}
        stroke={ACTIVITY_COLORS.wait}
        strokeWidth="2.5"
        strokeDasharray="4 4"
      />
    );
  return (
    <rect
      data-track={kind}
      x={x + 0.75}
      y={y - BLOCK / 2 + 0.75}
      width={Math.max(1.5, size - 1.5)}
      height={BLOCK - 1.5}
      rx="3.5"
      fill={kind === 'wait' ? ACTIVITY_COLORS.wait : 'none'}
      fillOpacity=".45"
      stroke={ACTIVITY_COLORS[kind]}
      strokeWidth="1.5"
      strokeDasharray={kind === 'lost' ? '3 2.5' : undefined}
    />
  );
}

type AxisLabel = { x: number; text: string; anchor: 'start' | 'middle' | 'end'; time?: number };
type PlacedLabel = AxisLabel & { from: number; to: number };

function placeLabel(placed: PlacedLabel[], label: AxisLabel) {
  // About six pixels per character at this font size.
  const size = label.text.length * 6;
  const from = label.x - { start: 0, middle: size / 2, end: size }[label.anchor];
  const to = from + size;
  if (placed.every((other) => to + 6 <= other.from || other.to + 6 <= from))
    placed.push({ ...label, from, to });
}

/** The ends come first, then the breaks, then the ticks that still fit. */
function timeLabels(scale: TimeScale, at: number, t: Translate) {
  const start = scale.time(0),
    end = Math.min(at, scale.time(scale.width));
  const placed: PlacedLabel[] = [];
  placeLabel(placed, { x: 2 * EDGE + scale.width - 2, text: clock(end), anchor: 'end', time: end });
  placeLabel(placed, { x: 2, text: clock(start), anchor: 'start', time: start });
  for (const { x, width, duration: idle } of scale.breaks)
    placeLabel(placed, { x: EDGE + x + width / 2, text: breakLabel(idle, t), anchor: 'middle' });
  for (const { x, time } of scale.ticks)
    if (x > EDGE && x < scale.width - EDGE)
      placeLabel(placed, { x: EDGE + x, text: clock(time), anchor: 'middle', time });
  return placed.sort((a, b) => a.from - b.from);
}

/** The first label of every day also gets the date. */
function dayLabels(labels: readonly PlacedLabel[]) {
  const placed: PlacedLabel[] = [];
  let shown = '';
  for (const { x, anchor, time } of labels) {
    if (time === undefined || day(time) === shown) continue;
    const known = placed.length;
    placeLabel(placed, { x, anchor, text: day(time) });
    if (placed.length > known) shown = day(time);
  }
  return placed;
}

const DATE_ROW = 14;
export const axisHeight = (dated: boolean) => 24 + (dated ? DATE_ROW : 0);

type AxisProps = { scale: TimeScale; at: number; past: number | null; dated: boolean; top: number };

export const Axis = memo(function Axis({ scale, at, past, dated, top }: AxisProps) {
  const t = useTranslate();
  const labels = timeLabels(scale, at, t);
  const height = axisHeight(dated);
  const text = ({ x, text: value, anchor }: AxisLabel, y: number) => (
    <text key={`${y}-${x}`} x={x} y={y} textAnchor={anchor}>
      {value}
    </text>
  );
  return (
    <svg
      aria-hidden="true"
      data-axis=""
      className="sticky z-[3] col-start-2 row-start-1 block bg-background fill-muted-foreground text-[10.5px]"
      style={{ top }}
      width={scale.width + 2 * EDGE}
      height={height}
    >
      {dated && dayLabels(labels).map((label) => text(label, 11))}
      {labels.map((label) => text(label, height - 9))}
      {past !== null && (
        <path
          d={`M${EDGE + scale.x(past) - 4} ${height - 6}h8l-4 5z`}
          style={{ fill: 'var(--foreground)' }}
        />
      )}
    </svg>
  );
});

type LayerProps = { map: ActivityMap; scale: TimeScale; rows: readonly Row[]; height: number };

const Backdrop = memo(function Backdrop({ map, scale, rows, height }: LayerProps) {
  const width = scale.width + 2 * EDGE;
  const middle = managerHeight(rows, height) / 2;
  const pattern = useId().replace(/\W/g, '');
  const start = scale.time(0),
    end = scale.time(scale.width);
  return (
    <>
      <Idle id={pattern} />
      {scale.ticks.map(({ x, time }) => (
        <line key={time} x1={EDGE + x} x2={EDGE + x} y1="0" y2={height} stroke="var(--border)" strokeDasharray="2 4" />
      ))}
      {scale.breaks.map(({ x, width: size }) => (
        <rect
          key={x}
          data-break=""
          x={EDGE + x + Math.min(3, size / 8)}
          y="0"
          width={size - 2 * Math.min(3, size / 8)}
          height={height}
          fill={`url(#${pattern})`}
        />
      ))}
      {rows.map((row) =>
        rowTone(row) ? (
          <rect
            key={row.key}
            data-tint={rowStates(row)[0]}
            x="0"
            y={row.top}
            width={width}
            height={row.height}
            fill={rowTone(row)}
            opacity=".1"
          />
        ) : null,
      )}
      {[0, ...rows.map(({ top }) => top)].map((top) => (
        <line key={top} x1="0" x2={width} y1={top + 0.5} y2={top + 0.5} stroke="var(--border)" />
      ))}
      {map.manager.map(({ from, to }, index) =>
        to < start || from > end ? null : (
          <line
            key={index}
            data-manager=""
            x1={EDGE + scale.x(from)}
            x2={EDGE + scale.x(to)}
            y1={middle}
            y2={middle}
            stroke={MUTED}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        ),
      )}
    </>
  );
});

const managerHeight = (rows: readonly Row[], height: number) => rows[0]?.top ?? height;

type Stretch = { from: number; to: number; tracks: Track[] };

/** Neighbouring tracks of one lane as one stretch, in pixels. */
function stretches(lane: Lane, at: number, scale: TimeScale): Stretch[] {
  const found: Stretch[] = [];
  for (const track of laneTracks(lane, at)) {
    const last = found.at(-1);
    if (last?.tracks.at(-1)!.to === track.from) {
      last.tracks.push(track);
      last.to = EDGE + scale.x(track.to);
    } else found.push({ from: EDGE + scale.x(track.from), to: EDGE + scale.x(track.to), tracks: [track] });
  }
  const start = startedAt(lane);
  if (!found.length && start !== null) {
    const x = EDGE + scale.x(start);
    found.push({ from: x - DOT, to: x + DOT, tracks: [] });
  }
  return found.map((stretch) => ({ ...stretch, to: Math.max(stretch.to, stretch.from + MIN_BAR) }));
}

function Arrow({ kind, x: exact, from, to }: { kind: 'launch' | 'delivery'; x: number; from: number; to: number }) {
  // In the middle of a pixel a thin line stays sharp.
  const x = Math.floor(exact) + 0.5;
  const tail = to > from ? to - 4 : to + 4;
  return (
    <path
      data-link={kind}
      d={`M${x} ${from}V${to}M${x - 3} ${tail}L${x} ${to}L${x + 3} ${tail}`}
      stroke={kind === 'launch' ? 'var(--foreground)' : ACTIVITY_COLORS.ok}
      strokeWidth="1"
      fill="none"
    />
  );
}

/** The outline of one run and its links with the Manager. */
const Highlight = memo(function Highlight({ map, scale, rows, height, runId }: LayerProps & { runId: string }) {
  const places = rows.flatMap(({ blocks }) => blocks.filter(({ lane }) => lane.run.id === runId));
  // The row of the run itself comes after the row of its group.
  const place = places.at(-1);
  if (!place) return null;
  const { lane } = place;
  const manager = managerHeight(rows, height) / 2,
    worker = place.y - BLOCK / 2 - 2;
  return (
    <g data-highlight={runId} pointerEvents="none">
      {launchTimes(lane).map((time, order) => (
        <Arrow key={`l${order}`} kind="launch" x={EDGE + scale.x(time)} from={manager + 4} to={worker} />
      ))}
      {lane.deliveries.map((time, order) => (
        <Arrow key={`d${order}`} kind="delivery" x={EDGE + scale.x(time) + 2} from={worker} to={manager + 5} />
      ))}
      {places.flatMap(({ y }) =>
        stretches(lane, map.at, scale).map(({ from, to }) => (
          <rect
            key={`${y} ${from}`}
            data-outline=""
            x={from - 1}
            y={y - LINE / 2}
            width={to - from + 2}
            height={LINE}
            rx="5"
            fill="none"
            stroke="var(--foreground)"
            strokeWidth="1.5"
          />
        )),
      )}
    </g>
  );
});

function MarkBadge({ mark, x, y }: { mark: Mark; x: number; y: number }) {
  const failed = mark.kind === 'fail';
  return (
    <g data-mark={mark.kind} transform={`translate(${x} ${y})`}>
      <circle r="7" fill={failed ? '#b93e55' : '#a96c08'} stroke="var(--background)" strokeWidth="1.5" />
      <path
        d={failed ? 'M-2.4 -2.4L2.4 2.4M2.4 -2.4L-2.4 2.4' : 'M0 -3.4V.8M0 3.4v.1'}
        stroke="#fff"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </g>
  );
}

/** Room for the number of a run: six pixels per digit and the ends of the bar. */
const numberWidth = (value: number) => 8 + 6 * String(value).length;

/** The length of the stretch in words, where no bar, break or line of the moment is in its way. */
function lengthText(lane: Lane, stretch: Stretch, taken: readonly (readonly [number, number])[], t: Translate) {
  const { from, to, tracks } = stretch;
  // Without a known end the length is not a fact.
  if (!tracks.length || tracks.at(-1)!.kind === 'lost' || lane.intervals.at(-1)?.unconfirmed) return null;
  const text = duration(tracks.at(-1)!.to - tracks[0].from, t);
  const x = to + (lane.state === 'fail' ? 11 : 6);
  const end = x + text.length * 6 + 4;
  return taken.every(([start, stop]) => stop <= from + 1 || start === from || start >= end) ? { x, text } : null;
}

type BarsProps = { taken: readonly (readonly [number, number])[]; block: Block; numbered: boolean; title: string; map: ActivityMap; scale: TimeScale };

function Bars({ taken, block: { lane, number, y }, numbered, title, map, scale }: BarsProps) {
  const t = useTranslate();
  return (
    <g data-lane={lane.run.id} data-pick={lane.run.id} className="cursor-pointer">
      <desc>{title}</desc>
      {stretches(lane, map.at, scale).map((stretch) => {
        const { from, tracks } = stretch;
        const length = lengthText(lane, stretch, taken, t);
        const bars = tracks.map((track) => ({
          kind: track.kind,
          x: EDGE + scale.x(track.from) + 1,
          width: scale.x(track.to) - scale.x(track.from) - 2,
        }));
        const place = numbered
          ? bars.find(({ kind, width }) => (kind === 'run' || kind === 'old') && width >= numberWidth(number))
          : undefined;
        return (
          <g key={from}>
            {!bars.length && (
              <circle cx={from + DOT} cy={y} r={DOT - 0.75} fill="none" stroke={MUTED} strokeWidth="1.5" />
            )}
            {bars.map((bar, index) => (
              <TrackBar key={index} y={y} {...bar} />
            ))}
            {place && (
              <text
                data-number=""
                x={place.x + 4}
                y={y + 3.5}
                className="text-[10px] font-semibold"
                fill={place.kind === 'run' ? '#fff' : '#111'}
              >
                {number}
              </text>
            )}
            {length && (
              <text data-length="" x={length.x} y={y + 4} className="text-[10.5px]" fill={MUTED}>
                {length.text}
              </text>
            )}
          </g>
        );
      })}
      {map.marks.map((mark) =>
        mark.runId === lane.run.id && mark.from > 0 ? (
          <MarkBadge
            key={`${mark.kind} ${mark.from}`}
            mark={mark}
            x={EDGE + (scale.x(mark.from) + scale.x(mark.to)) / 2}
            y={y}
          />
        ) : null,
      )}
    </g>
  );
}

/** Pixels around a bar in which a click still selects its run. */
const REACH = 4;

const Tracks = memo(function Tracks({ map, scale, rows, dated }: LayerProps & { dated: boolean }) {
  const t = useTranslate();
  const title = ({ kind }: Row, { lane, number }: Block) => {
    const { name, model, reasoning, fallback } = lane.run;
    const start = startedAt(lane);
    const run = kind !== 'agent' && fill(t('Run {n}'), { n: number });
    return [name, run, start !== null && dateClock(start, dated), model, fallback && t('fallback model'), reasoning].filter(Boolean).join(' · ');
  };
  const line = EDGE + scale.x(map.at);
  const limits = [[line, Infinity], ...scale.breaks.map(({ x, width }) => [EDGE + x, EDGE + x + width])] as [number, number][];
  /** What a text on the line `y` must not cover. */
  const taken = (row: Row, y: number) => [
    ...limits,
    ...row.blocks.flatMap((block) =>
      block.y === y ? stretches(block.lane, map.at, scale).map(({ from, to }) => [from, to] as const) : [],
    ),
  ];
  return (
    <>
      {/* Below all bars, so that the reach of a run never covers its neighbour. */}
      {rows.flatMap(({ key, blocks }) =>
        blocks.flatMap(({ lane, y }) =>
          stretches(lane, map.at, scale).map(({ from, to }) => (
            <rect
              key={`${key} ${lane.run.id} ${from}`}
              data-pick={lane.run.id}
              className="cursor-pointer"
              x={from - REACH}
              y={y - LINE / 2}
              width={to - from + 2 * REACH}
              height={LINE}
              fill="transparent"
            />
          )),
        ),
      )}
      {rows.flatMap((row) =>
        row.blocks.map((block) => (
          <Bars
            key={`${row.key} ${block.lane.run.id}`}
            taken={taken(row, block.y)}
            block={block}
            numbered={row.kind === 'group'}
            title={title(row, block)}
            map={map}
            scale={scale}
          />
        )),
      )}
    </>
  );
});

type PlotProps = LayerProps & {
  ref: Ref<SVGSVGElement>;
  /** The time of the present. */
  now: number;
  past: number | null;
  steps: readonly number[];
  valueText: string;
  dated: boolean;
  selected: string | null;
  onMoment(moment: number | null): void;
  onSelect(runId: string): void;
};

const pickedRun = ({ target }: MouseEvent) =>
  (target as Element).closest('[data-pick]')?.getAttribute('data-pick') ?? null;

/** Pixels before the present in which a click still selects the present. */
const PRESENT_REACH = 4;

export function Plot(props: PlotProps) {
  const { ref, map, scale, rows, height, now, past, steps, valueText, dated, selected, onMoment, onSelect } = props;
  const t = useTranslate();
  const [hovered, setHovered] = useState<string | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const pointed =
    pointer &&
    rows
      .flatMap((row) => row.blocks.map((block) => ({ row, block })))
      .find(({ block }) => block.lane.run.id === hovered);
  const layer = { map, scale, rows, height };
  const line = EDGE + scale.x(map.at);

  function pick(event: MouseEvent<SVGSVGElement>) {
    const run = pickedRun(event);
    if (run !== null) return onSelect(run);
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left - EDGE;
    const present = !steps.length || x >= scale.x(now) - PRESENT_REACH;
    onMoment(present ? null : Math.max(steps[0], Math.round(scale.time(x))));
  }
  function step(event: KeyboardEvent<SVGSVGElement>) {
    const targets: Record<string, number | null | undefined> = {
      ArrowLeft: steps.filter((time) => past === null || time < past).at(-1),
      ArrowRight: past === null ? null : (steps.find((time) => time > past) ?? null),
      Home: steps[0],
      End: null,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    const target = targets[event.key];
    if (target !== undefined) onMoment(target);
  }
  return (
    <>
      <svg
        ref={ref}
        role="slider"
        tabIndex={0}
        aria-label={t('Shown moment')}
        aria-valuemin={steps[0] ?? now}
        aria-valuemax={now}
        aria-valuenow={map.at}
        aria-valuetext={valueText}
        className="col-start-2 row-start-2 block cursor-crosshair [&:not(:focus-visible)]:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        width={scale.width + 2 * EDGE}
        height={height}
        onClick={pick}
        onKeyDown={step}
        onMouseOver={(event) => setHovered(pickedRun(event))}
        onPointerMove={({ pointerType, clientX, clientY }: PointerEvent) =>
          setPointer(pointerType === 'touch' ? null : { x: clientX, y: clientY })
        }
        onMouseLeave={() => {
          setHovered(null);
          setPointer(null);
        }}
      >
        <Backdrop {...layer} />
        <Tracks {...layer} dated={dated} />
        {hovered !== null && hovered !== selected && <Highlight {...layer} runId={hovered} />}
        {selected !== null && <Highlight {...layer} runId={selected} />}
        <line
          data-moment=""
          x1={line}
          x2={line}
          y1="0"
          y2={height}
          stroke="var(--foreground)"
          strokeWidth={past === null ? 1 : 1.6}
          opacity={past === null ? 0.5 : 1}
        />
      </svg>
      {pointed && (
        <AgentTip
          lane={pointed.block.lane}
          number={pointed.row.kind === 'agent' ? null : pointed.block.number}
          dated={dated}
          {...pointer!}
        />
      )}
    </>
  );
}
