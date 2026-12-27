import { InstructionBudget } from './instruction-budget.js';
import { useTranslate } from './language.js';
import { ModelChoice } from './model-choice.js';
import { useEffect, useState } from 'react';
import { useRpc } from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.js';
import { RESEARCH_ID } from './vendor-profiles.js';
import { Button, Input, Switch, Tab, Textarea, Section, tabRow } from './settings-ui.js';
import {
  assigned,
  assignment,
  copyProject,
  groups,
  type Group,
  type AccessRule,
  type ProjectRow,
  type ProjectSettings,
  type ProjectView,
} from './project-access.js';
import type { ProfileOverride } from './unified-contracts.js';
import { NamedPicker } from './named-picker.js';

type Item = { id: string; name: string; enabled: boolean; count: number; total: number };
const labels = {
  assignments: 'Profile assignments',
  models: 'Models',
  instructions: 'Instructions and output',
  advanced: 'Limits and approval',
};
const select = 'rounded-md border border-input bg-background px-2 py-2 text-sm max-w-full';
const fieldSelect = 'w-full rounded-md border border-input bg-background p-2 text-sm font-normal';
const field = 'block space-y-2 text-xs font-medium';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function ProjectProfiles({
  back,
  current,
  expandProfile,
  extra,
}: {
  /** Opened from a profile: show its settings in the current project. */
  expandProfile?: string;
  extra?: (go: (fn: () => void) => void) => import('react').ReactNode;
  back: () => void;
  current?: string | null;
}) {
  const tr = useTranslate();
  const rpc = useRpc<typeof rpcContract>();
  const [items, setItems] = useState<Item[]>([]),
    [query, setQuery] = useState('');
  const [saved, setSaved] = useState<ProjectSettings>(),
    [draft, setDraft] = useState<ProjectSettings>();
  const [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [expanded, expand] = useState(''),
    [source, setSource] = useState('');
  const [parts, setParts] = useState<Group[]>(['assignments', 'models', 'instructions', 'advanced']);
  const [pending, setPending] = useState<null | (() => void)>(null);
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const project = items.find((p) => p.id === draft?.projectId);
  function open(view?: ProjectSettings) {
    setDraft(view);
    setSaved(view);
    setSource('');
    expand('');
  }
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function leave(action: () => void) {
    if (dirty) setPending(() => action);
    else action();
  }
  function refresh(id?: string | null, profile = '') {
    void act(async () => {
      const list = (await rpc.call('projects.directory', null)).sort((a, b) => a.name.localeCompare(b.name));
      const first = list.find((p) => p.id === id) ?? list[0];
      const view = first ? await rpc.call('projects.profiles', { projectId: first.id }) : undefined;
      setItems(list);
      open(view);
      expand(profile);
    });
  }
  useEffect(() => {
    refresh(current, expandProfile);
  }, [rpc]);
  useEffect(() => {
    if (dirty || busy || pending) return;
    const reload = () => refresh(project?.id);
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [dirty, busy, pending, project?.id, rpc]);
  useEffect(() => {
    if (!dirty) return;
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);
  function save() {
    if (!draft) return;
    void act(async () => {
      const view = await rpc.call('projects.saveProfiles', {
        projectId: draft.projectId,
        token: draft.token,
        policy: draft.policy,
        access: draft.access,
        rows: draft.rows.map((r) => ({ id: r.profile.profileId, patch: JSON.parse(JSON.stringify(r.patch)) })),
      });
      setSaved(view);
      setDraft(view);
      setNotice(tr('Project settings saved.'));
      setItems(
        items.map((i) =>
          i.id !== view.projectId
            ? i
            : {
                ...i,
                enabled: view.policy.enabled,
                count: view.rows.filter((r) => assigned(view.policy.mode, r)).length,
              },
        ),
      );
    });
  }
  function bulk(mode: ProjectView['policy']['mode']) {
    if (draft)
      setDraft({
        ...draft,
        policy: { ...draft.policy, mode },
        rows: draft.rows.map((row) => ({ ...row, patch: { ...row.patch, assignment: 'inherit' } })),
      });
  }
  const matches = items.filter((i) => i.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="space-y-4">
      <nav className={tabRow}>
        <Tab disabled={busy} active={false} onClick={() => leave(back)}>
          {tr('Profiles')}
        </Tab>
        <Tab active>{tr('Projects')}</Tab>
        {extra?.(leave)}
      </nav>
      {pending ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-md border border-border p-3 text-sm"
        >
          {tr('Keep your unsaved changes?')}
          <Button onClick={() => setPending(null)}>{tr('Continue editing')}</Button>
          <Button
            onClick={() => {
              setPending(null);
              setDraft(saved);
              pending();
            }}
          >
            {tr('Discard project changes')}
          </Button>
        </div>
      ) : null}
      <fieldset disabled={busy || !!pending} className="grid min-w-0 gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <aside className="min-w-0 space-y-2">
          <Input
            aria-label={tr('Search projects')}
            placeholder={tr('Search projects')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="max-h-52 overflow-y-auto lg:max-h-[70vh]">
            {matches.map((i) => (
              <button
                type="button"
                key={i.id}
                aria-pressed={i.id === project?.id}
                className={
                  'flex w-full items-center justify-between gap-2 rounded-md p-3 text-left text-sm hover:bg-state-hover ' +
                  (i.id === project?.id ? 'bg-muted font-medium' : '')
                }
                onClick={() => {
                  if (i.id !== project?.id) leave(() => refresh(i.id));
                }}
              >
                <span className="min-w-0 break-words">{i.name}</span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {i.enabled ? i.count + '/' + i.total : tr('OFF')}
                </span>
              </button>
            ))}
            {!matches.length && !busy ? <p className="text-sm">{tr('No matching projects')}</p> : null}
          </div>
          <Button variant="ghost" onClick={() => leave(() => refresh(project?.id))}>
            {tr('Reload saved project')}
          </Button>
        </aside>
        {draft && project ? (
          <div className="min-w-0 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="min-w-0 break-words text-lg font-semibold">{project.name}</h2>
              <label className="flex items-center gap-2 text-sm">
                Router{' '}
                <Switch
                  aria-label={tr('Project Router')}
                  disabled={draft.damaged}
                  checked={draft.policy.enabled}
                  onCheckedChange={(enabled) => setDraft({ ...draft, policy: { ...draft.policy, enabled } })}
                />
              </label>
            </div>
            {draft.damaged ? (
              <div role="alert" className="space-y-2 rounded-md border border-border p-3 text-sm">
                <p>
                  {tr(
                    'The saved access settings of this project are damaged, so Router is closed here. You can return the project to the common rule from Settings.',
                  )}
                </p>
                <Button
                  onClick={() =>
                    leave(
                      () =>
                        void act(async () => {
                          const routing = await rpc.call('routing.get', null);
                          await rpc.call('routing.save', {
                            ...routing,
                            projectIds: routing.projectIds.filter((id) => id !== project.id),
                          });
                          refresh(project.id);
                        }),
                    )
                  }
                >
                  {tr('Use the common rule')}
                </Button>
              </div>
            ) : (
              <ThreadAccess
                key={project.id}
                projectId={project.id}
                rule={draft.access}
                common={draft.common}
                change={(access) => setDraft({ ...draft, access })}
              />
            )}
            <h3 className="border-t border-border pt-4 text-sm font-medium">{tr('Project profiles')}</h3>
            <div className="flex flex-wrap gap-2">
              {(['all', 'none', 'inherit'] as const).map((mode, i) => (
                <Button
                  key={mode}
                  aria-pressed={draft.policy.mode === mode}
                  className="aria-pressed:bg-muted"
                  onClick={() => bulk(mode)}
                >
                  {tr(['Enable all', 'Disable all', 'Reset to defaults'][i])}
                </Button>
              ))}
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              {tr(
                'These actions reset individual assignments and apply to future profiles. Models and instructions stay unchanged. Counts show assigned profiles. Global and Manager access still apply.',
              )}
            </p>
            <details className="rounded-md border border-border p-3 text-sm">
              <summary className="cursor-pointer">{tr('Copy configuration from another project')}</summary>
              <div className="mt-3 space-y-3">
                <select
                  className={select}
                  aria-label={tr('Source project')}
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  <option value="">{tr('Choose project')}</option>
                  {items
                    .filter((i) => i.id !== project.id)
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                </select>
                {(Object.keys(groups) as Group[]).map((k) => (
                  <label key={k} className="flex gap-2">
                    <input
                      type="checkbox"
                      checked={parts.includes(k)}
                      onChange={(e) => setParts(e.target.checked ? [...parts, k] : parts.filter((p) => p !== k))}
                    />
                    {tr(labels[k])}
                  </label>
                ))}
                <p className="text-xs">
                  {tr(
                    'Selected groups replace local overrides, including inherited values. Review before saving. Router access is unchanged.',
                  )}
                </p>
                <Button
                  disabled={!source || !parts.length}
                  onClick={() =>
                    act(async () => {
                      setDraft(
                        copyProject(draft, await rpc.call('projects.profiles', { projectId: source }), parts),
                      );
                    })
                  }
                >
                  {tr('Copy to draft')}
                </Button>
              </div>
            </details>
            <div className="divide-y divide-border rounded-lg border border-border">
              {[...draft.rows]
                .sort((a, b) => a.profile.name.localeCompare(b.profile.name))
                .map((row) => {
                  const { profile, patch } = row,
                    id = profile.profileId;
                  const on = assigned(draft.policy.mode, row),
                    model =
                      patch.selection === undefined ||
                      (profile.profileId === RESEARCH_ID && patch.selection === null)
                        ? profile.selection
                        : patch.selection;
                  function change(delta: ProfileOverride) {
                    setDraft(
                      (prev) =>
                        prev && {
                          ...prev,
                          rows: prev.rows.map((r) =>
                            r.profile.profileId === id ? { ...r, patch: { ...r.patch, ...delta } } : r,
                          ),
                        },
                    );
                  }
                  return (
                    <div key={id} className="p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          aria-expanded={expanded === id}
                          aria-label={tr('Configure') + ' ' + profile.name}
                          className="min-w-0 flex-1 basis-44 text-left"
                          onClick={() => expand(expanded === id ? '' : id)}
                        >
                          <span className="block break-words text-sm font-medium">
                            {expanded === id ? '▾ ' : '▸ '}
                            {profile.name}
                          </span>
                          <span className="block break-all text-xs text-muted-foreground">
                            {model ? model.model + ' · ' + model.reasoningLevel : tr('No model')}
                            {patch.selection ? tr(' · Custom') : ''}
                          </span>
                        </button>
                        {!row.enabled ? (
                          <span className="text-xs text-muted-foreground">{tr('Globally off')}</span>
                        ) : null}
                        {assignment(row) === 'inherit' ? (
                          <span className="text-xs">{tr('Inherited')}</span>
                        ) : (
                          <Button
                            aria-label={tr('Inherit') + ' ' + profile.name}
                            onClick={() => change({ assignment: 'inherit' })}
                          >
                            {tr('Reset')}
                          </Button>
                        )}
                        <Switch
                          aria-label={tr('Assign') + ' ' + profile.name}
                          checked={on}
                          onCheckedChange={(v) => change({ assignment: v ? 'on' : 'off' })}
                        />
                      </div>
                      {expanded === id ? (
                        <ProjectFields
                          row={row}
                          change={change}
                          version={draft.token}
                          seedModel={(use) =>
                            void act(async () =>
                              use(await rpc.call('profiles.modelSeed', { projectId: project.id })),
                            )
                          }
                        />
                      ) : null}
                    </div>
                  );
                })}
            </div>
            <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-border bg-background py-3">
              <Button variant="default" disabled={!dirty} onClick={save}>
                {tr('Save project settings')}
              </Button>
              <Button
                disabled={!dirty}
                onClick={() => {
                  setDraft(saved);
                  setError('');
                }}
              >
                {tr('Discard edits')}
              </Button>
              <span role="status" className="text-xs">
                {busy ? tr('Loading…') : dirty ? tr('Unsaved changes') : tr(notice)}
              </span>
            </div>
          </div>
        ) : null}
      </fieldset>
      {error ? (
        <p role="alert" className="break-words text-sm text-destructive">
          {tr(error)} {tr('Keep a copy of any text you need, then choose Reload saved project.')}
        </p>
      ) : null}
    </div>
  );
}

function ThreadAccess({
  projectId,
  rule,
  common,
  change,
}: {
  projectId: string;
  rule: AccessRule;
  common: ProjectSettings['common'];
  change: (rule: AccessRule) => void;
}) {
  const tr = useTranslate();
  if (!common.restricted)
    return (
      <p className="text-xs leading-5 text-muted-foreground">
        {tr('All root threads of this project may delegate. Thread restrictions are off in Settings.')}
      </p>
    );
  return (
    <div className="space-y-3">
      <label className="flex flex-wrap items-center justify-between gap-2 text-sm">
        {tr('Threads that may delegate')}
        <select
          className={select}
          value={rule.mode}
          onChange={(e) => change({ ...rule, mode: e.target.value as AccessRule['mode'] })}
        >
          <option value="default">
            {tr('As in Settings')}: {common.all ? tr('all root threads') : tr('selected') + ' ' + common.count}
          </option>
          <option value="all">{tr('All root threads')}</option>
          <option value="selected">{tr('Only selected threads')}</option>
        </select>
      </label>
      {rule.mode === 'selected' ? (
        <NamedPicker
          kind="threads"
          projectId={projectId}
          ids={rule.ids}
          onChange={(ids) => change({ ...rule, ids })}
        />
      ) : null}
    </div>
  );
}

function ProjectFields({
  row: { profile, patch },
  change,
  seedModel,
  version,
}: {
  row: ProjectRow;
  change: (p: ProfileOverride) => void;
  /** Changes with every save. */
  version: string;
  seedModel: (use: (selection: NonNullable<ProfileOverride['selection']>) => void) => void;
}) {
  const tr = useTranslate();
  const mode =
    patch.workerAppend !== undefined ? 'append' : patch.workerInstructions !== undefined ? 'replace' : 'inherit';
  return (
    <div className="mt-4 min-w-0 space-y-4 text-sm">
      <Section
        title={tr('Project model')}
        description={tr('Base model') + ': ' + (profile.selection?.model ?? tr('Not configured'))}
      >
        <ModelChoice
          key={version}
          value={patch.selection}
          start={
            profile.selection
              ? {
                  text: tr('Set another model for the project'),
                  hint: 'The base model of the profile is filled in. Choose another one in the list above.',
                  load: (use) => use(profile.selection!),
                }
              : {
                  text: tr('Fill in the default model'),
                  hint: 'The BB default model is filled in. Check it or choose another one in the list above.',
                  load: seedModel,
                }
          }
          onChange={(selection) => change({ selection })}
          onClear={{ text: tr('Use base model'), run: () => change({ selection: undefined }) }}
        />
      </Section>
      <label className="flex flex-wrap items-center justify-between gap-2">
        {tr('Worker instructions')}
        <select
          className={select}
          aria-label={tr('Worker instructions mode')}
          value={mode}
          onChange={(e) =>
            change({
              workerAppend: e.target.value === 'append' ? '' : undefined,
              workerInstructions: e.target.value === 'replace' ? profile.workerInstructions : undefined,
            })
          }
        >
          <option value="inherit">{tr('Inherit')}</option>
          <option value="append">{tr('Append')}</option>
          <option value="replace">{tr('Replace')}</option>
        </select>
      </label>
      {mode !== 'replace' ? (
        <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
          {profile.workerInstructions}
        </p>
      ) : null}
      {mode === 'append' && (
        <small>
          {tr('Remaining')}:{' '}
          {Math.min(2000, 4000 - profile.workerInstructions.length - 2) - (patch.workerAppend?.length ?? 0)}
        </small>
      )}
      {mode !== 'inherit' ? (
        <Textarea
          aria-label={tr('Project Worker instructions')}
          maxLength={2000}
          rows={5}
          value={patch.workerAppend ?? patch.workerInstructions ?? ''}
          onChange={(e) =>
            change(mode === 'append' ? { workerAppend: e.target.value } : { workerInstructions: e.target.value })
          }
        />
      ) : null}
      <details className="space-y-3">
        <summary className="cursor-pointer">{tr('Advanced')}</summary>
        {(['managerInstructions', 'expectedOutput'] as const).map((field, i) => {
          const title = ['Manager instructions', 'Expected output'][i];
          return (
            <div key={field} className="space-y-2">
              <label className="flex items-center justify-between">
                {tr(title)}
                <Switch
                  aria-label={tr('Override ' + title)}
                  checked={patch[field] !== undefined}
                  onCheckedChange={(v) => change({ [field]: v ? profile[field] : undefined })}
                />
              </label>
              <Textarea
                aria-label={tr('Project ' + title)}
                readOnly={patch[field] === undefined}
                value={patch[field] ?? profile[field]}
                maxLength={2000}
                onChange={(e) => change({ [field]: e.target.value })}
              />
            </div>
          );
        })}
        <InstructionBudget profile={{ ...profile, ...patch }} />
        <label className={field}>
          <span className="block">{tr('Project concurrent Workers')}</span>
          <Input
            type="number"
            min={1}
            max={2147483647}
            placeholder={`${tr('Inherit')} ${profile.maxConcurrentWorkers}`}
            value={patch.maxConcurrentWorkers ?? ''}
            onChange={(e) =>
              change({ maxConcurrentWorkers: e.target.value === '' ? undefined : Number(e.target.value) })
            }
          />
        </label>
        <label className={field}>
          <span className="block">{tr('Execution mode')}</span>
          <select
            className={fieldSelect}
            value={patch.waitSeconds === undefined ? '' : patch.waitSeconds === 0 ? 0 : 45}
            onChange={(e) => change({ waitSeconds: e.target.value === '' ? undefined : Number(e.target.value) })}
          >
            <option value="">
              {tr('Inherit (')}
              {profile.waitSeconds === 0 ? tr('Background') : tr('Auto')})
            </option>
            <option value={45}>{tr('Auto')}</option>
            <option value={0}>{tr('Background')}</option>
          </select>
        </label>
        <label className={field}>
          <span className="block">{tr('Project Worker approval')}</span>
          <select
            className={fieldSelect}
            value={patch.consentMode ?? ''}
            onChange={(e) =>
              change({ consentMode: (e.target.value || undefined) as ProfileOverride['consentMode'] })
            }
          >
            <option value="">{tr('Inherit')}</option>
            <option value="EXPLICIT_REQUIRED">{tr('Allow once per Worker')}</option>
            <option value="PREAUTHORIZED">{tr('Preauthorized')}</option>
          </select>
        </label>
      </details>
      <Button
        onClick={() =>
          change({
            selection: undefined,
            workerAppend: undefined,
            workerInstructions: undefined,
            managerInstructions: undefined,
            expectedOutput: undefined,
            maxConcurrentWorkers: undefined,
            waitSeconds: undefined,
            consentMode: undefined,
          })
        }
      >
        {tr('Reset profile overrides')}
      </Button>
    </div>
  );
}
