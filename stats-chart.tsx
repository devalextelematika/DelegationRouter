import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AxisBottom, AxisLeft } from '@visx/axis';
import { Group } from '@visx/group';
import { scaleBand, scaleLinear } from '@visx/scale';
import { BarStack } from '@visx/shape';
import { ACTIVITY_COLORS } from './state-icon.js';
import { bins, startOf, type Bin, type StatRun } from './stats-model.js';
import { useStatsText } from './stats-text.js';

export const STAT_COLORS = {
  done: ACTIVITY_COLORS.run,
  bad: ACTIVITY_COLORS.lost,
  other: 'color-mix(in oklab, var(--muted-foreground) 55%, var(--background))',
} as const;
type Series = keyof typeof STAT_COLORS;
const SERIES: Series[] = ['done', 'bad', 'other'];
const LEFT = 30;

function useWidth() {
  const ref = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setWidth(Math.floor(ref.current?.clientWidth ?? 0)),
      observer = new ResizeObserver(measure);
    measure();
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}
function roundedTop(x: number, y: number, width: number, height: number) {
  const r = Math.min(4, height, width / 2);
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

/** Runs by day or, when days do not fit, by weeks. A column opens its runs. */
export function DaysChart({
  runs,
  from,
  to,
  undated = 0,
  height = 190,
  onOpen,
}: {
  runs: readonly StatRun[];
  from: number;
  to: number;
  undated?: number;
  height?: number;
  onOpen: (bin: Bin) => void;
}) {
  const { t, say, number, date } = useStatsText();
  const [ref, width] = useWidth(),
    [at, setAt] = useState<number | null>(null),
    [table, showTable] = useState(false),
    status = useId();
  const limit = Math.max(8, Math.floor((width - LEFT) / 8)),
    { days, columns } = useMemo(() => bins(runs, from, to, limit), [runs, from, to, limit]);
  const texts: Record<Series, string> = {
    done: t('Without a failure'),
    bad: t('Failed or stopped'),
    other: t('Running or unknown'),
  };
  const bottom = height - 26,
    most = Math.max(4, ...columns.map((bin) => bin.all));
  const x = scaleBand({
      domain: columns.map((bin) => bin.from),
      range: [LEFT, Math.max(LEFT + 1, width)],
      paddingInner: 0.22,
      paddingOuter: 0.1,
    }),
    y = scaleLinear({ domain: [0, most], range: [bottom, 8], nice: 4 }),
    ticks = y.ticks(4).filter(Number.isInteger),
    bar = Math.min(24, x.bandwidth()),
    labelStep = Math.max(1, Math.ceil(columns.length / Math.max(2, Math.floor((width - LEFT) / 64))));
  const name = (bin: Bin) => (bin.from === startOf(bin.to) ? date(bin.from) : `${date(bin.from)} – ${date(bin.to)}`),
    present = SERIES.filter((key) => key === 'done' || columns.some((bin) => bin[key] > 0)),
    current = at === null ? null : (columns[Math.min(at, columns.length - 1)] ?? null),
    center = current ? x(current.from)! + x.bandwidth() / 2 : 0;
  const title = days === 1 ? t('Runs by day') : say('Runs by day, one column is {n} days', { n: days });
  function onKeyDown(event: KeyboardEvent) {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (move) {
      event.preventDefault();
      setAt((index) =>
        Math.max(0, Math.min(columns.length - 1, (index ?? (move > 0 ? -1 : columns.length)) + move)),
      );
    } else if (event.key === 'Enter' && current?.all) onOpen(current);
    else if (event.key === 'Escape' && current) {
      event.preventDefault();
      setAt(null);
    }
  }
  return (
    <section className="min-w-0 rounded-lg border border-border p-4">
      <header className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className="mr-auto text-sm font-medium">{title}</h3>
        {present.length > 1 ? (
          <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
            {present.map((key) => (
              <span key={key} className="inline-flex items-center gap-1.5">
                <i aria-hidden="true" className="size-2.5 rounded-xs" style={{ background: STAT_COLORS[key] }} />
                {texts[key]}
              </span>
            ))}
          </span>
        ) : null}
        <button
          type="button"
          aria-expanded={table}
          className="rounded-sm bg-transparent text-xs font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => showTable(!table)}
        >
          {table ? t('Show chart') : t('Show table')}
        </button>
      </header>
      <div ref={ref} className="relative min-w-0">
        {table ? (
          <div className="max-h-56 overflow-auto">
            <table className="w-full border-collapse text-left text-xs" aria-label={title}>
              <thead className="text-muted-foreground">
                <tr>
                  <th scope="col" className="px-2 py-1 font-medium">
                    {t('Days')}
                  </th>
                  {SERIES.map((key) => (
                    <th key={key} scope="col" className="px-2 py-1 text-right font-medium">
                      {texts[key]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {[...columns].reverse().map((bin) => (
                  <tr key={bin.from}>
                    <td className="px-2 py-1">{name(bin)}</td>
                    {SERIES.map((key) => (
                      <td key={key} className="px-2 py-1 text-right tabular-nums">
                        {number(bin[key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : width > 0 ? (
          <>
            <svg
              width={width}
              height={height}
              tabIndex={0}
              role="group"
              aria-label={`${title}. ${t('Arrow keys choose a column, Enter opens its runs.')}`}
              aria-describedby={status}
              className="block overflow-visible rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              onKeyDown={onKeyDown}
              onBlur={() => setAt(null)}
              onPointerLeave={() => setAt(null)}
            >
              {ticks.map((tick) => (
                <line
                  key={tick}
                  x1={LEFT}
                  x2={width}
                  y1={y(tick) + 0.5}
                  y2={y(tick) + 0.5}
                  stroke={tick ? 'var(--border)' : 'var(--input)'}
                />
              ))}
              {current ? (
                <rect
                  x={x(current.from)! - (x.step() - x.bandwidth()) / 2}
                  y={4}
                  width={x.step()}
                  height={bottom - 4}
                  rx={3}
                  fill="var(--foreground)"
                  opacity={0.07}
                />
              ) : null}
              <BarStack<Bin, Series, typeof x, typeof y>
                data={columns}
                keys={SERIES}
                x={(bin) => bin.from}
                xScale={x}
                yScale={y}
                color={(key) => STAT_COLORS[key]}
              >
                {(stacks) =>
                  stacks.map((stack) => (
                    <Group key={stack.key}>
                      {stack.bars
                        .filter((part) => part.height > 0)
                        .map((part) => {
                          const bin = part.bar.data,
                            above = stack.key === 'done' ? bin.bad + bin.other : stack.key === 'bad' ? bin.other : 0,
                            left = part.x + (part.width - bar) / 2,
                            gap = above ? Math.min(2, part.height / 2) : 0;
                          return (
                            <path
                              key={part.index}
                              fill={part.color}
                              d={
                                above
                                  ? `M${left},${part.y + gap}h${bar}v${part.height - gap}h${-bar}Z`
                                  : roundedTop(left, part.y, bar, part.height)
                              }
                            />
                          );
                        })}
                    </Group>
                  ))
                }
              </BarStack>
              <AxisLeft
                left={LEFT - 4}
                scale={y}
                hideTicks
                hideAxisLine
                tickValues={ticks}
                tickFormat={(value) => number(Number(value))}
                tickLabelProps={() => ({ fill: 'var(--muted-foreground)', fontSize: 11, textAnchor: 'end', dy: '.33em' })}
              />
              <AxisBottom
                top={bottom}
                scale={x}
                hideTicks
                hideAxisLine
                tickValues={columns.map((bin) => bin.from).filter((_, i) => (columns.length - 1 - i) % labelStep === 0)}
                tickFormat={(value) => date(Number(value))}
                tickLabelProps={(_, index, all) => {
                  // The last label must not leave the chart when its column is narrow.
                  const last = index === all.length - 1 && columns.length > 12;
                  return {
                    fill: 'var(--muted-foreground)',
                    fontSize: 11,
                    textAnchor: last ? 'end' : 'middle',
                    dx: last ? x.bandwidth() / 2 : 0,
                    dy: '.4em',
                  };
                }}
              />
              {columns.map((bin, index) => (
                <rect
                  key={bin.from}
                  data-day={index}
                  x={x(bin.from)! - (x.step() - x.bandwidth()) / 2}
                  y={0}
                  width={x.step()}
                  height={height}
                  fill="transparent"
                  className={bin.all ? 'cursor-pointer' : undefined}
                  onPointerMove={() => setAt(index)}
                  onClick={() => bin.all && onOpen(bin)}
                />
              ))}
            </svg>
            {current ? (
              <div
                className="pointer-events-none absolute top-1 z-10 flex min-w-40 flex-col gap-0.5 rounded-md border border-border bg-background px-2.5 py-2 text-xs shadow-md"
                style={
                  center > width / 2
                    ? { right: width - center + x.step() / 2 + 6 }
                    : { left: center + x.step() / 2 + 6 }
                }
              >
                <strong className="font-medium">{name(current)}</strong>
                {current.all ? (
                  SERIES.filter((key) => current[key]).map((key) => (
                    <span key={key} className="flex items-center gap-1.5 text-muted-foreground">
                      <i aria-hidden="true" className="h-0.5 w-2.5 rounded-xs" style={{ background: STAT_COLORS[key] }} />
                      {texts[key]}: <span className="text-foreground tabular-nums">{number(current[key])}</span>
                    </span>
                  ))
                ) : (
                  <span className="text-muted-foreground">{t('No runs')}</span>
                )}
              </div>
            ) : null}
          </>
        ) : null}
        <p id={status} role="status" className="sr-only">
          {current && !table ? `${name(current)}. ${t('Runs')}: ${number(current.all)}. ${texts.bad}: ${number(current.bad)}` : ''}
        </p>
      </div>
      {undated ? (
        <p className="mt-2 text-xs text-muted-foreground">{say('Runs without a readable date are not on the chart: {n}', { n: undated })}</p>
      ) : null}
    </section>
  );
}
