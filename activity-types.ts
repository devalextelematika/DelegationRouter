/** Contract between the activity ledger, model, data source and view. No runtime code. */

import type { UsedFallback } from './fallback-text.js';

export type ActivityRun = {
  id: string;
  workerId: string | null;
  name: string;
  model: string | null;
  reasoning: string | null;
  serviceTier: string | null;
  /** The base model that this run replaced, and why. */
  fallback: UsedFallback | null;
  /** Epoch milliseconds. */
  createdAt: number;
  executionState: string;
  resultState: string;
  /** The result was returned to the Manager by a tool call. */
  issued: boolean;
  /** How the turn ended that the record describes. */
  outcome: TurnOutcome | null;
  result: string | null;
  diagnostic: string | null;
};

export type TurnOutcome = {
  status: string;
  /** The seq of its `turn/completed` event. */
  seq: number;
  /** No earlier than the change of the thread status by this turn. Epoch milliseconds. */
  at: number;
};

/** The part of a stored BB thread event the map relies on. */
export type ActivityEvent = {
  threadId: string;
  seq: number;
  createdAt: number;
  type: string;
  data: Record<string, unknown>;
  scope: { kind: string; turnId?: string };
};

/** The part of a sidebar thread the map relies on. BB may add status values. */
export type LiveThread = {
  id: string;
  status: string;
  runtimeStatus: string;
  queuedWork: string;
  hasPendingInteraction: boolean;
  activity: { backgroundAgents: number };
  /** Epoch milliseconds, 0 when BB does not tell. */
  statusChangedAt: number;
};

export type LaneState = 'start' | 'run' | 'wait' | 'lost' | 'done' | 'fail' | 'unknown';
/** Why a lane waits, or how it ended. The view translates it. */
export type LaneReason =
  | 'approval'
  | 'queue'
  | 'background'
  | 'failed'
  | 'stopped'
  | 'host-lost'
  | 'not-started'
  /** The turn completed, but the Router did not accept its result. */
  | 'rejected';

export type Interval = {
  from: number;
  to: number;
  kind: 'run' | 'wait' | 'quiet';
  /** Still open at the shown moment. */
  open: boolean;
  /** The turn has no recorded end, although BB reports the thread as free. */
  unconfirmed?: boolean;
};

export type Lane = {
  run: ActivityRun;
  state: LaneState;
  reason: LaneReason | null;
  intervals: Interval[];
  /** Messages the Manager sent to the Worker, the launch first. */
  launches: number[];
  /** Proven deliveries of an outcome to the Manager. */
  deliveries: number[];
  error: string | null;
  task: string | null;
  lastEventAt: number | null;
  /** The time of the last event if it is an action; null while the actions are not read. */
  lastActionAt: number | null;
  /** The Router record, with its result, describes the last turn. */
  settled: boolean;
  /** The end of the turn that the Router record describes. */
  recordedEnd: number | null;
  /** The Router still counts this run against the profile limit. */
  occupied: boolean;
};

export type Mark = {
  runId: string;
  kind: 'fail' | 'wait' | 'quiet';
  /** Why a run failed. */
  reason: LaneReason | null;
  from: number;
  to: number;
  open: boolean;
};

export type ActivityMap = {
  /** The shown moment. */
  at: number;
  /** True for the present, false for a selected past moment. */
  live: boolean;
  manager: Interval[];
  lanes: Lane[];
  marks: Mark[];
};

export type ActivityInput = {
  managerId: string;
  /** Oldest first. */
  runs: ActivityRun[];
  /** Per thread, the Manager included. Any order, duplicates allowed. */
  events: Record<string, readonly ActivityEvent[]>;
  /** Worker threads in BB's live list, by thread id. */
  live: Record<string, LiveThread>;
  /** False while the client has no connection to BB or its thread list failed. */
  connected: boolean;
  /** Verified spans without stored events, per thread. */
  silences: Record<string, readonly (readonly [number, number])[]>;
  /** Deliveries proven by a tool answer: run id to times. */
  toolDeliveries: Readonly<Record<string, readonly number[]>>;
  now: number;
};

/** A span between two neighbouring events that still needs a check for other events. */
export type SilenceCandidate = { from: number; to: number; afterSeq: number; beforeSeq: number | null };

export type TimeScale = {
  width: number;
  /** Compressed idle spans, in pixels and milliseconds. */
  breaks: { x: number; width: number; duration: number }[];
  ticks: { x: number; time: number }[];
  x(time: number): number;
  time(x: number): number;
};

/** Everything the map view needs. It reads nothing from BB itself. */
export type ActivityViewProps = {
  /** The shown moment: the present or a selected past one. */
  map: ActivityMap;
  /** The present. It fixes the time scale, so selecting a moment does not move the lanes. */
  present: ActivityMap;
  /** The selected past moment, null for the present. */
  moment: number | null;
  onMoment(moment: number | null): void;
  selected: string | null;
  /** Changes when the selected agent is opened from outside, even if it is the same one. */
  request?: number;
  onSelect(runId: string): void;
  layout: 'panel' | 'page';
  status: 'loading' | 'ready' | 'error';
  connected: boolean;
  /** Some events could not be read or exceed the reading limit. */
  incomplete: boolean;
  /** Only the latest runs are shown. */
  truncated: boolean;
  onRetry(): void;
  onOpenThread(threadId: string): void;
  /** Opens the whole map. Absent on the page itself. */
  onOpenPage?(): void;
};
