import type { ReactNode } from 'react';

/** State colours of the map and the run list. Every colour is doubled by an icon and a text. */
export const ACTIVITY_COLORS = {
  run: '#2b7fd6',
  wait: '#ad730e',
  lost: '#c9546a',
  ok: '#2f9a72',
} as const;

const { run, wait, lost } = ACTIVITY_COLORS;
const MUTED = 'var(--muted-foreground)';

export type IconState = 'run' | 'wait' | 'lost' | 'done' | 'fail' | 'start' | 'unknown' | 'quiet' | 'manager';

const SHAPES: Record<IconState, ReactNode> = {
  run: <circle cx="7" cy="7" r="5" fill={run} />,
  wait: <path d="M4.5 3v8M9.5 3v8" stroke={wait} strokeWidth="2.4" />,
  lost: (
    <>
      <circle cx="7" cy="7" r="5.2" stroke={lost} strokeWidth="1.5" strokeDasharray="2.6 2" />
      <path d="M7 4.2v3.4M7 9.6v.2" stroke={lost} strokeWidth="1.6" />
    </>
  ),
  done: <path d="M2.8 7.4l2.8 2.8 5.6-6" stroke={MUTED} strokeWidth="1.6" />,
  fail: <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke={lost} strokeWidth="2" />,
  start: <circle cx="7" cy="7" r="4.2" stroke={MUTED} strokeWidth="1.5" />,
  unknown: <path d="M5 5.2a2 2 0 1 1 2.9 1.8c-.6.3-.9.7-.9 1.3M7 10.8v.1" stroke={MUTED} strokeWidth="1.5" />,
  quiet: <path d="M2 7h2M6 7h2M10 7h2" stroke={wait} strokeWidth="2" />,
  manager: <path d="M7 2.5v4M7 6.5L3 11M7 6.5l4 4.5" stroke={MUTED} strokeWidth="1.5" />,
};

export function StateIcon({ state }: { state: IconState }) {
  return (
    <svg
      aria-hidden="true"
      className="block shrink-0"
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {SHAPES[state]}
    </svg>
  );
}
