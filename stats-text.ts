import { useSettings } from '@get-bb/plugin-sdk/app';
import { useTranslate } from './language.js';
import { NONE, type Access, type AgentRow, type Filters, type StatRun } from './stats-model.js';
import type { StatCatalogue } from './project-access.js';
import { dayName, duration, fill, shortDay } from './time-text.js';

/* English texts are translation keys. Counts follow a colon, so no language needs plural forms. */
export const periodTexts: Record<Filters['period'], string> = {
  '1': 'Today',
  '7': '7 days',
  '30': '30 days',
  '90': '90 days',
  all: 'All time',
  custom: 'Own dates',
};
export const outcomeTexts: Record<StatRun['outcome'] | 'bad', string> = {
  done: 'Finished',
  bad: 'Failed or stopped',
  failed: 'Failed',
  stopped: 'Stopped',
  running: 'Running',
  unknown: 'Outcome unknown',
  unconfirmed: 'Start not confirmed',
};
export const answerTexts: Record<NonNullable<StatRun['answer']>, string> = {
  accepted: 'Answer accepted',
  rejected: 'Answer rejected',
  unread: 'Answer not read',
};
const accessTexts: Record<NonNullable<Access>, string> = {
  profile_off: 'Profile is off',
  model_not_configured: 'Model not chosen',
  not_assigned: 'Not connected to the project',
  project_closed: 'Router is closed in the project',
  projects_closed: 'Router is closed in all its projects',
  unavailable: 'Launch is blocked by other settings',
};
export function accessText(access: Access, deleted = false) {
  if (deleted) return 'Profile deleted';
  if (access === undefined) return 'Availability unknown';
  return access === null ? 'Can be launched now' : accessTexts[access];
}

/** Words and numbers in the language of the plugin. */
export function useStatsText() {
  const t = useTranslate(),
    { values } = useSettings();
  const language = values?.language === 'ru' ? 'ru' : 'en',
    format = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const number = (value: number) => format.format(value);
  return {
    t,
    language,
    number,
    say: (text: string, values: Record<string, string | number>) => fill(t(text), values),
    /** null when there is nothing to divide by. */
    percent: (part: number, whole: number) => (whole ? `${number((part / whole) * 100)} %` : '–'),
    /** Rounded amounts for tokens. */
    amount: (value: number | null) =>
      value === null
        ? '–'
        : value >= 1e6
          ? fill(t('{n}M'), { n: number(value / 1e6) })
          : value >= 1e4
            ? fill(t('{n}K'), { n: number(Math.round(value / 1e3)) })
            : value >= 1e3
              ? fill(t('{n}K'), { n: number(value / 1e3) })
              : number(Math.round(value)),
    time: (ms: number | null) => (ms === null ? '–' : duration(ms, t)),
    date: (time: number) => shortDay(time, language),
    when: (time: number) => dayName(time, language, t),
  };
}
export type StatsText = ReturnType<typeof useStatsText>;

export function emptyText(row: Pick<AgentRow, 'empty' | 'lastEver'>, { t, say, when }: StatsText) {
  if (row.empty === 'never') return t('Never launched');
  if (row.empty === 'filters') return t('No runs with these filters');
  return row.lastEver === null ? t('No runs in this period') : say('No runs in this period, last: {day}', { day: when(row.lastEver) });
}
export function projectName(id: string, catalogue: StatCatalogue | null, t: StatsText['t']) {
  if (id === NONE) return t('Project not recorded');
  return catalogue?.projects.find((project) => project.id === id)?.name ?? `${t('Project not found')} …${id.slice(-4)}`;
}
export const modelName = (id: string, t: StatsText['t']) => (id === NONE ? t('Model not recorded') : id);
