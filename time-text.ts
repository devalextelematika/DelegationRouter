import type { useTranslate } from './language.js';

export type Translate = ReturnType<typeof useTranslate>;
const MINUTE = 60_000;

export function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

const twoDigits = (value: number) => String(value).padStart(2, '0');

export function clock(time: number) {
  const date = new Date(time);
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

export const day = (time: number) =>
  new Date(time).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit' });

/** `dated` is set when the work spans several days. */
export const dateClock = (time: number, dated: boolean) =>
  dated ? `${day(time)} ${clock(time)}` : clock(time);

/** The ledger keeps two time formats, both in UTC. */
export const parseTime = (value: string) =>
  Date.parse(/^\d{4}-\d{2}-\d{2} /.test(value) ? value.replace(' ', 'T') + 'Z' : value);

/** A day in words, the year only when it is not the current one. */
export function dayName(time: number, language: string, t: Translate) {
  const date = new Date(time),
    today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  return date.toDateString() === today.toDateString()
    ? t('today')
    : date.toDateString() === yesterday.toDateString()
      ? t('yesterday')
      : shortDay(time, language);
}
export function shortDay(time: number, language: string) {
  const date = new Date(time);
  return date.toLocaleDateString(language, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  });
}
export const startedAt = (time: number, language: string, t: Translate) =>
  `${dayName(time, language, t)}, ${clock(time)}`;

export function duration(ms: number, t: Translate) {
  if (ms < MINUTE) return fill(t('{n} s'), { n: Math.min(59, Math.max(1, Math.round(ms / 1000))) });
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return fill(t('{n} min'), { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return fill(t('{n} d'), { n: Math.round(hours / 24) });
  const rest = minutes % 60;
  return rest ? fill(t('{h} h {n} min'), { h: hours, n: rest }) : fill(t('{n} h'), { n: hours });
}
