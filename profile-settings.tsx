import { suggestedModels } from './vendor-profiles.js';
import { InstructionBudget } from './instruction-budget.js';
import { useTranslate } from './language.js';
import { fallbackReason } from './fallback-text.js';
import { dateClock, fill } from './time-text.js';
import { ModelChoice } from './model-choice.js';
import { useLayoutEffect, useEffect, useId, useRef, useState } from 'react';
import {
  useRpc,
  useSettings,
  useBbContext,
} from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.js';
import {
  definitionSchema,
  freshMetadata,
  freshSettings,
  type UnifiedRecord,
  type Definition,
  type EditableField,
} from './unified-contracts.js';
import { Button, Input, Tab, tabRow, Textarea, Section, SettingRow, Switch, Badge } from './settings-ui.js';
import { ProjectProfiles } from './project-profiles.js';
import { ProfileUpdatePreview, fieldValue, type UpdatePreview } from './profile-update-preview.js';

import {
  ProfileRegistry,
  StatusLine,
  type ProfileSummary as Summary,
  type StatusFix,
} from './profile-registry.js';
import type { ProfileProject, ProfileStatus } from './project-access.js';
import { ProfileProjects, connectedProjects, type Assignments } from './profile-projects.js';

type Supplier = {
  profileId: string;
  name: string;
  version: number;
  installed: boolean;
  deleted: boolean;
  revision: number;
  updateAvailable: boolean;
};
/** The saved fallback model and, while it replaces the base one, why. */
type Fallback = { selection: Definition['selection']; active: ProfileStatus['fallback'] };
const blank = (): UnifiedRecord => ({
  profile: {
    schemaVersion: 2,
    profileId: '00000000-0000-4000-8000-000000000000',
    code: '',
    name: '',
    description: '',
    managerInstructions: '',
    workerInstructions: '',
    expectedOutput: '',
    selection: null,
    maxConcurrentWorkers: 1,
  },
  settings: freshSettings(),
  revision: 0,
  metadata: freshMetadata(),
});
const message = (error: unknown) =>
  error instanceof Error
    ? error.message
    : error && typeof error === 'object' && 'message' in error
      ? String(error.message)
      : 'The request failed. Your saved configuration was retained.';
const labels = {
  name: 'Profile name',
  description: 'Description',
  managerInstructions: 'Manager instructions',
  workerInstructions: 'Worker instructions',
  expectedOutput: 'Profile expected output',
};

