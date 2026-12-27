import { useTranslate } from './language.js';
import { fallbackReason, fallbackReasons, type FallbackReason } from './fallback-text.js';
import { composeManagerInstructions, type ManagerPolicies } from './manager-policies.js';
import { Fragment, useEffect, useState, useId } from 'react';
import {
  definePluginApp,
  useRpc,
  useSettings,
  experimental_ProviderModelPicker as ProviderModelPicker,
} from '@get-bb/plugin-sdk/app';
import type { PluginPendingInteractionProps, ExperimentalProviderModelPickerValue } from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.js';
import {
  emptyProjectConfig,
  projectConfigSchema,
  globalConfigSchema,
  type RoutingSettings,
  type ProjectConfig,
} from './configuration.js';
import { Button, Switch, Input, SettingRow, Section, Badge, Textarea } from './settings-ui.js';
import { NamedPicker } from './named-picker.js';
import { ProfileCatalogueSettings } from './profile-settings.js';
import { ActivityMapControl, prepareStats, ProfilePage, RouterControl } from './profile-page.js';
import { registerActivity } from './activity-slots.js';

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string')
    return error.message;
  return 'The request failed. Configuration was not saved.';
}

function fingerprint(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    _key === 'serviceTier' && item === 'default'
      ? undefined
      : item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, item[key]]),
          )
        : item,
  );
}

