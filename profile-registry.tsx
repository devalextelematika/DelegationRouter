import { useTranslate } from './language.js';
import { ConfirmSwitch, menuRoot, RowMenu } from './row-menu.js';
import { fill } from './time-text.js';
import type { Definition } from './unified-contracts.js';
import type { ProfileStatus } from './project-access.js';
import { fallbackReason } from './fallback-text.js';

const modelTitle = (value: NonNullable<Definition['selection']>) =>
  [value.providerId, value.model, value.reasoningLevel, value.serviceTier].filter(Boolean).join(' · ');

export type ProfileSummary = {
  profileId: string;
  name: string;
  revision: number;
  valid: boolean;
  enabled: boolean;
  diagnostic: string | null;
  origin?: 'user' | 'vendor';
  code?: string;
  standardDescription?: string;
  selection?: Definition['selection'];
  fallback?: Definition['selection'];
  projectScope?: { mode: 'all' | 'selected'; count: number };
};
type Action = 'edit' | 'clone' | 'export' | 'delete';
export type StatusFix = 'model' | 'projects' | 'access';
const fixes: Record<StatusFix, string> = {
  model: 'Choose model',
  projects: 'Choose projects',
  access: 'Open projects',
};
const problems: Partial<Record<NonNullable<ProfileStatus['reason']>, { text: string; fix?: StatusFix }>> = {
  model_not_configured: { text: 'Model not chosen.', fix: 'model' },
  not_assigned: { text: 'Not connected to any project.', fix: 'projects' },
  projects_closed: { text: 'Router is closed in all its projects.', fix: 'access' },
  unavailable: { text: 'Launch is blocked by other settings.' },
};
/** One line under a profile: where it can run, or the first obstacle and the way to remove it. */
export function StatusLine({
  status,
  name,
  disabled,
  onFix,
}: {
  status?: ProfileStatus;
  name: string;
  disabled?: boolean;
  onFix: (fix: StatusFix) => void;
}) {
  const tr = useTranslate();
  if (!status || status.reason === 'profile_off') return null;
  if (!status.reason)
    return (
      <p className="py-0.5 text-xs text-muted-foreground">
        {tr('Available in projects')}: {status.projects}
      </p>
    );
  const { text, fix } = problems[status.reason]!;
  const action = fix && tr(fixes[fix]);
  return (
    <p className="flex flex-wrap items-center gap-x-2 py-0.5 text-xs">
      <span className="[overflow-wrap:anywhere]">{tr(text)}</span>
      {fix ? (
        <button
          type="button"
          disabled={disabled}
          aria-label={action + ': ' + name}
          className="rounded-sm bg-transparent font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          onClick={() => onFix(fix)}
        >
          {action}
        </button>
      ) : null}
    </p>
  );
}
/** A management-only view of saved base values, never an admission/readiness check. */
export function ProfileRegistry({
  items,
  selectedId,
  busy,
  loading,
  compact = false,
  origin,
  hasUpdate,
  onUpdate,
  onAction,
  onToggle,
  statuses,
  onFix,
  onStatistics,
}: {
  onStatistics?: (item: ProfileSummary) => void;
  statuses?: Map<string, ProfileStatus>;
  onFix: (fix: StatusFix, item: ProfileSummary) => void;
  items: ProfileSummary[];
  selectedId?: string;
  busy: boolean;
  loading: boolean;
  compact?: boolean;
  origin: (item: ProfileSummary) => 'user' | 'vendor';
  hasUpdate: (id: string) => boolean;
  onUpdate: (id: string) => void;
  onAction: (action: Action, item: ProfileSummary) => void;
  onToggle: (item: ProfileSummary, enabled: boolean, scope?: boolean) => void;
}) {
  const tr = useTranslate();
  return (
    <div {...menuRoot} className="relative min-w-0">
      <div className="min-w-0 overflow-x-auto rounded-md border border-border">
        <table
          className="w-full table-fixed border-collapse text-left text-xs"
          aria-label={tr('Profile library')}
          aria-busy={loading}
        >
          <caption className="sr-only">
            {tr(
              'Saved profiles. Base models and scope are shown; Router access and project overrides still apply.',
            )}
          </caption>
          <colgroup>
            <col className={compact ? 'w-[58%]' : 'w-[31%] sm:w-[27%]'} />
            <col className={compact ? 'hidden' : 'hidden w-[14%] sm:table-column'} />
            <col className={compact ? 'hidden' : 'w-[31%] sm:w-[22%]'} />
            <col className={compact ? 'hidden' : 'hidden w-[15%] sm:table-column'} />
            <col className={compact ? 'w-[30%]' : 'w-[26%] sm:w-[16%]'} />
            <col className={compact ? 'w-[12%]' : 'w-[12%] sm:w-[6%]'} />
          </colgroup>
          <thead className="border-b border-border bg-muted/30 text-muted-foreground">
            <tr>
              <th scope="col" className="px-2 py-2 font-medium sm:px-3">
                {tr('Profile')}
              </th>
              <th scope="col" className={compact ? 'hidden' : 'hidden px-3 py-2 font-medium sm:table-cell'}>
                {tr('Source')}
              </th>
              <th scope="col" className={compact ? 'hidden' : 'px-2 py-2 font-medium sm:px-3'}>
                {tr('Model')}
              </th>
              <th scope="col" className={compact ? 'hidden' : 'hidden px-3 py-2 font-medium sm:table-cell'}>
                {tr('All projects')}
              </th>
              <th scope="col" className="px-2 py-2 font-medium sm:px-3">
                {tr('Status')}
              </th>
              <th scope="col" className="px-1 py-2">
                <span className="sr-only">{tr('Actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {loading ? (
              <tr>
                <td colSpan={6} className="p-4 text-muted-foreground" role="status">
                  {tr('Loading profiles...')}
                </td>
              </tr>
            ) : (
              items.map((item) => {
                const model = !item.valid
                    ? 'Unavailable'
                    : item.selection === undefined
                      ? 'See details'
                      : (item.selection?.model ?? 'Not configured'),
                  scope = !item.valid
                    ? 'Unavailable'
                    : item.projectScope?.mode === 'all'
                      ? 'All projects'
                      : item.projectScope
                        ? 'Per project'
                        : 'See details',
                  spare = statuses?.get(item.profileId)?.fallback,
                  question = {
                    cancel: tr('Cancel'),
                    disabled: busy || loading,
                    version: `${item.revision}:${item.enabled}`,
                  };
                return (
                  <tr
                    key={item.profileId}
                    aria-selected={selectedId === item.profileId}
                    className={selectedId === item.profileId ? 'bg-muted/50' : 'hover:bg-state-hover'}
                  >
                    <td className="h-10 min-w-0 px-2 py-1 sm:px-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || !item.valid}
                          aria-label={`${tr('Edit')} ${item.name}`}
                          title={item.code ? `${item.name} · ${item.code}` : item.name}
                          onClick={() => onAction('edit', item)}
                          className="min-h-8 min-w-0 truncate rounded-sm bg-transparent text-left font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                        >
                          {item.name}
                        </button>
                        {hasUpdate(item.profileId) ? (
                          <button
                            type="button"
                            disabled={busy || loading}
                            aria-label={tr('Update') + ' ' + item.name}
                            title={tr('A new standard profile is available. Review changes or update now.')}
                            className="shrink-0 rounded-md border border-border bg-muted px-2 py-1 font-medium hover:underline focus-visible:ring-2"
                            onClick={() => onUpdate(item.profileId)}
                          >
                            {tr('Update')}
                          </button>
                        ) : null}
                      </div>
                      {item.standardDescription && (
                        <p className="truncate text-xs text-muted-foreground" title={tr(item.standardDescription)}>
                          {tr(item.standardDescription)}
                        </p>
                      )}
                      {item.valid ? (
                        <StatusLine
                          status={statuses?.get(item.profileId)}
                          name={item.name}
                          disabled={busy || loading}
                          onFix={(fix) => onFix(fix, item)}
                        />
                      ) : null}
                      {spare && item.selection ? (
                        <p className="py-0.5 text-xs">
                          {tr('The fallback model works now')}:{' '}
                          {fallbackReason({ model: item.selection.model, reason: spare.reason }, tr)}.
                        </p>
                      ) : null}
                      {item.diagnostic ? (
                        <p className="[overflow-wrap:anywhere] py-1 text-destructive">{tr(item.diagnostic)}</p>
                      ) : null}
                    </td>
                    <td
                      className={
                        compact ? 'hidden' : 'hidden truncate px-3 py-1 text-muted-foreground sm:table-cell'
                      }
                    >
                      {origin(item) === 'vendor' ? tr('Supplier') : tr('Personal')}
                    </td>
                    <td
                      className={
                        compact
                          ? 'hidden'
                          : `px-2 py-1 sm:px-3 ${item.selection ? '' : 'text-muted-foreground'}`
                      }
                    >
                      <p className="truncate" title={item.selection ? modelTitle(item.selection) : tr(model)}>
                        {item.selection ? model : tr(model)}
                      </p>
                      {item.fallback ? (
                        <p
                          className="truncate text-[11px] leading-4 text-muted-foreground"
                          title={`${tr('Fallback model')}: ${modelTitle(item.fallback)}`}
                        >
                          {tr('Fallback')}: {item.fallback.model}
                        </p>
                      ) : null}
                    </td>
                    <td
                      className={
                        compact ? 'hidden' : 'hidden truncate px-3 py-1 text-muted-foreground sm:table-cell'
                      }
                      title={tr(scope)}
                    >
                      {item.valid && item.projectScope ? (
                        <ConfirmSwitch
                          {...question}
                          label={`${tr('All projects for')} ${item.name}`}
                          checked={item.projectScope.mode === 'all'}
                          {...(item.projectScope.mode === 'all'
                            ? {
                                title: fill(tr('Disconnect {name} from all projects?'), { name: item.name }),
                                text: tr('It stays only in the projects where it is turned on separately.'),
                                confirm: tr('Disconnect'),
                              }
                            : {
                                title: fill(tr('Connect {name} to all projects?'), { name: item.name }),
                                text: tr('New projects are included. Projects where it is turned off separately do not change.'),
                                confirm: tr('Connect'),
                              })}
                          onConfirm={(all) => onToggle(item, all, true)}
                        />
                      ) : (
                        scope
                      )}
                    </td>
                    <td className="px-2 py-1 tabular-nums sm:px-3">
                      {item.valid ? (
                        <div className="flex items-center gap-1.5">
                          <ConfirmSwitch
                            {...question}
                            checked={item.enabled}
                            label={`${tr(item.enabled ? 'Disable' : 'Enable')} ${item.name}`}
                            title={fill(tr(item.enabled ? 'Turn off {name}?' : 'Turn on {name}?'), { name: item.name })}
                            text={tr(
                              item.enabled
                                ? 'It cannot be launched any more. Workers already running go on.'
                                : 'It can be launched in the projects it is connected to.',
                            )}
                            confirm={tr(item.enabled ? 'Disable' : 'Enable')}
                            onConfirm={(enabled) => onToggle(item, enabled)}
                          />
                          <span className={item.enabled ? '' : 'text-muted-foreground'}>
                            {item.enabled ? tr('ON') : tr('OFF')}
                          </span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">{tr('Invalid')}</span>
                      )}
                    </td>
                    <td className="px-1 py-1 text-center">
                      <RowMenu
                        label={`${tr('Actions')} ${item.name}`}
                        menuLabel={`${tr('Actions for')} ${item.name}`}
                        disabled={busy || !item.valid}
                        version={`${item.revision}:${item.enabled}`}
                        actions={(onStatistics
                          ? (['edit', 'stats', 'clone', 'export', 'delete'] as const)
                          : (['edit', 'clone', 'export', 'delete'] as const)
                        ).map((action) => ({
                          key: action,
                          text: {
                            edit: tr('Edit profile'),
                            stats: tr('Statistics'),
                            clone: tr('Clone profile'),
                            export: tr('Export profile'),
                            delete: tr('Delete profile'),
                          }[action],
                          label: `${{ edit: tr('Edit'), stats: tr('Statistics'), clone: tr('Clone'), export: tr('Export profile'), delete: tr('Delete') }[action]} ${item.name}`,
                          danger: action === 'delete',
                          run: () => (action === 'stats' ? onStatistics?.(item) : onAction(action, item)),
                        }))}
                      />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
