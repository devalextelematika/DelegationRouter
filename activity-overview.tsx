import { useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ACTIVITY_COLORS } from './activity-icons.js';
import { concurrency } from './activity-layout.js';
import { clock, dateClock, EDGE, fill, Idle } from './activity-plot.js';
import type { ActivityMap, TimeScale } from './activity-types.js';
import { useTranslate } from './language.js';

const HEIGHT = 40;
/** Pixels around an edge of the window in which it can be dragged. */
const GRIP = 6;
/** The shortest window that can be drawn; a shorter one is a click. */
const LEAST = 6;

export type TimeWindow = readonly [from: number, to: number];
type Pixels = readonly [from: number, to: number];
type Drag = { kind: 'new' | 'move' | 'from' | 'to'; origin: number; start: Pixels; now: Pixels };

type OverviewProps = {
  present: ActivityMap;
  /** The scale of the whole work. */
  scale: TimeScale;
  label: number;
  dated: boolean;
  window: TimeWindow | null;
  /** Without it the strip only shows the load. */
  onWindow?(window: TimeWindow | null): void;
};

/** How many agents worked at the same time, and the window that the map below shows. */
export function Overview({ present, scale, label, dated, window, onWindow }: OverviewProps) {
  const t = useTranslate();
  const pattern = useId().replace(/\W/g, '');
  const [drag, setDrag] = useState<Drag | null>(null);
  const load = concurrency(present);
  const most = Math.max(...load.map(({ count }) => count), 0);
  const { width } = scale;
  const y = (count: number) => HEIGHT - 0.5 - (count / Math.max(1, most)) * (HEIGHT - 9);
  const area = load.map(({ time, count }) => `H${scale.x(time)}V${y(count)}`).join('');
  const chosen: Pixels | null = window && [scale.x(window[0]), scale.x(window[1])];
  const shown = drag ? drag.now : chosen;

  const clamp = (x: number) => Math.min(width, Math.max(0, x));
  function apply([from, to]: Pixels) {
    onWindow!(to - from >= width - 1 ? null : [scale.time(from), scale.time(to)]);
  }
  /** Keeps the length and stops at the ends. */
  const shift = ([from, to]: Pixels, by: number): Pixels => {
    const step = Math.min(width - to, Math.max(-from, by));
    return [from + step, to + step];
  };
  const pointer = (event: PointerEvent<SVGSVGElement>) =>
    clamp(event.clientX - event.currentTarget.getBoundingClientRect().left - EDGE);

  function begin(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const x = pointer(event);
    const near = chosen?.map((edge) => Math.abs(edge - x)) ?? [Infinity, Infinity];
    const kind =
      Math.min(...near) <= GRIP
        ? near[0] < near[1]
          ? 'from'
          : 'to'
        : chosen && x > chosen[0] && x < chosen[1]
          ? 'move'
          : 'new';
    const start: Pixels = kind === 'new' ? [x, x] : chosen!;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({ kind, origin: x, start, now: start });
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    if (!drag) return;
    const x = pointer(event);
    const { kind, origin, start } = drag;
    const fixed = kind === 'new' ? origin : kind === 'from' ? start[1] : start[0];
    setDrag({
      ...drag,
      now: kind === 'move' ? shift(start, x - origin) : [Math.min(fixed, x), Math.max(fixed, x)],
    });
  }
  function end() {
    if (!drag) return;
    setDrag(null);
    if (drag.now[1] - drag.now[0] >= LEAST) apply(drag.now);
    else if (drag.kind === 'new') onWindow!(null);
  }
  function press(event: KeyboardEvent) {
    const [from, to] = chosen ?? [0, width];
    const size = to - from;
    const resize = (next: number) => {
      const least = Math.max(LEAST, next);
      return shift([(from + to - least) / 2, (from + to + least) / 2], 0);
    };
    const targets: Record<string, () => void> = {
      ArrowLeft: () => apply(shift([from, to], -size / 4)),
      ArrowRight: () => apply(shift([from, to], size / 4)),
      '+': () => apply(resize(size / 2)),
      '=': () => apply(resize(size / 2)),
      '-': () => (size * 2 >= width ? onWindow!(null) : apply(resize(size * 2))),
      Escape: () => onWindow!(null),
    };
    if (event.ctrlKey || event.metaKey || event.altKey || !Object.hasOwn(targets, event.key)) return;
    if (event.key === 'Escape' && !chosen) return;
    event.preventDefault();
    targets[event.key]();
  }

  const active = onWindow && {
    tabIndex: 0,
    role: 'group',
    'aria-label': t(
      'Shown part of the work. Plus and minus change its length, the arrow keys move it, Escape shows the whole work.',
    ),
    className:
      'block cursor-crosshair [&:not(:focus-visible)]:outline-none touch-pan-y select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
    onPointerDown: begin,
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: () => setDrag(null),
    onKeyDown: press,
  };
  return (
    <div className="flex shrink-0 items-end pb-1" data-overview="">
      <div className="shrink-0 pr-2 text-[11px] leading-tight text-muted-foreground" style={{ width: label }}>
        <p>{fill(t('At the same time: up to {n}'), { n: most })}</p>
        {onWindow && (
          <p role="status" className="text-foreground">
            {window &&
              `${dateClock(window[0], dated)} – ${dated ? dateClock(window[1], dated) : clock(window[1])}`}
          </p>
        )}
      </div>
      <svg
        width={width + 2 * EDGE}
        height={HEIGHT}
        {...(active ?? { 'aria-hidden': true, className: 'block' })}
      >
        {onWindow && <title>{t('Drag over a part of the work to enlarge it')}</title>}
        <Idle id={pattern} />
        <g transform={`translate(${EDGE})`}>
          <rect width={width} height={HEIGHT} fill="transparent" />
          {scale.breaks.map((gap) => (
            <rect key={gap.x} x={gap.x} width={gap.width} height={HEIGHT} fill={`url(#${pattern})`} />
          ))}
          {load.length > 0 && (
            <path
              data-load=""
              d={`M${scale.x(load[0].time)} ${y(0)}${area}`}
              fill={ACTIVITY_COLORS.run}
              fillOpacity=".25"
              stroke={ACTIVITY_COLORS.run}
            />
          )}
          <line x2={width} y1={y(0)} y2={y(0)} stroke="var(--border)" />
          {present.marks.map(({ runId, kind, from, to }) =>
            from > 0 ? (
              <circle
                key={`${runId} ${kind} ${from}`}
                cx={(scale.x(from) + scale.x(to)) / 2}
                cy="4"
                r="3"
                fill={kind === 'fail' ? ACTIVITY_COLORS.lost : ACTIVITY_COLORS.wait}
              />
            ) : null,
          )}
          {shown && (
            <g data-window="">
              <rect
                className={drag ? undefined : 'cursor-grab'}
                x={shown[0]}
                y="0.5"
                width={shown[1] - shown[0]}
                height={HEIGHT - 1}
                rx="3"
                fill="var(--foreground)"
                fillOpacity=".08"
                stroke="var(--foreground)"
              />
              {shown.map((x, index) => (
                <g key={index} className="cursor-ew-resize">
                  <rect x={x - GRIP} width={2 * GRIP} height={HEIGHT} fill="transparent" />
                  <rect
                    x={x - 1.5}
                    y={HEIGHT / 2 - 7}
                    width="3"
                    height="14"
                    rx="1.5"
                    fill="var(--foreground)"
                  />
                </g>
              ))}
            </g>
          )}
        </g>
      </svg>
    </div>
  );
}
