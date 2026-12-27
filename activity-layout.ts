import { ACTIVITY_COLORS } from './activity-icons.js';
import type { ActivityMap, Lane, LaneState, TimeScale } from './activity-types.js';

/** Lane colours. Finished lanes have none. */
export const TONES: Partial<Record<LaneState, string>> = {
  run: ACTIVITY_COLORS.run,
  wait: ACTIVITY_COLORS.wait,
  lost: ACTIVITY_COLORS.lost,
  start: 'var(--muted-foreground)',
};

/** The ledger gives 0 for an unreadable time. */
export const recordedAt = ({ run }: Lane) => (run.createdAt > 0 ? run.createdAt : null);
export const startedAt = (lane: Lane) => lane.launches[0] ?? recordedAt(lane);

export type TrackKind = 'run' | 'old' | 'wait' | 'quiet' | 'lost';
export type Track = { from: number; to: number; kind: TrackKind };

/** Only the current stretch of a working agent is blue; a wait inside it does not split it. */
export function laneTracks(lane: Lane, at: number): Track[] {
  const { intervals, state } = lane;
  let current = intervals.length;
  if (state === 'run' && intervals.at(-1)?.open) {
    current -= 1;
    while (current > 0 && intervals[current - 1].to === intervals[current].from) current -= 1;
  }
  const tracks = intervals.map(({ from, to, kind }, index): Track => ({
    from,
    to,
    kind: kind !== 'run' ? kind : index >= current ? 'run' : 'old',
  }));
  const last = intervals.at(-1)?.to ?? startedAt(lane);
  if (state === 'lost' && last !== null && last < at) tracks.push({ from: last, to: at, kind: 'lost' });
  return tracks;
}

/** How many agents worked, from every change of that number on. A wait for the user is not work. */
export function concurrency({ lanes }: ActivityMap) {
  const changes = lanes
    .flatMap(({ intervals }) => intervals)
    .filter(({ kind }) => kind !== 'wait')
    .flatMap(({ from, to }) => [[from, 1], [to, -1]] as const)
    .sort((a, b) => a[0] - b[0]);
  const counts = new Map<number, number>();
  let count = 0;
  for (const [time, change] of changes) counts.set(time, (count += change));
  return [...counts].map(([time, count]) => ({ time, count }));
}

/** The height of a bar and of the line it stands on. */
export const BLOCK = 14;
export const LINE = 18;
/** The shortest bar that is still visible. */
export const MIN_BAR = 3;
/** Half of the sign that stands for a run without known work. */
export const DOT = 4;
const RUN_ROW = 28;

export type Block = {
  lane: Lane;
  /** The place of the run among the runs of its profile, the same at every moment. */
  number: number;
  /** The middle of its line. */
  y: number;
};

/** `agent`: a profile with one run, `group`: all runs of a profile, `run`: one run of an open group. */
export type Row = {
  key: string;
  kind: 'agent' | 'group' | 'run';
  blocks: Block[];
  /** The latest shown run of the profile. */
  latest: Lane;
  top: number;
  height: number;
};

const ACTIVE: LaneState[] = ['run', 'wait', 'lost', 'start'];

/** The active states of the row, or the state of its latest run. */
export function rowStates({ blocks }: Row): LaneState[] {
  const active = ACTIVE.filter((state) => blocks.some(({ lane }) => lane.state === state));
  return active.length ? active : [blocks.at(-1)!.lane.state];
}
export const rowTone = (row: Row) => TONES[rowStates(row)[0]];

/** The runs of every profile, both in the order of launch. */
export function byProfile(lanes: readonly Lane[]) {
  const profiles = new Map<string, Lane[]>();
  for (const lane of lanes) {
    const known = profiles.get(lane.run.name);
    if (known) known.push(lane);
    else profiles.set(lane.run.name, [lane]);
  }
  return profiles;
}

function pixelSpans(lane: Lane, at: number, scale: TimeScale) {
  const spans = laneTracks(lane, at).map(({ from, to }) => [scale.x(from), scale.x(to)]);
  // At a past moment a turn without a known end is drawn up to that moment.
  if (spans.length && lane.intervals.at(-1)?.unconfirmed) spans.at(-1)![1] = scale.x(at);
  const start = startedAt(lane);
  if (!spans.length && start !== null) spans.push([scale.x(start) - DOT, scale.x(start) + DOT]);
  return spans.map(([from, to]) => [from, Math.max(to, from + MIN_BAR)] as const);
}

/** The first line on which the bars of a run cover no other bar. */
function lineNumbers(lanes: readonly Lane[], at: number, scale: TimeScale | null) {
  const lines: (readonly [number, number])[][] = [];
  return lanes.map((lane) => {
    const spans = scale ? pixelSpans(lane, at, scale) : [];
    const free = lines.findIndex((line) =>
      spans.every(([from, to]) => line.every(([start, end]) => to <= start || end <= from)),
    );
    const index = free < 0 ? lines.length : free;
    (lines[index] ??= []).push(...spans);
    return index;
  });
}

type Options = {
  /** It fixes the lines and the numbers, so that selecting a moment does not move the bars. */
  present: ActivityMap;
  map: ActivityMap;
  scale: TimeScale | null;
  /** The height of the Manager row and the least height of a profile. */
  row: number;
  /** Names of the open groups. */
  open: ReadonlySet<string>;
};

/** The rows below the Manager. */
export function mapRows({ present, map, scale, row, open }: Options): Row[] {
  const shown = new Map(map.lanes.map((lane) => [lane.run.id, lane]));
  const rows: Row[] = [];
  let top = row;
  const add = (part: Omit<Row, 'top'>) => {
    rows.push({ ...part, top });
    top += part.height;
  };
  for (const [name, all] of byProfile(present.lanes)) {
    const lines = lineNumbers(all, present.at, scale);
    const count = Math.max(...lines) + 1;
    const height = Math.max(row, count * LINE + 10);
    const blocks = all.flatMap(({ run }, index): Block[] => {
      const lane = shown.get(run.id);
      const y = top + height / 2 + (lines[index] - (count - 1) / 2) * LINE;
      return lane ? [{ lane, number: index + 1, y }] : [];
    });
    if (!blocks.length) continue;
    const latest = blocks.at(-1)!.lane;
    const group = all.length > 1;
    add({ key: name, kind: group ? 'group' : 'agent', blocks, latest, height });
    if (group && open.has(name))
      for (const block of blocks)
        add({
          key: block.lane.run.id,
          kind: 'run',
          blocks: [{ ...block, y: top + RUN_ROW / 2 }],
          latest,
          height: RUN_ROW,
        });
  }
  return rows;
}

/** The row that shows the run in most detail. */
export const rowOf = (rows: readonly Row[], runId: string | null) =>
  rows.filter(({ blocks }) => blocks.some(({ lane }) => lane.run.id === runId)).at(-1);
