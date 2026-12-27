import { useState, type ReactNode } from 'react';
import { Button } from './settings-ui.js';
import {
  dayText,
  modelOf,
  noFilters,
  OUTCOMES,
  PERIODS,
  projectOf,
  rangeOf,
  readDay,
  sameFilters,
  startOf,
  type Filters,
  type Period,
} from './stats-model.js';
import type { StatsData } from './stats-source.js';
import { modelName, outcomeTexts, periodTexts, projectName, useStatsText } from './stats-text.js';

const field =
  'h-8 max-w-52 rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

/** A row of buttons where one is pressed. */
export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full flex-wrap gap-0.5 rounded-md border border-border p-0.5">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={`rounded px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${value === key ? 'bg-muted text-foreground shadow-xs ring-1 ring-border' : 'bg-transparent text-muted-foreground hover:text-foreground'}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** These launches are not counted as runs, so the number is said aloud. */
export function Unconfirmed({ count, onShow }: { count: number; onShow: () => void }) {
  const { t, say, number } = useStatsText();
  if (!count) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {say('Launches without a confirmed start, not counted as runs: {n}', { n: number(count) })}{' '}
      <button
        type="button"
        className="rounded-sm bg-transparent font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onShow}
      >
        {t('Show')}
      </button>
    </p>
  );
}

function Pick<T extends string>({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  children: ReactNode;
}) {
  return (
    <select
      aria-label={label}
      className={`${field} ${value ? 'font-medium' : ''}`}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
    >
      {children}
    </select>
  );
}

/** The same conditions for the statistics and the run list. `period` is the default one of the page. */
export function StatsFilters({
  data,
  filters,
  period,
  fixedProfile = false,
  onChange,
}: {
  data: StatsData;
  filters: Filters;
  period: Period;
  /** The card of one profile has its own heading. */
  fixedProfile?: boolean;
  onChange: (filters: Filters) => void;
}) {
  const text = useStatsText(),
    { t } = text,
    { runs, catalogue } = data;
  const [more, showMore] = useState(false);
  const all = runs ?? [];
  const patch = (part: Partial<Filters>) => onChange({ ...filters, ...part });
  // Damaged or old addresses may name what is no longer listed: the chosen value stays visible.
  const options = (values: string[], chosen: string, name: (value: string) => string) =>
    [...new Set(chosen ? [...values, chosen] : values)]
      .map((value) => ({ value, name: name(value) }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((item) => (
        <option key={item.value} value={item.value}>
          {item.name}
        </option>
      ));
  const names = new Map(all.map((run) => [run.profileId, run.name]));
  for (const profile of catalogue?.profiles ?? []) names.set(profile.profileId, profile.name);
  const home = { ...noFilters(period), profile: fixedProfile ? filters.profile : '' };
  const setDay = (key: 'since' | 'until', value: string) => {
    const day = readDay(value);
    if (day === null) return;
    patch({
      [key]: day,
      ...(key === 'since' && filters.until !== null && day > filters.until ? { until: day } : {}),
      ...(key === 'until' && filters.since !== null && day < filters.since ? { since: day } : {}),
    });
  };
  return (
    <div role="group" aria-label={t('Filters')} className="flex flex-wrap items-center gap-2">
      <Pick
        label={t('Period')}
        value={filters.period}
        onChange={(next) => {
          if (next !== 'custom') return patch({ period: next, since: null, until: null });
          const { from, to } = rangeOf(filters, all, data.at || Date.now());
          patch({ period: next, since: startOf(from), until: startOf(Math.max(from, to)) });
        }}
      >
        {PERIODS.map((key) => (
          <option key={key} value={key}>
            {t(periodTexts[key])}
          </option>
        ))}
      </Pick>
      {filters.period === 'custom' && filters.since !== null && filters.until !== null ? (
        <span className="inline-flex items-center gap-1">
          <input
            type="date"
            aria-label={t('From')}
            className={field}
            value={dayText(filters.since)}
            onChange={(event) => setDay('since', event.target.value)}
          />
          –
          <input
            type="date"
            aria-label={t('To')}
            className={field}
            value={dayText(filters.until)}
            onChange={(event) => setDay('until', event.target.value)}
          />
        </span>
      ) : null}
      <Pick label={t('Project')} value={filters.project} onChange={(project) => patch({ project })}>
        <option value="">{t('All projects')}</option>
        {options([...(catalogue?.projects ?? []).map(({ id }) => id), ...all.map(projectOf)], filters.project, (id) =>
          projectName(id, catalogue, t),
        )}
      </Pick>
      {fixedProfile ? null : (
        <Pick label={t('Agent')} value={filters.profile} onChange={(profile) => patch({ profile })}>
          <option value="">{t('All agents')}</option>
          {options([...names.keys()], filters.profile, (id) => names.get(id) ?? id)}
        </Pick>
      )}
      {more || filters.model || filters.outcome ? (
        <>
          <Pick label={t('Model')} value={filters.model} onChange={(model) => patch({ model })}>
            <option value="">{t('All models')}</option>
            {options(all.map(modelOf), filters.model, (id) => modelName(id, t))}
          </Pick>
          <Pick label={t('Outcome')} value={filters.outcome} onChange={(outcome) => patch({ outcome })}>
            <option value="">{t('Any outcome')}</option>
            {OUTCOMES.map((key) => (
              <option key={key} value={key}>
                {t(outcomeTexts[key])}
              </option>
            ))}
          </Pick>
        </>
      ) : (
        <Button variant="ghost" onClick={() => showMore(true)}>
          {t('More filters')}
        </Button>
      )}
      {sameFilters(filters, home) ? null : (
        <Button
          variant="ghost"
          onClick={() => {
            showMore(false);
            onChange(home);
          }}
        >
          {t('Reset filters')}
        </Button>
      )}
    </div>
  );
}