export function ProjectWorkerSettings({
  projectId,
  projectName,
  advanced = false,
  onSaved,
  refreshKey = 0,
}: {
  projectId?: string;
  projectName?: string;
  advanced?: boolean;
  onSaved?: () => void;
  refreshKey?: number;
}) {
  const tr = useTranslate();
  const rpc = useRpc<typeof rpcContract>();
  const { values } = useSettings();
  const [config, setConfig] = useState<ProjectConfig | null>(null);
  const [inherited, setInherited] = useState(false);
  const [allowAll, setAllowAll] = useState(false);
  const [commonEnabled, setCommonEnabled] = useState(false);
  const [effectiveSelection, setEffectiveSelection] = useState<ExperimentalProviderModelPickerValue | null>(null);
  const [effectiveProfile, setEffectiveProfile] = useState<ProjectConfig['profiles']['RESEARCH'] | null>(null);
  const [candidate, setCandidate] = useState<ExperimentalProviderModelPickerValue | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedFingerprint, setSavedFingerprint] = useState<string | null>(null);
  const formId = useId();
  const [errorText, setErrorText] = useState('');
  useEffect(() => {
    let live = true;
    setConfig(null);
    setCandidate(null);
    setSavedFingerprint(null);
    const load = async () => {
      if (projectId) {
        const response = await rpc.call('project.get', { projectId });
        const result = { ...response, config: projectConfigSchema.parse(response.config) };
        if (!live) return;
        setConfig(result.config);
        setEffectiveProfile(result.effectiveProfile ?? null);
        setCandidate(result.config.profiles.RESEARCH.selection);
        setEffectiveSelection(result.globalSelection);
        setInherited(result.inherited);
        setCommonEnabled(result.fallbackEnabled);
        setSavedFingerprint(fingerprint(result.config));
      } else {
        const result = globalConfigSchema.parse(await rpc.call('global.get', null));
        if (!live) return;
        const { allowAllRootManagers, fallbackEnabled, ...policy } = result;
        setConfig({ ...emptyProjectConfig('global'), ...policy });
        setCandidate(result.profiles.RESEARCH.selection);
        setEffectiveSelection(result.profiles.RESEARCH.selection);
        setAllowAll(allowAllRootManagers);
        setCommonEnabled(fallbackEnabled);
        setSavedFingerprint(fingerprint(result));
      }
      if (live) setErrorText('');
    };
    load().catch((error) => {
      if (live) notify(errorMessage(error), 'error');
    });
    return () => {
      live = false;
    };
  }, [rpc, projectId]);
  useEffect(() => {
    if (!projectId || !refreshKey) return;
    let live = true;
    rpc
      .call('project.get', { projectId })
      .then((result) => {
        if (live) {
          setEffectiveSelection(result.globalSelection);
          setEffectiveProfile(result.effectiveProfile ?? null);
          setCommonEnabled(result.fallbackEnabled);
        }
      })
      .catch(() => {
        if (live) setErrorText('Cannot refresh the common fallback model. Reopen settings to retry.');
      });
    return () => {
      live = false;
    };
  }, [rpc, projectId, refreshKey]);
  function notify(text: string, _kind: 'error' = 'error') {
    setErrorText(text);
  }
  function change(patch: Partial<ProjectConfig>) {
    setConfig((c) => (c ? { ...c, ...patch } : c));
    setErrorText('');
  }
  function changeResearch(patch: Partial<ProjectConfig['profiles']['RESEARCH']>) {
    setConfig((current) =>
      current
        ? { ...current, profiles: { ...current.profiles, RESEARCH: { ...current.profiles.RESEARCH, ...patch } } }
        : current,
    );
    setErrorText('');
  }
  async function loadPicker() {
    if (!config) return;
    setBusy(true);
    try {
      const value = await (projectId
        ? rpc.call('project.modelSeed', { projectId })
        : rpc.call('global.modelSeed', null));
      setCandidate(config.profiles.RESEARCH.selection ?? value);
      setErrorText('');
    } catch (error) {
      notify(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!config || !dirty || busy) return;
    const validation = projectConfigSchema.safeParse(config);
    if (!validation.success) {
      notify('RESEARCH settings: ' + validation.error.issues[0]?.message, 'error');
      return;
    }
    if (config.allowedManagers.length > 100) {
      notify('Allowed Manager thread IDs: at most 100 entries.', 'error');
      return;
    }
    setBusy(true);
    try {
      const clean = JSON.parse(JSON.stringify(validation.data)) as ProjectConfig;
      const { projectId: ignored, enabled: removedCommonFlag, ...globalDraft } = clean;
      if (projectId) await rpc.call('project.save', clean);
      else
        await rpc.call('global.save', {
          ...globalDraft,
          allowAllRootManagers: allowAll,
          fallbackEnabled: commonEnabled,
        });
      if (projectId) setInherited(false);
      setSavedFingerprint(
        fingerprint(
          projectId ? config : { ...globalDraft, allowAllRootManagers: allowAll, fallbackEnabled: commonEnabled },
        ),
      );
      onSaved?.();
      setErrorText('');
    } catch (error) {
      notify(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  }
  async function removeOverride() {
    if (!projectId) return;
    setBusy(true);
    try {
      await rpc.call('project.remove', { projectId });
      const next = await rpc.call('project.get', { projectId });
      const loaded = projectConfigSchema.parse(next.config);
      setConfig(loaded);
      setEffectiveProfile(next.effectiveProfile ?? null);
      setCandidate(loaded.profiles.RESEARCH.selection);
      setEffectiveSelection(next.globalSelection);
      setInherited(true);
      setCommonEnabled(next.fallbackEnabled);
      setSavedFingerprint(fingerprint(loaded));
      onSaved?.();
      setErrorText('');
    } catch (error) {
      notify(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  }
  const draft = (() => {
    if (!config) return null;
    if (projectId) return config;
    const { projectId: ignored, enabled: removedFlag, ...common } = config;
    return { ...common, allowAllRootManagers: allowAll, fallbackEnabled: commonEnabled };
  })();
  const dirty = savedFingerprint !== null && draft !== null && fingerprint(draft) !== savedFingerprint;
  const source = projectId
    ? config?.profiles.RESEARCH.selection
      ? 'Project model'
      : 'Common fallback'
    : 'Common fallback';
  const summary = config?.profiles.RESEARCH.selection ?? (projectId ? effectiveSelection : null);
  const effectiveConsent = projectId
    ? (config?.profiles.RESEARCH.consentMode ?? effectiveProfile?.consentMode ?? 'PREAUTHORIZED')
    : (config?.profiles.RESEARCH.consentMode ?? 'PREAUTHORIZED');
  return (
    <div className="w-full min-w-0 max-w-3xl space-y-5 text-sm text-foreground selection:bg-primary/20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-sm font-medium">
            {projectId ? `Project settings${projectName ? ` - ${projectName}` : ''}` : 'Common fallback'}
          </h2>
          <p className="text-xs leading-5 text-muted-foreground">
            {projectId
              ? inherited
                ? commonEnabled
                  ? 'Uses the common model until personal settings are saved.'
                  : 'Choose a personal Research model for this project; common fallback is off.'
                : `Changes here apply only to ${projectName ?? 'this project'}. Clear its model to use the common fallback.`
              : 'Optional Research defaults. Personal project settings always take priority; other projects use BB normally when this fallback is off.'}
          </p>
          {projectId && config && advanced ? (
            <p className="break-all font-mono text-xs leading-5 text-muted-foreground">Project: {projectId}</p>
          ) : null}
        </div>
      </div>
      {values?.enabled !== true ? (
        <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs leading-5 text-muted-foreground">
          Enable the master delegation switch above before running Workers. You can configure and save settings
          while it is off.
        </div>
      ) : null}
      {config ? (
        <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0" aria-busy={busy}>
          <legend className="sr-only">
            {projectId ? 'Project delegation configuration' : 'Global delegation configuration'}
          </legend>
          {!projectId ? (
            <SettingRow
              id={`${formId}-fallback`}
              title={tr('Use common fallback for other projects')}
              description="Use this model when no personal model is set. Explicitly disabled projects remain excluded. Turning this off keeps the model for later."
            >
              <Switch
                id={`${formId}-fallback`}
                checked={commonEnabled}
                onCheckedChange={(enabled) => {
                  setCommonEnabled(enabled);
                  setErrorText('');
                }}
              />
            </SettingRow>
          ) : null}
          <Section
            title={tr('Research model')}
            description="Provider, model and reasoning for the Research Worker."
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-muted-foreground">RESEARCH</span>
              <Badge>{source}</Badge>
            </div>
            {summary ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="font-medium break-all">{summary.model}</span>
                <span className="text-xs text-muted-foreground">
                  {summary.providerId} / {summary.reasoningLevel}
                  {summary.serviceTier && summary.serviceTier !== 'default' ? ` / ${summary.serviceTier}` : ''}
                </span>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {projectId
                  ? commonEnabled
                    ? 'Choose a personal model or configure the common fallback model.'
                    : 'Common fallback is off. Choose a personal Research model for this project.'
                  : 'No Research model selected.'}
              </p>
            )}
            {candidate ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-3">
                <ProviderModelPicker
                  value={candidate}
                  disabled={busy}
                  className="max-w-full"
                  onChange={(selection) => {
                    setCandidate(selection);
                    changeResearch({ selection });
                  }}
                />
                {fingerprint(candidate) !== fingerprint(config.profiles.RESEARCH.selection) ? (
                  <Button
                    variant="default"
                    onClick={() => {
                      changeResearch({ selection: candidate });
                    }}
                  >
                    {tr('Confirm Worker model')}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={loadPicker}>
                {busy ? 'Please wait...' : candidate ? 'Reload catalogue' : 'Choose model'}
              </Button>
              {projectId && commonEnabled && effectiveSelection && config.profiles.RESEARCH.selection ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    changeResearch({ selection: null });
                    setCandidate(null);
                  }}
                >
                  {tr('Use global RESEARCH model')}
                </Button>
              ) : null}
              {!projectId && config.profiles.RESEARCH.selection ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    changeResearch({ selection: null });
                    setCandidate(null);
                  }}
                >
                  {tr('Clear common fallback')}
                </Button>
              ) : null}
            </div>
            {candidate && fingerprint(candidate) !== fingerprint(config.profiles.RESEARCH.selection) ? (
              <p className="text-xs leading-5 text-muted-foreground">
                Review the catalogue selection and confirm it before saving.
              </p>
            ) : null}
          </Section>
          {projectId ? (
            <Section title={tr('Delegation')}>
              <SettingRow
                id={`${formId}-enabled`}
                title={projectName ? `Enable delegation for ${projectName}` : 'Enable delegation for this project'}
                description="Personal project policy. Common fallback never overrides an explicit project exclusion."
              >
                <Switch
                  id={`${formId}-enabled`}
                  checked={config.enabled}
                  onCheckedChange={(enabled) => change({ enabled })}
                />
              </SettingRow>
              {!advanced ? (
                <p className="text-xs text-muted-foreground">
                  Normal mode allows all root threads in each enabled project. Workers cannot delegate.
                </p>
              ) : null}
            </Section>
          ) : null}
          <Section
            title={tr('RESEARCH profile')}
            description="Concurrent Workers share capacity across all requests in one Manager thread. Different Managers have independent capacity."
          >
            <SettingRow id={`${formId}-research-enabled`} title={tr('Enable RESEARCH profile')}>
              <Switch
                id={`${formId}-research-enabled`}
                checked={config.profiles.RESEARCH.enabled}
                onCheckedChange={(enabled) => changeResearch({ enabled })}
              />
            </SettingRow>
            <label htmlFor={`${formId}-limit`} className="block text-xs font-medium">
              {tr('Max Concurrent Workers')}
            </label>
            <Input
              id={`${formId}-limit`}
              type="number"
              min={1}
              step={1}
              value={config.profiles.RESEARCH.maxConcurrentWorkers ?? ''}
              placeholder={projectId ? 'Inherit common limit (default 1)' : '1'}
              aria-describedby={`${formId}-capacity-help`}
              onChange={(event) =>
                changeResearch({
                  maxConcurrentWorkers: event.target.value === '' ? undefined : Number(event.target.value),
                })
              }
            />
            <p id={`${formId}-capacity-help`} className="text-xs text-muted-foreground">
              Active, reserved and unresolved Workers occupy slots. Confirmed completion releases a slot.
              Sequential launches are unlimited; changing a limit does not stop existing Workers.
            </p>
            <p className="text-xs text-muted-foreground">
              {config.profiles.RESEARCH.maxConcurrentWorkers !== undefined
                ? `Project or common limit: ${config.profiles.RESEARCH.maxConcurrentWorkers}`
                : `Inherited effective limit: ${effectiveProfile?.maxConcurrentWorkers ?? 1}`}
            </p>
            <label htmlFor={`${formId}-consent`} className="block text-xs font-medium">
              {tr('Worker approval')}
            </label>
            <select
              id={`${formId}-consent`}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={config.profiles.RESEARCH.consentMode ?? (projectId ? '' : 'PREAUTHORIZED')}
              onChange={(e) =>
                changeResearch({
                  consentMode:
                    e.target.value === '' ? undefined : (e.target.value as 'PREAUTHORIZED' | 'EXPLICIT_REQUIRED'),
                })
              }
            >
              {projectId ? <option value="">{tr('Inherit common setting')}</option> : null}
              <option value="PREAUTHORIZED">{tr('Preauthorized - launch without confirmation')}</option>
              <option value="EXPLICIT_REQUIRED">{tr('Ask before each launch')}</option>
            </select>
            {(['description', 'managerInstructions', 'workerInstructions', 'expectedOutput'] as const).map(
              (field) => (
                <div key={field} className="space-y-2">
                  <label htmlFor={`${formId}-${field}`} className="block text-xs font-medium">
                    {
                      {
                        description: 'Profile description',
                        managerInstructions: 'Profile Manager instructions',
                        workerInstructions: tr('Worker instructions'),
                        expectedOutput: 'Profile output requirements',
                      }[field]
                    }
                  </label>
                  <Textarea
                    id={`${formId}-${field}`}
                    maxLength={2000}
                    value={config.profiles.RESEARCH[field] ?? ''}
                    placeholder={projectId ? 'Inherited until overridden' : 'Use default'}
                    onChange={(event) => changeResearch({ [field]: event.target.value })}
                  />
                  {projectId && config.profiles.RESEARCH[field] !== undefined ? (
                    <Button variant="ghost" onClick={() => changeResearch({ [field]: undefined })}>
                      Inherit {field}
                    </Button>
                  ) : null}
                </div>
              ),
            )}
            <p className="text-xs text-muted-foreground">
              {effectiveConsent === 'EXPLICIT_REQUIRED'
                ? 'Each Research launch requires explicit approval in BB. Enabling the Router or a profile does not grant standing permission.'
                : 'Preauthorized mode launches Research Workers without a per-launch confirmation dialog. The master switch, routing, Manager allow-list, model validation and capacity limits still apply. Manager policy changes apply on the next BB session configuration.'}
            </p>
          </Section>
          <div hidden={!advanced}>
            <Section
              title={tr('Manager access')}
              description="Advanced rules apply only while Advanced mode is active."
            >
              <label htmlFor={`${formId}-manager-access`} className="block text-xs font-medium">
                {tr('Allowed Manager threads')}
              </label>
              <select
                id={`${formId}-manager-access`}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={(projectId ? config.managerAccess === 'all' : allowAll) ? 'all' : 'selected'}
                onChange={(e) => {
                  if (projectId) change({ managerAccess: e.target.value as 'all' | 'selected' });
                  else {
                    setAllowAll(e.target.value === 'all');
                    setErrorText('');
                  }
                }}
              >
                <option value="all">
                  {projectId ? 'All root threads in this project' : 'All root threads in each applicable project'}
                </option>
                <option value="selected">{tr('Only selected threads')}</option>
              </select>
              {advanced && (projectId ? config.managerAccess === 'selected' : !allowAll) ? (
                <NamedPicker
                  kind="threads"
                  ids={config.allowedManagers}
                  projectId={projectId}
                  onChange={(allowedManagers) => change({ allowedManagers })}
                />
              ) : null}
            </Section>
          </div>
          <div hidden={!advanced}>
            <details className="group border-t border-border pt-4">
              <summary className="cursor-pointer rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                {tr('Workspace and execution details')}
              </summary>
              <div className="mt-4 space-y-4 text-xs leading-5 text-muted-foreground">
                <div className="flex flex-col justify-between gap-2 sm:flex-row">
                  <span>{tr('Workspace')}</span>
                  <span className="text-foreground">{tr("Calling Manager's current environment")}</span>
                </div>
                <div className="space-y-2">
                  <label htmlFor={`${formId}-access`} className="block font-medium text-foreground">
                    {tr('Research workspace access')}
                  </label>
                  <select
                    id={`${formId}-access`}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    value={config.profiles.RESEARCH.accessMode}
                    onChange={(e) =>
                      change({
                        profiles: {
                          ...config.profiles,
                          RESEARCH: {
                            ...config.profiles.RESEARCH,
                            accessMode: e.target.value as 'INDEPENDENT' | 'PROJECT_READ',
                          },
                        },
                      })
                    }
                  >
                    <option value="INDEPENDENT">INDEPENDENT</option>
                    <option value="PROJECT_READ" disabled>
                      PROJECT_READ - unavailable: write isolation is not enforced
                    </option>
                  </select>
                </div>
                <p>
                  Shared workspace instructions and provider permissions apply. This is not an enforced read-only
                  sandbox. CODING and EVIDENCE are inactive.
                </p>
                {config.profiles.RESEARCH.accessMode === 'PROJECT_READ' ? (
                  <p role="alert" className="text-destructive">
                    PROJECT_READ is blocked. Select INDEPENDENT before enabling delegation.
                  </p>
                ) : null}
                <p>Model availability is rechecked in the actual Manager environment before each spawn.</p>
              </div>
            </details>
          </div>
          <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              {projectId && !inherited ? (
                <Button variant="danger" onClick={removeOverride}>
                  {tr('Reset project settings')}
                </Button>
              ) : null}
            </div>
            <Button variant="default" disabled={!dirty || busy} onClick={save} className="sm:ml-auto">
              {busy ? 'Working...' : projectId ? 'Save project configuration' : 'Save global defaults'}
            </Button>
          </div>
        </fieldset>
      ) : null}
      {errorText ? (
        <p
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
        >
          {tr(errorText)}
        </p>
      ) : null}
    </div>
  );
}

