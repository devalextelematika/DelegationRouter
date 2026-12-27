import type { StatCatalogue } from './project-access.js';
import type { StatRun } from './stats-model.js';

export const HOUR = 3_600_000;
/** A Wednesday, 15:30 local time. */
export const NOW = new Date(2026, 5, 17, 15, 30).getTime();
export const at = (month: number, day: number, hour = 12, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();
let count = 0;
export const statRun = (patch: Partial<StatRun> = {}): StatRun => {
  const created = patch.created === undefined ? NOW - HOUR : patch.created;
  return {
    id: `run-${String(++count).padStart(5, '0')}`,
    managerId: 'manager',
    workerId: 'worker',
    profileId: 'coder',
    name: 'Coder',
    projectId: 'shop',
    model: 'gpt',
    reasoning: 'low',
    fallback: false,
    created,
    finished: created === null ? null : created + 60_000,
    outcome: 'done',
    answer: 'accepted',
    reason: null,
    attention: false,
    tokens: null,
    ...patch,
  };
};
export const catalogue = (): StatCatalogue => ({
  profiles: [
    { profileId: 'coder', name: 'Coder', deleted: false, reason: null, blocked: { site: 'not_assigned' } },
    { profileId: 'tester', name: 'Tester', deleted: false, reason: null, blocked: {} },
    { profileId: 'writer', name: 'Writer', deleted: false, reason: 'profile_off', blocked: {} },
    { profileId: 'old', name: 'Old role', deleted: true, reason: 'unavailable', blocked: {} },
  ],
  projects: [
    { id: 'shop', name: 'Shop' },
    { id: 'site', name: 'Site' },
  ],
});