/** Both Settings and the standalone nav panel use this same catalogue/editor. */
export function ProfileCatalogueSettings({
  onResearch,
  onProjects,
  layout = 'settings',
  extra,
  initialProjects = false,
  initialProfile,
  onStatistics,
}: {
  initialProjects?: boolean;
  /** Opens this profile in the editor once the library is read. */
  initialProfile?: string;
  onStatistics?: (profileId: string) => void;
  extra?: (go: (fn: () => void) => void) => import('react').ReactNode;
  onResearch?: () => void;
  onProjects?: () => void;
  layout?: 'settings' | 'page';
}) {
  const tr = useTranslate();
  const page = layout === 'page',
    rpc = useRpc<typeof rpcContract>(),
    id = useId(),
    bbContext = useBbContext();
  const editorContext = {
    ...(bbContext.projectId ? { projectId: bbContext.projectId } : {}),
    ...(bbContext.threadId ? { threadId: bbContext.threadId } : {}),
  };
  const [items, setItems] = useState<Summary[]>([]),
    [suppliers, setSuppliers] = useState<Supplier[]>([]),
    [supplierError, setSupplierError] = useState('');
  const [draft, setDraft] = useState<UnifiedRecord | null>(null),
    [savedDraft, setSavedDraft] = useState(''),
    [projects, setProjects] = useState<false | { projectId?: string; profileId?: string }>(
      initialProjects && {},
    );
  const [pane, setPane] = useState<'main' | 'instructions' | 'projects'>('main'),
    [projectRows, setProjectRows] = useState<ProfileProject[] | null | undefined>(null),
    [assignments, setAssignments] = useState<Assignments>({}),
    [saved, setSaved] = useState<Fallback | null | undefined>(null),
    [spare, setSpare] = useState<Definition['selection']>(null);
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [search, setSearch] = useState(''),
    [filter, setFilter] = useState<'all' | 'vendor' | 'user'>('all'),
    [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [json, setJson] = useState(''),
    [showImport, setShowImport] = useState(false),
    [importPreview, setImportPreview] = useState<{ profile: Definition; existing: UnifiedRecord | null } | null>(
      null,
    );
  const [exported, setExported] = useState(''),
    [exportedId, setExportedId] = useState(''),
    [update, setUpdate] = useState<UpdatePreview | null>(null),
    [deleting, setDeleting] = useState<Summary | null>(null);
  const [readiness, setReadiness] = useState<{
    modelReady: boolean;
    readinessCode: string | null;
    validationContext: string;
    projectAccess: string;
    enabled: boolean;
  } | null>(null);
  const [statuses, setStatuses] = useState(new Map<string, ProfileStatus>()),
    [statusFailed, setStatusFailed] = useState(false);
  const { values: routerSettings } = useSettings();
  const focusModel = useRef(false);
  const [focusEpoch, setFocusEpoch] = useState(0);
  const editorRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null),
    guardRef = useRef<HTMLDivElement>(null),
    wasWorkspaceOpen = useRef(false);
  const spareChanged = !!saved && JSON.stringify(spare) !== JSON.stringify(saved.selection);
  const baseDirty =
      !!draft &&
      (JSON.stringify(draft) !== savedDraft || Object.keys(assignments).length > 0 || spareChanged),
    dirty = baseDirty;
  const workspaceOpen = !!(draft || showImport || exported || deleting || pendingAction || update);
  const missingSuppliers = suppliers.filter((s) => !s.installed && (s.deleted || s.revision === 0));
  const updates = supplierError ? [] : suppliers.filter((s) => s.updateAvailable);
  const supplierById = new Map(suppliers.map((value) => [value.profileId, value]));
  const origin = (item: Summary) => item.origin ?? (supplierById.has(item.profileId) ? 'vendor' : 'user');
  const visible = items.filter(
    (item) =>
      (filter === 'all' || origin(item) === filter) &&
      `${item.name} ${item.profileId} ${item.code ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  function openDraft(record: UnifiedRecord | null) {
    setDraft(record);
    setSavedDraft(record ? JSON.stringify(record) : '');
    setAssignments({});
    if (record?.profile.profileId !== draft?.profile.profileId) setPane('main');
    setUpdate(null);
    setDeleting(null);
    setFocusEpoch((value) => value + 1);
  }
  function leaveEditor(action: () => void) {
    if (dirty) setPendingAction(() => action);
    else action();
  }
  function discard() {
    const action = pendingAction;
    setPendingAction(null);
    setDraft(savedDraft ? JSON.parse(savedDraft) : null);
    setAssignments({});
    setSpare(saved?.selection ?? null);
    action?.();
  }
  function closeWorkspace() {
    leaveEditor(() => {
      openDraft(null);
      setShowImport(false);
      setExported('');
      setError('');
    });
  }
  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);
  useLayoutEffect(() => {
    if (!focusEpoch) return;
    editorRef.current?.focus({ preventScroll: true });
  }, [focusEpoch]);
  useLayoutEffect(() => {
    if (editorRef.current) editorRef.current.scrollTop = 0;
  }, [draft?.profile.profileId]);
  useLayoutEffect(() => {
    if (pendingAction)
      guardRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [pendingAction]);
  useLayoutEffect(() => {
    if (workspaceOpen && !wasWorkspaceOpen.current) editorRef.current?.focus({ preventScroll: true });
    if (!workspaceOpen && wasWorkspaceOpen.current)
      (openerRef.current?.isConnected ? openerRef.current : document.getElementById(`${id}-create`))?.focus({
        preventScroll: true,
      });
    wasWorkspaceOpen.current = workspaceOpen;
  }, [workspaceOpen]);
  // "Choose model" in the list lands on the control that fixes the problem, once it is enabled.
  useLayoutEffect(() => {
    if (busy || !focusModel.current) return;
    focusModel.current = false;
    document.getElementById(`${id}-choose-model`)?.focus();
  }, [busy, pane]);
  useEffect(() => {
    if (!page || !workspaceOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !busy) {
        event.preventDefault();
        closeWorkspace();
      }
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [page, workspaceOpen, dirty, busy]);
  useEffect(() => {
    let live = true;
    setReadiness(null);
    if (draft?.revision)
      rpc
        .call('profiles.readiness', { profileId: draft.profile.profileId, editorContext })
        .then((value) => {
          if (live) setReadiness(value);
        })
        .catch(() => {
          if (live)
            setReadiness({
              modelReady: false,
              readinessCode: 'worker_catalog_unavailable',
              validationContext: tr('Model readiness could not be checked. The saved profile is retained.'),
              projectAccess: 'not_evaluated',
              enabled: draft.settings.enabled,
            });
        });
    return () => {
      live = false;
    };
  }, [rpc, draft?.profile.profileId, draft?.revision, bbContext.projectId, bbContext.threadId]);
  useEffect(() => {
    let live = true;
    setProjectRows(null);
    if (draft?.revision)
      rpc
        .call('profiles.projects', { profileId: draft.profile.profileId })
        .then((rows) => {
          if (live) setProjectRows(rows);
        })
        .catch(() => {
          if (live) setProjectRows(undefined);
        });
    return () => {
      live = false;
    };
  }, [rpc, draft?.profile.profileId, draft?.revision]);
  useEffect(() => {
    let live = true;
    setSaved(null);
    setSpare(null);
    if (draft?.revision)
      rpc
        .call('profiles.fallback', { profileId: draft.profile.profileId })
        .then((value) => {
          if (!live) return;
          setSaved(value);
          setSpare(value.selection);
        })
        .catch(() => {
          if (live) setSaved(undefined);
        });
    return () => {
      live = false;
    };
  }, [rpc, draft?.profile.profileId, draft?.revision]);
  async function readLibrary() {
    const all: Summary[] = [];
    let cursor: string | undefined;
    do {
      const value = await rpc.call('profiles.list', cursor ? { cursor } : {});
      all.push(...value.items);
      cursor = value.nextCursor ?? undefined;
    } while (cursor);
    return all;
  }
  async function readStatuses(live = () => true) {
    try {
      const all = await rpc.call('profiles.status', null);
      if (!live()) return;
      setStatuses(new Map(all.map((value) => [value.profileId, value])));
      setStatusFailed(false);
    } catch {
      if (!live()) return;
      setStatuses(new Map());
      setStatusFailed(true);
    }
  }
  async function load() {
    setItems(await readLibrary());
    void readStatuses();
    try {
      setSuppliers(await rpc.call('profiles.vendors', null));
      setSupplierError('');
    } catch {
      setSupplierError(tr('Supplier templates could not be loaded. Refresh the library to try again.'));
    }
  }
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const all = await readLibrary();
        if (live) setItems(all);
        void readStatuses(() => live);
        try {
          const available = await rpc.call('profiles.vendors', null);
          if (live) setSuppliers(available);
        } catch {
          if (live)
            setSupplierError(tr('Supplier templates could not be loaded. Refresh the library to try again.'));
        }
      } catch (error) {
        if (live) setError(message(error));
      } finally {
        if (live) setLoading(false);
      }
    };
    void read().then(() => {
      if (live && initialProfile) void act(async () => openDraft(await rpc.call('profiles.get', { profileId: initialProfile })));
    });
    return () => {
      live = false;
    };
  }, [rpc]);
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  function patchProfile(patch: Partial<Omit<Definition, 'schemaVersion' | 'profileId'>>) {
    setDraft((current) => (current ? { ...current, profile: { ...current.profile, ...patch } } : current));
    setError('');
    setNotice('');
  }
  async function save() {
    if (!draft) return;
    await act(async () => {
      const parsed = definitionSchema.safeParse(draft.profile);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? tr('Invalid profile'));
      const profile = parsed.data;
      if (!draft.revision) {
        openDraft(await rpc.call('profiles.create', profile));
        setNotice(tr('Created OFF. Enable the profile and assign it in Projects.'));
      } else {
        const result = await rpc.call('profiles.update', {
          profileId: profile.profileId,
          expectedRevision: draft.revision,
          profile,
          settings: draft.settings,
          ...(Object.keys(assignments).length
            ? {
                assignments: Object.entries(assignments).map(([projectId, assignment]) => ({
                  projectId,
                  assignment,
                  revision: projectRows?.find((row) => row.projectId === projectId)?.revision ?? 0,
                })),
              }
            : {}),
          ...(spareChanged ? { fallback: spare } : {}),
          editorContext,
        });
        openDraft(result.record);
        setNotice(result.validationContext ?? tr('Saved. No Worker was started.'));
      }
      await load();
    });
  }
  function openProjects(target: { projectId?: string; profileId?: string } = {}) {
    leaveEditor(() => {
      openDraft(null);
      setShowImport(false);
      setExported('');
      setProjects(target);
    });
  }
  function fix(problem: StatusFix, item: Summary) {
    if (problem === 'access') openProjects();
    else edit(item, problem);
  }
  function edit(item: Summary, target?: 'model' | 'projects') {
    leaveEditor(() => {
      void act(async () => {
        const record = await rpc.call('profiles.get', { profileId: item.profileId });
        focusModel.current = target === 'model';
        openDraft(record);
        setPane(target === 'projects' ? 'projects' : 'main');
        setShowImport(false);
        setExported('');
      });
    });
  }
  function toggleProfile(item: Summary, enabled: boolean, scope = false) {
    leaveEditor(() => {
      void act(async () => {
        const record = await rpc.call('profiles.get', { profileId: item.profileId });
        if (record.revision !== item.revision) throw new Error('revision_conflict');
        const result = await rpc.call('profiles.update', {
          profileId: item.profileId,
          expectedRevision: item.revision,
          profile: record.profile,
          settings: scope
            ? { ...record.settings, projects: { mode: enabled ? 'all' : 'selected', ids: [] } }
            : { ...record.settings, enabled },
          editorContext,
        });
        if (draft?.profile.profileId === item.profileId) openDraft(result.record);
        setNotice(
          scope
            ? tr('Project default saved. Individual assignments still apply.')
            : enabled
              ? (result.validationContext ?? tr('Profile enabled. Router access and runtime checks still apply.'))
              : tr('Profile disabled. Existing operations keep their recorded snapshots.'),
        );
        await load();
      });
    });
  }
  function cloneProfile(item: Summary) {
    leaveEditor(() => {
      void act(async () => {
        openDraft(
          await rpc.call('profiles.clone', { profileId: item.profileId, expectedRevision: item.revision }),
        );
        setShowImport(false);
        setExported('');
        setNotice(tr('Independent copy created OFF. Only the base profile was copied; configure projects anew.'));
        await load();
      });
    });
  }
  function exportProfile(profileId: string) {
    leaveEditor(() => {
      void act(async () => {
        openDraft(null);
        setShowImport(false);
        setExported(JSON.stringify(await rpc.call('profiles.export', { profileId }), null, 2));
        setExportedId(profileId);
      });
    });
  }
  function download() {
    const url = URL.createObjectURL(new Blob([exported], { type: 'application/json' })),
      link = document.createElement('a');
    link.href = url;
    link.download = `${exportedId}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }
  function compareSupplier(profileId: string) {
    leaveEditor(
      () =>
        void act(async () => {
          const record = await rpc.call('profiles.get', { profileId });
          const preview = await rpc.call('profiles.vendorPreview', { profileId });
          if (record.revision !== preview.revision) throw new Error('revision_conflict');
          openDraft(record);
          setShowImport(false);
          setExported('');
          setUpdate(preview);
        }),
    );
  }
  async function applySupplier(fields: EditableField[]) {
    if (!update) return;
    await act(async () => {
      const record = await rpc.call('profiles.vendorApply', {
        profileId: update.profileId,
        expectedRevision: update.revision,
        token: update.token,
        fields,
        editorContext,
      });
      openDraft(record);
      setNotice(tr('Profile update accepted. Model and project settings preserved.'));
      await load();
    });
  }
  function updateAll() {
    leaveEditor(
      () =>
        void act(async () => {
          const result = await rpc.call('profiles.updateAll', {
            updates: updates.map(({ profileId, revision, version }) => ({ profileId, revision, version })),
            editorContext,
          });
          openDraft(null);
          setShowImport(false);
          setExported('');
          setNotice(
            tr('Updates accepted') === 'Updates accepted'
              ? `Accepted ${result.accepted} profile updates. Changed text in ${result.changed}. Your edits and settings were preserved.`
              : tr('Updates accepted') +
                  ': ' +
                  result.accepted +
                  '. ' +
                  tr('Changed profiles') +
                  ': ' +
                  result.changed,
          );
          await load();
        }),
    );
  }
  async function importProfile(importMode: 'create' | 'copy' | 'update') {
    await act(async () => {
      const record = await rpc.call('profiles.import', {
        jsonText: json,
        mode: importMode,
        ...(importMode === 'update' ? { expectedRevision: importPreview!.existing!.revision } : {}),
        editorContext,
      });
      openDraft(record);
      setShowImport(false);
      setJson('');
      setImportPreview(null);
      setNotice(
        importMode === 'update'
          ? tr(
              'Imported definition updated. Local activation and project settings retained. Each launch will ask for your permission in every project until you change this.',
            )
          : tr(
              'Imported OFF. Model and project scope need your review. Each launch will ask for your permission until you change this in the profile.',
            ),
      );
      await load();
    });
  }
  const feedback = (
    <>
      {notice ? (
        <p role="status" className="text-xs leading-5 text-muted-foreground">
          {tr(notice)}
        </p>
      ) : null}
      {error ? (
        <div role="alert" className="space-y-2 text-xs leading-5 text-destructive">
          <p>
            {error.includes('revision_conflict')
              ? tr('This profile was changed in another editor. Your unsaved changes are still here.')
              : tr(error)}
          </p>
          <p>
            {error.includes('revision_conflict')
              ? tr(
                  'Choose Edit for this profile in the library to load the latest version. Keep a copy of any text you need before confirming Discard changes.',
                )
              : error.includes('profile_id_conflict')
                ? tr(
                    'This identity already exists. Inspect the import to update that profile explicitly, or import an independent copy.',
                  )
                : tr('Correct the invalid fields or reload the saved profile after keeping any text you need.')}
          </p>
        </div>
      ) : null}
    </>
  );
  const textField = (field: keyof typeof labels) =>
    draft ? (
      <div key={field} className="space-y-2">
        <label htmlFor={`${id}-${field}`} className="block text-xs font-medium text-foreground">
          {tr(labels[field])}
        </label>
        {field === 'name' ? (
          <Input
            id={`${id}-${field}`}
            maxLength={80}
            value={draft.profile[field]}
            onChange={(event) => patchProfile({ [field]: event.target.value })}
          />
        ) : (
          <Textarea
            id={`${id}-${field}`}
            rows={field === 'description' ? 2 : 6}
            maxLength={2000}
            value={draft.profile[field]}
            onChange={(event) => patchProfile({ [field]: event.target.value })}
          />
        )}
      </div>
    ) : null;
  const aboutFields = (
    <Section title={tr('Name and purpose')}>{(['name', 'description'] as const).map(textField)}</Section>
  );
  const compareButton =
    draft?.metadata.origin === 'vendor' ? (
      <Button onClick={() => compareSupplier(draft.profile.profileId)}>
        {supplierById.get(draft.profile.profileId)?.updateAvailable
          ? tr('Review update')
          : tr('Compare with standard profile')}
      </Button>
    ) : null;
  if (projects)
    return (
      <ProjectProfiles
        extra={extra}
        current={projects.projectId ?? bbContext.projectId}
        expandProfile={projects.profileId}
        back={() => {
          setProjects(false);
          void act(load);
        }}
      />
    );
  return (
    <div
      className={`relative min-w-0 space-y-5 ${page && workspaceOpen ? 'min-h-[42rem]' : ''}`}
      onClickCapture={(event) => {
        if (
          event.target instanceof Element &&
          !editorRef.current?.contains(event.target) &&
          !event.target.closest('[role="menu"]')
        ) {
          const button = event.target.closest<HTMLElement>('button,summary');
          if (button) openerRef.current = button;
        }
      }}
    >
      <nav className={tabRow}>
        <Tab active>{tr('Profiles')}</Tab>
        <Tab disabled={busy} active={false} onClick={() => openProjects()}>
          {tr('Projects')}
        </Tab>
        {extra?.(leaveEditor)}
      </nav>
      {page && routerSettings?.enabled === false ? (
        <p role="status" className="rounded-md border border-border p-3 text-sm">
          {tr('Delegation is OFF. Profiles will not run until you turn it on at the top of the page.')}
        </p>
      ) : null}
      <div
        className={
          page && workspaceOpen
            ? 'hidden min-w-0 lg:block lg:w-[calc(36%-1rem)] lg:max-w-[calc(100%-25rem)]'
            : 'min-w-0'
        }
      >
        <Section
          first={page}
          title={page ? tr('Profile library') : tr('Subagent profiles')}
          description={tr(
            'Supplier and personal profiles share this library. Creating, importing and cloning start OFF.',
          )}
        >
          {!page ? (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => leaveEditor(() => onResearch?.())}>{tr('Common fallback settings')}</Button>
              <Button onClick={() => leaveEditor(() => onProjects?.())}>{tr('Router access')}</Button>
            </div>
          ) : null}
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <Button
                id={`${id}-create`}
                variant="default"
                disabled={busy}
                onClick={() =>
                  leaveEditor(() => {
                    openDraft(blank());
                    setError('');
                    setNotice('');
                    setExported('');
                    setShowImport(false);
                  })
                }
              >
                {tr('Create profile')}
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  leaveEditor(() => {
                    openDraft(null);
                    setShowImport((value) => !value);
                    setExported('');
                  })
                }
              >
                {tr('Import profile')}
              </Button>
              <Button disabled={busy} onClick={() => act(load)}>
                {tr('Refresh profiles')}
              </Button>
            </div>
            <p className="text-xs tabular-nums text-muted-foreground">
              {visible.length} {tr('of')} {items.length} {tr('profiles')}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 space-y-2 sm:max-w-sm">
              <label htmlFor={`${id}-search`} className="block text-xs font-medium">
                {tr('Find a profile')}
              </label>
              <Input
                id={`${id}-search`}
                type="search"
                placeholder={tr('Search by name, code or GUID')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div className="min-w-0 space-y-2">
              <label htmlFor={`${id}-filter`} className="block text-xs font-medium">
                {tr('Show profiles')}
              </label>
              <select
                id={`${id}-filter`}
                className="w-full rounded-md border border-input bg-background p-2 text-sm"
                value={filter}
                onChange={(event) => setFilter(event.target.value as typeof filter)}
              >
                <option value="all">{tr('All profiles')}</option>
                <option value="vendor">{tr('Supplier profiles')}</option>
                <option value="user">{tr('My profiles')}</option>
              </select>
            </div>
          </div>
          {updates.length > 1 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
              <div className="min-w-0 text-sm">
                <p className="font-medium">
                  {updates.length} {tr('profile updates available')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {tr(
                    'Update all profiles, including hidden results. Keep your edits and settings. Review individual changes before accepting if needed.',
                  )}
                </p>
              </div>
              <Button disabled={busy} variant="default" onClick={updateAll}>
                {tr('Update all')}
              </Button>
            </div>
          ) : null}
          <ProfileRegistry
            onUpdate={compareSupplier}
            items={visible}
            selectedId={draft?.profile.profileId ?? deleting?.profileId}
            busy={busy}
            loading={loading}
            compact={page && workspaceOpen}
            origin={origin}
            hasUpdate={(profileId) => !!supplierById.get(profileId)?.updateAvailable}
            onToggle={toggleProfile}
            statuses={statuses}
            onFix={fix}
            onStatistics={onStatistics && ((item) => leaveEditor(() => onStatistics(item.profileId)))}
            onAction={(action, item) => {
              if (action === 'edit') edit(item);
              else if (action === 'clone') cloneProfile(item);
              else if (action === 'export') exportProfile(item.profileId);
              else
                leaveEditor(() => {
                  setDeleting(item);
                  setShowImport(false);
                  setFocusEpoch((value) => value + 1);
                });
            }}
          />
          {statusFailed ? (
            <p className="text-xs text-muted-foreground">
              {tr('Could not check where profiles are available. Refresh profiles to try again.')}
            </p>
          ) : null}
          {!loading && !visible.length ? (
            <p className="py-3 text-xs leading-5 text-muted-foreground">
              {items.length
                ? tr('No profiles match your search or filter.')
                : tr(
                    'No profiles in the library. Create a role, import a profile or add a standard profile below.',
                  )}
            </p>
          ) : null}
          <p className="text-xs leading-5 text-muted-foreground">
            {tr(
              'Saved base models and scope are shown. Project overrides and Router access still apply. Select a profile name to edit.',
            )}
          </p>
          {!supplierError && missingSuppliers.length > 0 && (
            <details className="space-y-3">
              <summary className="cursor-pointer text-xs font-medium">
                {tr('Add or restore standard profiles')}
              </summary>
              {missingSuppliers.map((supplier) => (
                <div
                  key={supplier.profileId}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border py-2"
                >
                  <span className="break-words text-xs">
                    {supplier.name} {tr('· version')} {supplier.version}
                  </span>
                  <Button
                    disabled={busy}
                    aria-label={`${supplier.deleted ? tr('Restore') : tr('Add')} ${tr('standard')} ${supplier.name}`}
                    onClick={() =>
                      leaveEditor(() => {
                        void act(async () => {
                          openDraft(
                            await rpc.call('profiles.restore', {
                              profileId: supplier.profileId,
                              expectedRevision: supplier.revision,
                            }),
                          );
                          setShowImport(false);
                          setNotice(
                            tr('Standard profile added OFF. Configure its model and projects before enabling.'),
                          );
                          await load();
                        });
                      })
                    }
                  >
                    {supplier.deleted ? tr('Restore') : tr('Add')}
                  </Button>
                </div>
              ))}
            </details>
          )}
          {supplierError ? (
            <p role="alert" className="text-xs leading-5 text-destructive">
              {tr(supplierError)}
            </p>
          ) : null}
        </Section>
      </div>
      {!page || workspaceOpen ? (
        <div
          className={page ? 'pointer-events-none absolute inset-x-0 bottom-0 top-12 z-20 flex justify-end' : ''}
        >
          <div
            ref={editorRef}
            tabIndex={-1}
            role="region"
            className={
              page
                ? 'pointer-events-auto sticky top-4 max-h-[75dvh] min-w-0 w-full space-y-5 overflow-y-auto lg:w-[64%] lg:min-w-96 lg:max-w-2xl overscroll-contain rounded-md border border-border bg-background p-4 [overflow-wrap:anywhere] focus:outline-none sm:p-6'
                : 'min-w-0 space-y-5 [overflow-wrap:anywhere] focus:outline-none'
            }
            aria-label={tr('Profile workspace')}
          >
            {page ? (
              <div className="flex min-w-0 items-center justify-between gap-3 border-b border-border pb-3">
                <h2 className="min-w-0 [overflow-wrap:anywhere] text-base font-medium">
                  {deleting
                    ? tr('Delete') + ' ' + deleting.name + '?'
                    : update
                      ? tr('Profile update')
                      : showImport
                        ? tr('Import profile')
                        : exported
                          ? tr('Export profile')
                          : draft?.revision
                            ? draft.profile.name
                            : tr('New profile')}
                </h2>
                <Button
                  disabled={busy}
                  className="shrink-0"
                  onClick={closeWorkspace}
                  aria-label={tr('Close profile workspace')}
                >
                  {tr('Close')}
                </Button>
              </div>
            ) : null}
            {page && draft && !update && !deleting ? null : feedback}
            {pendingAction ? (
              <div ref={guardRef} role="alert" className="space-y-3 rounded-md border border-border p-4">
                <p className="text-sm font-medium">{tr('Keep your unsaved changes?')}</p>
                <p className="text-xs leading-5 text-muted-foreground">
                  {tr('Continue editing to save this profile, or discard your changes to continue.')}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="default"
                    onClick={() => {
                      setPendingAction(null);
                      editorRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    {tr('Continue editing')}
                  </Button>
                  <Button onClick={discard}>{tr('Discard changes')}</Button>
                </div>
              </div>
            ) : null}
            {deleting ? (
              <Section
                titleHidden={page && 'title'}
                title={tr('Delete') + ' ' + deleting.name + '?'}
                description={tr(
                  'New delegations will be blocked. History and already recorded operation snapshots are retained. A supplier profile will stay deleted through plugin updates.',
                )}
              >
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        await rpc.call('profiles.delete', {
                          profileId: deleting.profileId,
                          expectedRevision: deleting.revision,
                        });
                        if (draft?.profile.profileId === deleting.profileId) openDraft(null);
                        setDeleting(null);
                        setNotice('Profile deleted. History was retained.');
                        await load();
                      })
                    }
                  >
                    {tr('Confirm delete')}
                  </Button>
                  <Button disabled={busy} onClick={() => setDeleting(null)}>
                    {tr('Cancel delete')}
                  </Button>
                </div>
              </Section>
            ) : null}
            {!page && !draft && !showImport && !exported && !deleting ? (
              <section className="space-y-2 border-t border-border py-8">
                <h2 className="text-base font-medium">{tr('Choose a profile to edit')}</h2>
                <p className="max-w-prose text-sm leading-6 text-muted-foreground">
                  {tr('Edit a supplier or personal profile, clone a saved base profile, or create a new role.')}
                </p>
              </section>
            ) : null}
            {showImport ? (
              <Section
                titleHidden={page && 'title'}
                title={tr('Profile file or text')}
                description={tr(
                  'Portable definitions retain their GUID. Local activation, project overrides and supplier ownership are not imported.',
                )}
              >
                <label htmlFor={`${id}-file`} className="block text-xs font-medium">
                  {tr('Choose profile file')}
                </label>
                <Input
                  id={`${id}-file`}
                  type="file"
                  className="h-auto cursor-pointer file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-input file:bg-transparent file:px-3 file:py-1 file:text-xs file:font-medium file:text-foreground"
                  accept=".json,application/json"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file)
                      void act(async () => {
                        if (file.size > 65536) throw new Error('Import exceeds 65536 UTF-8 bytes.');
                        setJson(await file.text());
                        setImportPreview(null);
                      });
                  }}
                />
                <label htmlFor={`${id}-json`} className="block text-xs font-medium">
                  {tr('Profile text')}
                </label>
                <Textarea
                  id={`${id}-json`}
                  rows={9}
                  value={json}
                  onChange={(event) => {
                    setJson(event.target.value);
                    setImportPreview(null);
                  }}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy || !json.trim()}
                    onClick={() =>
                      act(async () =>
                        setImportPreview(await rpc.call('profiles.importPreview', { jsonText: json })),
                      )
                    }
                  >
                    {tr('Inspect import')}
                  </Button>
                  <Button
                    disabled={busy || !json.trim() || !!importPreview?.existing}
                    onClick={() => importProfile('create')}
                  >
                    {tr('Import as disabled profile')}
                  </Button>
                  {page ? null : (
                    <Button disabled={busy} onClick={() => setShowImport(false)}>
                      {tr('Close import')}
                    </Button>
                  )}
                </div>
                {importPreview ? (
                  <div className="space-y-3 border-t border-border pt-4">
                    <p className="break-words text-sm font-medium">{importPreview.profile.name}</p>
                    <p className="break-all text-xs text-muted-foreground">{importPreview.profile.profileId}</p>
                    <p className="text-xs leading-5 text-muted-foreground">
                      {importPreview.existing
                        ? tr(
                            'This GUID already exists. Updating preserves its local activation and projects; an independent copy receives a new GUID and starts OFF.',
                          )
                        : tr('This GUID is not installed. Import creates a new profile OFF.')}
                    </p>
                    <div className="grid min-w-0 gap-3 md:grid-cols-2">
                      {importPreview.existing ? (
                        <details className="min-w-0">
                          <summary className="cursor-pointer text-xs font-medium">
                            {tr('Current saved definition')}
                          </summary>
                          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words p-2 text-xs">
                            {fieldValue(importPreview.existing.profile)}
                          </pre>
                        </details>
                      ) : null}
                      <details className="min-w-0">
                        <summary className="cursor-pointer text-xs font-medium">
                          {tr('Incoming definition')}
                        </summary>
                        <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words p-2 text-xs">
                          {fieldValue(importPreview.profile)}
                        </pre>
                      </details>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {importPreview.existing && !importPreview.existing.metadata.deleted ? (
                        <Button disabled={busy} onClick={() => importProfile('update')}>
                          {tr('Update existing profile')}
                        </Button>
                      ) : null}
                      <Button disabled={busy} onClick={() => importProfile('copy')}>
                        {tr('Import as independent copy')}
                      </Button>
                    </div>
                    {importPreview.existing?.metadata.deleted ? (
                      <p className="text-xs leading-5 text-muted-foreground">
                        {tr(
                          'This profile was deleted. Restore a standard profile explicitly, or import an independent copy.',
                        )}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </Section>
            ) : null}
            {update ? (
              <ProfileUpdatePreview
                key={update.token}
                preview={update}
                busy={busy}
                onApply={(fields) => void applySupplier(fields)}
                name={draft?.profile.name ?? ''}
                available={!!supplierById.get(update.profileId)?.updateAvailable}
                onClose={closeWorkspace}
              />
            ) : null}
            {draft && !update && !deleting ? (
              <>
                {draft.revision && supplierById.get(draft.profile.profileId)?.updateAvailable
                  ? compareButton
                  : null}
                {draft.revision ? (
                  <SettingRow
                    id={`${id}-enabled`}
                    title={tr('Enable this profile')}
                    description={tr(
                      'Saved with the profile. Router project access and Manager permissions still apply.',
                    )}
                  >
                    <Switch
                      id={`${id}-enabled`}
                      disabled={busy || !!pendingAction}
                      checked={draft.settings.enabled}
                      onCheckedChange={(enabled) =>
                        setDraft({ ...draft, settings: { ...draft.settings, enabled } })
                      }
                    />
                  </SettingRow>
                ) : null}
                {draft.revision &&
                !(draft.profile.selection && statuses.get(draft.profile.profileId)?.reason === 'model_not_configured') ? (
                  <StatusLine
                    status={statuses.get(draft.profile.profileId)}
                    name={draft.profile.name}
                    disabled={busy}
                    onFix={(problem) => {
                      if (problem === 'access') openProjects();
                      else if (problem === 'projects') setPane('projects');
                      else {
                        focusModel.current = true;
                        setPane('main');
                      }
                    }}
                  />
                ) : null}
                <Section
                  first={page}
                  titleHidden={page && draft.revision > 0}
                  title={
                    page
                      ? tr('Profile settings')
                      : draft.revision
                        ? `${tr('Edit')} ${draft.profile.name}`
                        : tr('New profile')
                  }
                  description={
                    draft.revision
                      ? tr('Changes are saved to the same catalogue used by Settings.')
                      : tr('Save the base profile first. Activation and projects are configured afterwards.')
                  }
                >
                  <fieldset disabled={busy} className="min-w-0 space-y-4 border-0 p-0">
                    <legend className="sr-only">{tr('Profile editor')}</legend>
                    {draft.revision ? (
                      <nav className={tabRow} aria-label={tr('Profile sections')}>
                        {(
                          [
                            ['main', 'Main'],
                            ['instructions', 'Instructions'],
                            ['projects', 'Where it works'],
                          ] as const
                        ).map(([key, title]) => (
                          <Tab key={key} active={pane === key} onClick={() => setPane(key)}>
                            {tr(title)}
                            {key === 'projects' && projectRows
                              ? ` (${connectedProjects(projectRows, assignments, draft.settings.projects.mode === 'all').filter((row) => row.open).length})`
                              : ''}
                          </Tab>
                        ))}
                      </nav>
                    ) : null}
                    <div hidden={pane !== 'main'} className="space-y-4">
                      {draft.revision ? null : aboutFields}
                      <Section
                        first={draft.revision > 0}
                        title={tr('Worker model')}
                        description={tr(
                          'Select one native model. Availability is checked before activation and again in the actual Manager environment on every run.',
                        )}
                      >
                        {draft.metadata.origin === 'vendor' &&
                          !draft.profile.selection &&
                          suggestedModels[draft.profile.profileId] && (
                            <p className="text-sm">
                              {tr('Suggested model')}: {suggestedModels[draft.profile.profileId]}
                            </p>
                          )}
                        {draft.profile.selection ||
                        statuses.get(draft.profile.profileId)?.reason === 'model_not_configured' ? null : (
                          <p className="text-xs text-muted-foreground">
                            {tr('Model not configured. You can save the profile OFF.')}
                          </p>
                        )}
                        <ModelChoice
                          key={`${draft.profile.profileId}:${draft.revision}`}
                          id={`${id}-choose-model`}
                          value={draft.profile.selection}
                          start={{
                            text: tr('Fill in the default model'),
                            hint: 'The BB default model is filled in. Check it or choose another one in the list above.',
                            load: (use) =>
                              void act(async () => use(await rpc.call('profiles.modelSeed', editorContext))),
                          }}
                          onChange={(selection) => patchProfile({ selection })}
                          onClear={{
                            text: tr('Clear profile model'),
                            run: () => patchProfile({ selection: null }),
                          }}
                        />
                        {readiness ? (
                          <div className="space-y-1 text-xs leading-5 text-muted-foreground">
                            {readiness.readinessCode === 'model_not_configured' ? null : (
                              <>
                                <p>
                                  {readiness.modelReady
                                    ? tr('Saved model is ready in this context.')
                                    : tr('Saved model not ready') + ': ' + tr(readiness.readinessCode ?? '') + '.'}
                                </p>
                                <p>
                                  {tr('Editor project') === 'Editor project'
                                    ? readiness.validationContext
                                    : readiness.validationContext
                                        .replace(/^Editor project /, tr('Editor project') + ' ')
                                        .replace(/^Editor environment /, tr('Editor environment') + ' ')
                                        .replace(/\(project /, '(' + tr('Project') + ' ')
                                        .replace(/^BB catalogue context .*?;/, tr('BB catalogue context') + ';')
                                        .replace(
                                          '; each run validates its Manager environment.',
                                          '. ' + tr('Each run validates its Manager environment.'),
                                        )}
                                </p>
                              </>
                            )}
                            {readiness.projectAccess !== 'not_evaluated' ? (
                              <p>
                                {
                                  (
                                    {
                                      project_off: tr('Router access is OFF.'),
                                      scope_mismatch: tr('This project is outside the saved profile scope.'),
                                      manager_denied: tr('This Manager is not allowed by Router access settings.'),
                                      allowed: tr(
                                        'Saved scope and project/Manager access allow further runtime checks.',
                                      ),
                                    } as Record<string, string>
                                  )[readiness.projectAccess]
                                }
                              </p>
                            ) : null}
                          </div>
                        ) : null}
                      </Section>
                      {draft.revision ? (
                        <Section
                          title={tr('Fallback model (optional)')}
                          description={tr(
                            'Starts instead of the base model while that one cannot work: its limit or credits are used up, it needs a sign-in or it is not responding. Once the base model is available again, the next launch uses it.',
                          )}
                        >
                          {saved === undefined ? (
                            <p role="alert" className="text-xs text-destructive">
                              {tr('The fallback model could not be loaded. Reopen the profile to try again.')}
                            </p>
                          ) : saved ? (
                            <>
                              {saved.active && draft.profile.selection ? (
                                <p role="status" className="text-xs leading-5">
                                  {tr('The fallback model works now')}:{' '}
                                  {fallbackReason(
                                    { model: draft.profile.selection.model, reason: saved.active.reason },
                                    tr,
                                  )}
                                  .{' '}
                                  {fill(tr('Launches after {time} will use the base model again.'), {
                                    time: dateClock(
                                      saved.active.until,
                                      new Date(saved.active.until).toDateString() !== new Date().toDateString(),
                                    ),
                                  })}
                                </p>
                              ) : null}
                              <ModelChoice
                                key={`${draft.profile.profileId}:${draft.revision}`}
                                value={spare}
                                start={{
                                  text: tr('Add a fallback model'),
                                  hint: 'A starting model is filled in. Check it or choose another one in the list above.',
                                  load: (use) =>
                                    void act(async () =>
                                      use(
                                        await rpc.call('profiles.modelSeed', {
                                          ...editorContext,
                                          ...(draft.profile.selection
                                            ? { avoidProvider: draft.profile.selection.providerId }
                                            : {}),
                                        }),
                                      ),
                                    ),
                                }}
                                onChange={(selection) => {
                                  setSpare(selection);
                                  setNotice('');
                                }}
                                onClear={{ text: tr('Remove the fallback model'), run: () => setSpare(null) }}
                              />
                              {spare && spare.providerId === draft.profile.selection?.providerId ? (
                                <p className="text-xs leading-5">
                                  {spare.model === draft.profile.selection.model
                                    ? tr('This is the base model itself, so it will not help. Choose another one.')
                                    : tr(
                                        'Both models belong to one provider. If its shared limit is used up, the fallback model will not work either.',
                                      )}
                                </p>
                              ) : null}
                            </>
                          ) : null}
                        </Section>
                      ) : null}
                      <Section
                        title={tr('Launch')}
                        description={tr(
                          'How the Workers of this profile start.',
                        )}
                      >
                        {draft.revision ? (
                          <>
                            <div className="space-y-2">
                              <label htmlFor={`${id}-approval`} className="block text-xs font-medium">
                                {tr('Profile Worker approval')}
                              </label>
                              <select
                                id={`${id}-approval`}
                                className="w-full rounded-md border border-input bg-background p-2 text-sm"
                                value={draft.settings.consentMode}
                                onChange={(event) =>
                                  setDraft({
                                    ...draft,
                                    settings: {
                                      ...draft.settings,
                                      consentMode: event.target.value as UnifiedRecord['settings']['consentMode'],
                                    },
                                  })
                                }
                              >
                                <option value="PREAUTHORIZED">{tr('Preauthorized')}</option>
                                <option value="EXPLICIT_REQUIRED">{tr('Native Allow once for each Worker')}</option>
                              </select>
                            </div>
                            <p className="text-xs leading-5 text-muted-foreground">
                              {tr(
                                'Preauthorization is a Router setting. BB permissions and user restrictions still apply.',
                              )}
                            </p>
                          </>
                        ) : null}
                        <div className="space-y-2">
                          <label htmlFor={`${id}-limit`} className="block text-xs font-medium">
                            {tr('Profile concurrent Workers per root Manager')}
                          </label>
                          <Input
                            id={`${id}-limit`}
                            type="number"
                            min={1}
                            max={2147483647}
                            value={draft.profile.maxConcurrentWorkers}
                            onChange={(event) => patchProfile({ maxConcurrentWorkers: Number(event.target.value) })}
                          />
                        </div>
                        <div className="space-y-2">
                          <label htmlFor={`${id}-wait`} className="block text-xs font-medium">
                            {tr('Execution mode')}
                          </label>
                          <select
                            id={`${id}-wait`}
                            className="w-full rounded-md border border-input bg-background p-2 text-sm"
                            value={draft.profile.waitSeconds === 0 ? 0 : 45}
                            onChange={(event) => patchProfile({ waitSeconds: Number(event.target.value) })}
                          >
                            <option value={45}>{tr('Auto')}</option>
                            <option value={0}>{tr('Background')}</option>
                          </select>
                          <p className="text-xs text-muted-foreground">
                            {tr('Auto: Router waits for the result up to 45 seconds. Background: it does not wait.')}
                          </p>
                        </div>
                      </Section>
                      {draft.revision ? aboutFields : null}
                    </div>
                    <div hidden={draft.revision > 0 && pane !== 'instructions'} className="space-y-4">
                      {(['managerInstructions', 'workerInstructions', 'expectedOutput'] as const).map(textField)}
                      <InstructionBudget profile={draft.profile} />
                    </div>
                    <div hidden={pane !== 'main'}>
                      <details
                        key={draft.profile.profileId + '-more'}
                        open={!draft.revision}
                        className="rounded-md border border-border p-3"
                      >
                        <summary className="cursor-pointer text-sm font-medium">{tr('Advanced information')}</summary>
                        <div className="mt-3 space-y-4 text-xs text-muted-foreground">
                        <div className="space-y-2">
                          <label htmlFor={`${id}-code`} className="block text-xs font-medium">
                            {tr('Profile code')}
                          </label>
                          <Input
                            id={`${id}-code`}
                            maxLength={64}
                            placeholder={tr('Optional display code')}
                            value={draft.profile.code}
                            onChange={(event) => patchProfile({ code: event.target.value })}
                          />
                        </div>
                          {draft.revision ? (
                            <>
                              <div className="space-y-2">
                                <label htmlFor={`${id}-guid`} className="block text-xs font-medium">
                                  {tr('Profile ID')}
                                </label>
                                <Input
                                  id={`${id}-guid`}
                                  readOnly
                                  value={draft.revision ? draft.profile.profileId : tr('Assigned on save')}
                                  aria-describedby={`${id}-guid-help`}
                                />
                                <p id={`${id}-guid-help`} className="text-xs text-muted-foreground">
                                  {tr('The GUID stays the same when you rename or edit a profile.')}
                                </p>
                              </div>
                              <p>
                                {tr('Local revision:')} {draft.revision}
                              </p>
                              {draft.metadata.vendorVersion ? (
                                <p>
                                  {tr('Standard version:')} {draft.metadata.vendorVersion}
                                </p>
                              ) : null}
                              {draft.metadata.origin === 'vendor' && draft.metadata.baseline === null ? (
                                <p>{tr('Migrated settings; review supplier defaults before applying updates.')}</p>
                              ) : null}
                              {draft.metadata.cloneSource ? (
                                <p className="break-words">
                                  {tr('Cloned from')}{' '}
                                  {items.find((item) => item.profileId === draft.metadata.cloneSource!.profileId)
                                    ?.name ?? draft.metadata.cloneSource.profileId}
                                  {tr(', revision')} {draft.metadata.cloneSource.revision}
                                  {tr('. This copy is independent.')}
                                </p>
                              ) : null}
                            </>
                          ) : null}
                          {supplierById.get(draft.profile.profileId)?.updateAvailable ? null : compareButton}
                        </div>
                      </details>
                    </div>
                    {draft.revision && pane === 'projects' ? (
                      <ProfileProjects
                        rows={projectRows}
                        changes={assignments}
                        all={draft.settings.projects.mode === 'all'}
                        onAll={(all) =>
                          setDraft({
                            ...draft,
                            settings: {
                              ...draft.settings,
                              projects: all
                                ? { mode: 'all', ids: [] }
                                : { mode: 'selected', ids: JSON.parse(savedDraft).settings.projects.ids },
                            },
                          })
                        }
                        onChange={setAssignments}
                        onConfigure={(projectId) =>
                          openProjects({ projectId, profileId: draft.profile.profileId })
                        }
                      />
                    ) : null}
                    <div className="sticky -bottom-4 z-10 space-y-2 sm:-bottom-6 border-t border-border bg-background py-3">
                      {page ? feedback : null}
                      <div className="flex flex-wrap items-center gap-2">
                        <Button variant="default" disabled={draft.revision > 0 && !baseDirty} onClick={save}>
                          {draft.revision ? tr('Save profile') : tr('Create disabled profile')}
                        </Button>
                        {draft.revision ? (
                          <Button
                            disabled={!baseDirty}
                            onClick={() => {
                              setDraft(JSON.parse(savedDraft));
                              setAssignments({});
                              setSpare(saved?.selection ?? null);
                              setError('');
                            }}
                          >
                            {tr('Discard edits')}
                          </Button>
                        ) : null}
                        {page ? null : <Button onClick={closeWorkspace}>{tr('Close editor')}</Button>}
                        <span role="status" className="text-xs">
                          {baseDirty ? tr('Unsaved changes') : ''}
                        </span>
                      </div>
                    </div>
                  </fieldset>
                </Section>
              </>
            ) : null}
            {exported ? (
              <Section
                titleHidden={page && 'title'}
                title={tr('Exported profile')}
                description={tr(
                  'Portable definition with the same GUID. Local activation, projects and supplier metadata are excluded.',
                )}
              >
                <label htmlFor={`${id}-export`} className="sr-only">
                  {tr('Exported profile')}
                </label>
                <Textarea id={`${id}-export`} readOnly rows={10} value={exported} />
                <Button onClick={download}>{tr('Download profile')}</Button>
              </Section>
            ) : null}
          </div>
        </div>
      ) : null}
      {page && !workspaceOpen ? feedback : null}
    </div>
  );
}