type ProjectEntry = {
  id: string;
  name: string;
  configured: boolean;
  valid: boolean;
  fallbackEnabled: boolean;
  modelSource: 'project' | 'common';
  selection: ExperimentalProviderModelPickerValue | null;
};
export function WorkerSettings() {
  const tr = useTranslate();
  const rpc = useRpc<typeof rpcContract>();
  const [routing, setRouting] = useState<RoutingSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [view, setView] = useState<'common' | 'projects' | 'project' | 'policies' | 'runs' | 'profiles'>('common');
  const [adding, setAdding] = useState(false);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    rpc
      .call('routing.get', null)
      .then((value) => {
        if (live) {
          setRouting(value);
          setErrorText('');
        }
      })
      .catch((error) => {
        if (live) setErrorText(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [rpc]);
  useEffect(() => {
    let live = true;
    if (!routing?.projectIds.length) {
      setProjects([]);
      return;
    }
    rpc
      .call('projects.settings', { ids: routing.projectIds })
      .then((items) => {
        if (live) setProjects(items);
      })
      .catch(() => {
        if (live) setErrorText('Cannot load project configuration summaries. Saved settings are retained.');
      });
    return () => {
      live = false;
    };
  }, [rpc, routing?.projectIds.join('|'), revision]);
  async function saveRouting(patch: Partial<RoutingSettings>) {
    if (!routing) return null;
    setBusy(true);
    try {
      const saved = await rpc.call('routing.save', { ...routing, ...patch });
      setRouting(saved);
      setErrorText('');
      return saved;
    } catch (error) {
      setErrorText(errorMessage(error));
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function addProject(id: string) {
    if (!routing || routing.projectIds.includes(id)) return;
    setBusy(true);
    try {
      await rpc.call('project.draft', { projectId: id });
      const saved = await rpc.call('routing.save', { ...routing, projectIds: [...routing.projectIds, id] });
      setRouting(saved);
      setSelectedProject(id);
      setView('project');
      setAdding(false);
      setRevision((v) => v + 1);
      setErrorText('');
    } catch (error) {
      setErrorText(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  if (!routing)
    return (
      <p
        role={errorText ? 'alert' : 'status'}
        className={errorText ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
      >
        {tr(errorText || 'Loading settings...')}
      </p>
    );
  const activeView = view;
  const current = projects.find((p) => p.id === selectedProject);
  return (
    <div className="w-full min-w-0 max-w-3xl space-y-6 text-sm text-foreground">
      <fieldset disabled={busy} className="min-w-0 space-y-5 border-0 p-0">
        <legend className="sr-only">{tr('Routing modes')}</legend>
        <SettingRow
          id="router-settings-mode"
          title={tr('Settings mode')}
          description={tr('Normal allows all root threads. Advanced enables saved thread restrictions.')}
        >
          <select
            id="router-settings-mode"
            className="h-9 rounded-md border border-input bg-background px-3 text-xs"
            value={routing.mode}
            onChange={(e) => saveRouting({ mode: e.target.value as RoutingSettings['mode'] })}
          >
            <option value="normal">{tr('Normal')}</option>
            <option value="advanced">{tr('Advanced')}</option>
          </select>
        </SettingRow>
      </fieldset>
      <nav aria-label={tr('Configuration sections')} className="flex flex-wrap gap-2 border-b border-border pb-3">
        <Button
          aria-pressed={activeView === 'profiles'}
          variant={activeView === 'profiles' ? 'default' : 'ghost'}
          onClick={() => setView('profiles')}
        >
          {tr('Subagent profiles')}
        </Button>
        <Button
          aria-pressed={activeView === 'common'}
          variant={activeView === 'common' ? 'default' : 'ghost'}
          onClick={() => setView('common')}
        >
          {tr('Common fallback')}
        </Button>
        <Button
          aria-pressed={activeView === 'projects' || activeView === 'project'}
          variant={activeView === 'projects' || activeView === 'project' ? 'default' : 'ghost'}
          onClick={() => setView('projects')}
        >
          {tr('Router access')} ({routing.projectIds.length})
        </Button>
        <Button
          aria-pressed={activeView === 'policies'}
          variant={activeView === 'policies' ? 'default' : 'ghost'}
          onClick={() => setView('policies')}
        >
          {tr('Manager policies')}
        </Button>
        <Button
          aria-pressed={activeView === 'runs'}
          variant={activeView === 'runs' ? 'default' : 'ghost'}
          onClick={() => setView('runs')}
        >
          {tr('Recorded runs')}
        </Button>
      </nav>
      {activeView === 'profiles' ? (
        <ProfileCatalogueSettings onResearch={() => setView('common')} onProjects={() => setView('projects')} />
      ) : null}
      {activeView === 'policies' ? <ManagerPolicySettings /> : null}
      {activeView === 'runs' ? <RunDiagnostics /> : null}
      <div hidden={activeView !== 'projects'}>
        <Section
          title={tr('Individually configured projects')}
          description={tr('Set access for individual projects. Configure models and instructions in Projects.')}
        >
          <Button variant="default" disabled={busy} onClick={() => setAdding((value) => !value)}>
            {adding ? tr('Close project search') : tr('Add project')}
          </Button>
          {adding ? (
            <fieldset disabled={busy} className="space-y-3 border-0 p-0">
              <NamedPicker
                kind="projects"
                ids={routing.projectIds}
                onChange={(ids) => {
                  const id = ids.find((item) => !routing.projectIds.includes(item));
                  if (id) addProject(id);
                }}
              />
            </fieldset>
          ) : null}
          <div className="space-y-2" aria-label={tr('Configured projects')}>
            {routing.projectIds.length ? (
              routing.projectIds.map((id) => {
                const entry = projects.find((p) => p.id === id);
                const name = entry?.name ?? tr('Project loading');
                return (
                  <div
                    key={id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p title={id} className="break-words text-sm font-medium">
                        {name}
                      </p>
                      <p className="break-words text-xs text-muted-foreground">
                        {entry?.valid === false
                          ? tr('Configuration needs review')
                          : entry?.modelSource === 'project'
                            ? `Personal model: ${entry.selection?.providerId} / ${entry.selection?.model} / ${entry.selection?.reasoningLevel}`
                            : entry?.fallbackEnabled
                              ? `Common model fallback${entry.selection ? `: ${entry.selection.providerId} / ${entry.selection.model}` : ' - not configured'}`
                              : 'No personal model. Common fallback is off.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        disabled={busy || !entry}
                        aria-label={`${tr('Configure')} ${name}`}
                        onClick={() => {
                          setSelectedProject(id);
                          setView('project');
                        }}
                      >
                        {tr('Configure')}
                      </Button>
                      <Button
                        disabled={busy}
                        variant="ghost"
                        aria-label={`${tr('Remove project')} ${name}`}
                        onClick={async () => {
                          const saved = await saveRouting({
                            projectIds: routing.projectIds.filter((p) => p !== id),
                          });
                          if (saved && selectedProject === id) setSelectedProject(null);
                        }}
                      >
                        {tr('Remove from list')}
                      </Button>
                    </div>
                  </div>
                );
              })
            ) : (
              <p className="text-xs text-muted-foreground">
                {tr('No projects added. Add an existing BB project to create its personal configuration.')}
              </p>
            )}
          </div>
        </Section>
      </div>
      <div hidden={activeView !== 'project'}>
        {selectedProject && routing.projectIds.includes(selectedProject) ? (
          <div role="region" aria-label={tr('Project configuration')} className="space-y-4">
            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background py-3">
              <span className="min-w-0 break-words text-sm font-medium">
                {tr('Editing project:')} {current?.name ?? tr('Loading project name')}
              </span>
              <Button variant="ghost" onClick={() => setView('projects')}>
                {tr('Back to projects')}
              </Button>
            </div>
            <ProjectWorkerSettings
              key={selectedProject}
              projectId={selectedProject}
              projectName={current?.name}
              refreshKey={revision}
              advanced={routing.mode === 'advanced'}
              onSaved={() => setRevision((value) => value + 1)}
            />
          </div>
        ) : null}
      </div>
      <div hidden={activeView !== 'common'} role="region" aria-label="Common fallback configuration">
        <ProjectWorkerSettings
          advanced={routing.mode === 'advanced'}
          onSaved={() => setRevision((value) => value + 1)}
        />
      </div>
      {errorText ? (
        <p
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
        >
          {tr(errorText)}
        </p>
      ) : null}
    </div>
  );
}

const PERMISSION_MODES: Record<string, string> = {
  auto: 'Automatic: works in the project folder, the provider reviews requests for wider access.',
  'accept-edits': 'Edits allowed: works in the project folder, asks you for wider access.',
};
export function ResearchConsent({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  const tr = useTranslate();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const payload =
    interaction.payload && typeof interaction.payload === 'object' && !Array.isArray(interaction.payload)
      ? interaction.payload
      : {};
  const mode = String(payload.permissionMode ?? '');
  const base = String(payload.baseModel ?? ''),
    reason = payload.fallbackReason as FallbackReason;
  const instructions = [
    ['Worker instructions', payload.workerInstructions],
    ['Expected output', payload.profileOutput],
  ].flatMap(([label, text]) => (typeof text === 'string' && text.trim() ? [{ label: String(label), text }] : []));
  const details = [
    ['Scope', String(payload.scope || tr('Task only'))],
    ['Expected output', String(payload.expectedOutput ?? '')],
    ['Project', String(payload.projectName || payload.projectId || '')],
    [
      fallbackReasons.includes(reason) ? 'Fallback model' : 'Model',
      [payload.provider, payload.model].filter(Boolean).join(' / '),
    ],
    ['Reasoning', String(payload.reasoning ?? '')],
    ['Worker permissions', mode && tr(PERMISSION_MODES[mode] ?? mode)],
    ...(fallbackReasons.includes(reason)
      ? [
          ['Base model', [payload.baseProvider, base].filter(Boolean).join(' / ')],
          ['Why the fallback model', fallbackReason({ model: base, reason }, tr)],
        ]
      : []),
  ].filter((row): row is [string, string] => !!row[1]);
  async function answer(allow: boolean) {
    setBusy(true);
    try {
      await submit(allow);
    } catch {
      setError(tr('Could not submit your decision.'));
      setBusy(false);
    }
  }
  return (
    <Section
      title={
        tr('Allow this Worker?') === 'Allow this Worker?'
          ? `Allow this ${String(payload.profileName ?? 'Research')} Worker?`
          : `Разрешить запуск ${String(payload.profileName ?? 'Research')}?`
      }
      description={tr('Your decision applies only to the task shown here.')}
    >
      <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{String(payload.task ?? '')}</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs leading-5">
        {details.map(([label, text]) => (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{tr(label)}</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</dd>
          </Fragment>
        ))}
      </dl>
      {instructions.length ? (
        <details className="text-xs">
          <summary className="cursor-pointer rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {tr('Profile instructions')}
          </summary>
          <div className="mt-2 space-y-3">
            {instructions.map(({ label, text }) => (
              <div key={label}>
                <p className="font-medium">{tr(label)}</p>
                <p className="whitespace-pre-wrap break-words text-muted-foreground">{text}</p>
              </div>
            ))}
          </div>
        </details>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button disabled={busy} variant="default" onClick={() => answer(true)}>
          {tr('Allow once')}
        </Button>
        <Button disabled={busy} onClick={() => answer(false)}>
          {tr('Decline')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {tr(error)}
        </p>
      ) : null}
    </Section>
  );
}
export function RunDiagnostics() {
  const tr = useTranslate();
  const rpc = useRpc<typeof rpcContract>();
  const [runs, setRuns] = useState<
    Array<{
      id: string;
      managerId: string;
      workerId: string | null;
      executionState: string;
      resultState: string;
      result: string | null;
      diagnostic: string | null;
    }>
  >([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function refresh() {
    setRuns(await rpc.call('runs.list', null));
  }
  useEffect(() => {
    let live = true;
    rpc
      .call('runs.list', null)
      .then((value) => {
        if (live) setRuns(value);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [rpc]);
  async function reconcile(id: string) {
    setBusy(true);
    try {
      await rpc.call('runs.reconcile', { id });
      await refresh();
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section
      title={tr('Recorded runs')}
      description="Inspect existing Workers, including when delegation is off. Reconciliation never starts a Worker or sends a Manager message."
    >
      {runs.map((run) => (
        <div key={run.id} className="space-y-2 border-b border-border py-3">
          <p className="break-all text-xs">
            {run.id} · {run.managerId}
          </p>
          <p>
            {run.executionState} / {run.resultState}
          </p>
          {run.diagnostic ? <p className="text-xs">{run.diagnostic}</p> : null}
          <Button disabled={busy} onClick={() => reconcile(run.id)}>
            {tr('Reconcile state')}
          </Button>
          {run.result ? (
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap text-xs">
              {run.result.slice(0, 12000)}
              {run.result.length > 12000 ? '\nDisplay truncated.' : ''}
            </pre>
          ) : null}
        </div>
      ))}
      {!runs.length ? <p className="text-xs text-muted-foreground">{tr('No recorded runs.')}</p> : null}
      {error ? <p role="alert">{tr(error)}</p> : null}
    </Section>
  );
}
export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: 'worker-model',
    title: 'Delegation Router',
    description: '',
    component: () => (
      <div className="space-y-4">
        <RouterControl compact />
        <ActivityMapControl />
      </div>
    ),
  });
  app.slots.pendingInteraction({ id: 'research-consent', component: ResearchConsent });
  app.slots.navPanel({
    id: 'profiles',
    title: 'Delegation Router',
    icon: 'GitBranch',
    path: 'profiles',
    component: (props) => <ProfilePage {...props} settings={<GeneralSettings />} />,
  });
  prepareStats();
  registerActivity(app);
});

export function ManagerPolicySettings({ commonOnly = false }: { commonOnly?: boolean } = {}) {
  const tr = useTranslate();
  const rpc = useRpc<typeof rpcContract>();
  const id = useId();
  const [draft, setDraft] = useState<ManagerPolicies | null>(null);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    rpc
      .call('policies.get', null)
      .then((p) => {
        if (live) {
          setDraft(p);
          setSaved(fingerprint(p));
        }
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [rpc]);
  async function reset() {
    setBusy(true);
    try {
      const defaults = await rpc.call('policies.defaults', null);
      setDraft(
        commonOnly && draft
          ? { ...draft, commonManagerInstructions: defaults.commonManagerInstructions }
          : defaults,
      );
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!draft || fingerprint(draft) === saved) return;
    setBusy(true);
    try {
      await rpc.call('policies.save', draft);
      setSaved(fingerprint(draft));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function field(
    key: 'commonManagerInstructions' | 'managerInstructions' | 'exclusions' | 'expectedOutput',
    label: string,
    value: string,
  ) {
    return (
      <div className="space-y-2">
        <label htmlFor={`${id}-${key}`} className="block text-xs font-medium">
          {tr(label)}
        </label>
        <Textarea
          id={`${id}-${key}`}
          value={value}
          maxLength={2000}
          rows={5}
          onChange={(e) => {
            const value = e.target.value;
            setDraft((p) =>
              p
                ? key === 'commonManagerInstructions'
                  ? { ...p, commonManagerInstructions: value }
                  : { ...p, research: { ...p.research, [key]: value } }
                : p,
            );
            setError('');
          }}
        />
      </div>
    );
  }
  return (
    <Section
      title={tr('Manager policies')}
      description={tr(
        'Shared instructions for authorized root Managers in enabled projects. Workers receive no Manager policy. These rules guide model behavior; they do not guarantee tool use.',
      )}
    >
      {draft ? (
        <fieldset disabled={busy} className="min-w-0 space-y-5 border-0 p-0">
          <legend className="sr-only">{tr('Delegation instructions')}</legend>
          {field('commonManagerInstructions', tr('Common Manager policy'), draft.commonManagerInstructions)}
          {!commonOnly && (
            <Section
              title={tr('Research policy')}
              description="Instructions for built-in RESEARCH. Custom profiles use their own role instructions; editing this policy does not change their permissions or models."
            >
              <SettingRow
                id={`${id}-enabled`}
                title={tr('Enable Research policy')}
                description="When off, the Router supplies neither the Research tool nor Manager instructions."
              >
                <Switch
                  id={`${id}-enabled`}
                  checked={draft.research.enabled}
                  onCheckedChange={(enabled) => {
                    setDraft({ ...draft, research: { ...draft.research, enabled } });
                    setError('');
                  }}
                />
              </SettingRow>
              {field('managerInstructions', 'When to delegate', draft.research.managerInstructions)}
              {field('exclusions', 'When not to delegate', draft.research.exclusions)}
              {field('expectedOutput', 'Expected research output', draft.research.expectedOutput)}
            </Section>
          )}
          <p className="text-xs leading-5 text-muted-foreground">
            {tr('Remaining')}: {4000 - composeManagerInstructions(draft).length} / 4000.{' '}
            {tr('BB applies changes when it next loads the session configuration.')}
          </p>
        </fieldset>
      ) : null}
      <div className="flex flex-wrap justify-between gap-3 border-t border-border pt-4">
        <Button disabled={busy} onClick={reset}>
          {tr('Restore default policies')}
        </Button>
        <Button variant="default" disabled={busy || !draft || fingerprint(draft) === saved} onClick={save}>
          {tr('Save Manager policies')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {tr(error)}
        </p>
      ) : null}
    </Section>
  );
}

/** Settings tab: only what applies to every project. A single project is configured on the Projects tab. */
export function GeneralSettings() {
  const tr = useTranslate(),
    rpc = useRpc<typeof rpcContract>();
  const [routing, setRouting] = useState<RoutingSettings | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    rpc
      .call('routing.get', null)
      .then((value) => {
        if (live) setRouting(value);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [rpc]);
  async function saveMode(mode: RoutingSettings['mode']) {
    setBusy(true);
    setError('');
    try {
      // Read again: the list of personal configurations may have changed on the Projects tab.
      setRouting(await rpc.call('routing.save', { ...(await rpc.call('routing.get', null)), mode }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="w-full min-w-0 max-w-3xl space-y-6 text-sm text-foreground">
      <Section
        title={tr('Who may delegate')}
        description={tr('The common rule for all projects. A project can have its own list of threads in Projects.')}
      >
        {routing ? (
          <SettingRow
            id="router-settings-mode"
            title={tr('Thread restrictions')}
            description={tr('While they are off, every root thread may delegate in every open project.')}
          >
            <Switch
              id="router-settings-mode"
              disabled={busy}
              checked={routing.mode === 'advanced'}
              onCheckedChange={(on) => saveMode(on ? 'advanced' : 'normal')}
            />
          </SettingRow>
        ) : error ? null : (
          <p role="status">{tr('Loading settings...')}</p>
        )}
        {routing?.mode === 'advanced' ? <AccessEditor /> : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {tr(error)}
          </p>
        ) : null}
      </Section>
      <ManagerPolicySettings commonOnly />
    </div>
  );
}
function AccessEditor() {
  const rpc = useRpc<typeof rpcContract>(),
    tr = useTranslate();
  const read = () => rpc.call('access.get', null);
  const [draft, setDraft] = useState<Awaited<ReturnType<typeof read>>>(),
    [saved, setSaved] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  function show(value: Awaited<ReturnType<typeof read>>) {
    setDraft(value);
    setSaved(JSON.stringify(value));
  }
  useEffect(() => {
    let live = true;
    read()
      .then((v) => {
        if (live) show(v);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [rpc]);
  async function save() {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      show(await rpc.call('access.save', draft));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {draft && (
        <fieldset className="space-y-3" disabled={busy}>
          <label className="flex items-center gap-2">
            <Switch checked={draft.all} onCheckedChange={(all) => setDraft({ ...draft, all })} />
            {tr('Allow all root threads')}
          </label>
          {!draft.all && (
            <NamedPicker kind="threads" ids={draft.ids} onChange={(ids) => setDraft({ ...draft, ids })} />
          )}
          <Button variant="default" disabled={JSON.stringify(draft) === saved} onClick={save}>
            {tr('Save access')}
          </Button>
        </fieldset>
      )}
      {error && <p role="alert">{tr(error)}</p>}
    </>
  );
}
