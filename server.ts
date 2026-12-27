import { inheritedResearch } from './profile-access.js';
import { readManagerRuns } from './activity-ledger.js';
import { readStatRuns } from './stats-ledger.js';
import {
  ActiveWorker,
  createRunMonitor,
  readRunPage,
  readRunsById,
  readThreadTitles,
  runFallback,
  sameTurn,
  TurnChanged,
  type LedgerRow,
} from './run-monitor.js';
import {
  assignment,
  assignmentChangeSchema,
  profileProjectSchema,
  projectSaveSchema,
  projectSettingsSchema,
  assigned,
  type AccessRule,
  type AssignmentChange,
  profileStatusSchema,
  statCatalogueSchema,
  type ProjectBlock,
  type ProfileStatus,
} from './project-access.js';
import { managerPoliciesSchema, defaultManagerPolicies, composeManagerInstructions, upgradeManagerPolicies } from './manager-policies.js';
import { migrateV4, operationContract } from './catalogue-storage.js';
import { runResultSchema, guidRunResultSchema, textFailure, type RunResult } from './profile-contracts.js';
import { invalidReason, validateModel } from './model-validation.js';
import { CatalogueError } from './profile-repository.js';
import { UnifiedLibrary } from './unified-library.js';
import {
  unifiedRecordSchema,
  definitionSchema,
  overrideSchema,
  editableFieldSchema,
  type UnifiedRecord,
} from './unified-contracts.js';
import { RESEARCH_ID } from './vendor-profiles.js';
import { customManagerAccess } from './profile-access.js';
import {
  profileIdSchema,
  profileRecordSchema,
  profileImportSchema,
  catalogueSelectionSchema,
  type ProfileRecord,
} from './profile-contracts.js';
import { registerAgentTool, type ResultContract, type AgentInput } from './profile-contracts.js';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  experimental_PluginRpcRefusal,
  defineRpcContract,
  type BbPluginApi,
  type PluginAgentToolContext,
} from '@get-bb/plugin-sdk';
import { captureManagerScope } from './manager-scope.js';
import { createModelFallback, outageSchema, sameModel, type Outage } from './model-fallback.js';
import { fallbackReasons } from './fallback-text.js';
import { reserveResearch, researchAvailability } from './research-ledger.js';
import { z } from 'zod';
import {
  routingSettingsSchema,
  defaultRoutingSettings,
  selectionSchema,
  researchProfileSchema,
  projectConfigSchema,
  globalConfigSchema,
  emptyGlobalConfig,
  emptyProjectConfig,
  PROJECT_READ_LIMITATION,
  effectiveResearch,
  type Selection,
  type ProjectConfig,
} from './configuration.js';

const namedItem = z.object({ id: z.string(), name: z.string(), projectId: z.string().optional() });
const editorContextSchema = z
  .object({ projectId: z.string().min(1).optional(), threadId: z.string().min(1).optional() })
  .strict();
const profileSummarySchema = z.object({
  profileId: z.string(),
  name: z.string(),
  revision: z.number(),
  valid: z.boolean(),
  enabled: z.boolean(),
  diagnostic: z.string().nullable(),
  origin: z.enum(['user', 'vendor']).optional(),
  code: z.string().optional(),
  vendorVersion: z.number().nullable().optional(),
  standardDescription: z.string().optional(),
  selection: catalogueSelectionSchema.nullable().optional(),
  /** The saved fallback model, absent when there is none. */
  fallback: catalogueSelectionSchema.optional(),
  projectScope: z
    .object({ mode: z.enum(['all', 'selected']), count: z.number().int().min(0).max(100) })
    .optional(),
});
const accessSchema = z
  .object({
    all: z.boolean(),
    ids: z.array(z.string().min(1)).max(100),
    token: z.string(),
  })
  .strict();
export const rpcContract = defineRpcContract({
  'projects.directory': {
    input: z.null(),
    output: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        enabled: z.boolean(),
        count: z.number(),
        total: z.number(),
      }),
    ),
  },
  'projects.profiles': { input: z.object({ projectId: z.string().min(1) }).strict(), output: projectSettingsSchema },
  'projects.saveProfiles': { input: projectSaveSchema, output: projectSettingsSchema },
  'profiles.projects': {
    input: z.object({ profileId: profileIdSchema }).strict(),
    output: z.array(profileProjectSchema),
  },
  'profiles.status': { input: z.null(), output: z.array(profileStatusSchema) },
  'profiles.readiness': {
    input: z.object({ profileId: profileIdSchema, editorContext: editorContextSchema.optional() }).strict(),
    output: z.object({
      modelReady: z.boolean(),
      readinessCode: z.string().nullable(),
      validationContext: z.string(),
      projectAccess: z.string(),
      enabled: z.boolean(),
    }),
  },
  'profiles.modelSeed': {
    // A fallback model starts from another provider where possible: a shared limit would stop both.
    input: editorContextSchema.extend({ avoidProvider: z.string().optional() }),
    output: selectionSchema,
  },
  'profiles.fallback': {
    input: z.object({ profileId: profileIdSchema }).strict(),
    output: z.object({ selection: catalogueSelectionSchema.nullable(), active: outageSchema.nullable() }),
  },
  'profiles.list': {
    input: z.object({ cursor: z.string().max(2048).optional() }).strict(),
    output: z.object({ items: z.array(profileSummarySchema).max(50), nextCursor: z.string().nullable() }),
  },
  'profiles.get': { input: z.object({ profileId: profileIdSchema }).strict(), output: unifiedRecordSchema },
  'profiles.create': { input: z.unknown(), output: unifiedRecordSchema },
  'profiles.import': {
    input: z
      .object({
        jsonText: z.string(),
        mode: z.enum(['create', 'copy', 'update']).optional(),
        expectedRevision: z.number().int().positive().optional(),
        editorContext: editorContextSchema.optional(),
      })
      .strict(),
    output: unifiedRecordSchema,
  },
  'profiles.importPreview': {
    input: z.object({ jsonText: z.string() }).strict(),
    output: z.object({ profile: definitionSchema, existing: unifiedRecordSchema.nullable() }),
  },
  'profiles.export': { input: z.object({ profileId: profileIdSchema }).strict(), output: definitionSchema },
  'profiles.update': {
    input: z
      .object({
        profileId: profileIdSchema,
        expectedRevision: z.number().int().positive(),
        profile: z.unknown(),
        settings: z.unknown(),
        assignments: z.array(assignmentChangeSchema).max(1000).optional(),
        fallback: catalogueSelectionSchema.nullable().optional(),
        editorContext: editorContextSchema.optional(),
      })
      .strict(),
    output: z.object({ record: unifiedRecordSchema, validationContext: z.string().nullable() }),
  },
  'profiles.clone': {
    input: z.object({ profileId: profileIdSchema, expectedRevision: z.number().int().positive() }).strict(),
    output: unifiedRecordSchema,
  },
  'profiles.delete': {
    input: z.object({ profileId: profileIdSchema, expectedRevision: z.number().int().positive() }).strict(),
    output: z.object({ deleted: z.boolean() }),
  },
  'profiles.restore': {
    input: z.object({ profileId: profileIdSchema, expectedRevision: z.number().int().nonnegative() }).strict(),
    output: unifiedRecordSchema,
  },
  'profiles.overrides': {
    input: z.object({ profileId: profileIdSchema }).strict(),
    output: z.array(
      z.object({ projectId: z.string(), patch: overrideSchema, revision: z.number().int().positive() }),
    ),
  },
  'profiles.saveOverride': {
    input: z
      .object({
        profileId: profileIdSchema,
        projectId: z.string().min(1),
        expectedRevision: z.number().int().nonnegative(),
        patch: overrideSchema,
      })
      .strict(),
    output: z.object({ projectId: z.string(), patch: overrideSchema, revision: z.number().int().positive() }),
  },
  'profiles.vendors': {
    input: z.null(),
    output: z.array(
      z.object({
        profileId: z.string(),
        name: z.string(),
        version: z.number(),
        installed: z.boolean(),
        deleted: z.boolean(),
        revision: z.number(),
        updateAvailable: z.boolean(),
      }),
    ),
  },
  'profiles.vendorPreview': {
    input: z.object({ profileId: profileIdSchema }).strict(),
    output: z.object({
      profileId: z.string(),
      revision: z.number(),
      version: z.number(),
      token: z.string(),
      whatsNew: z.array(z.string()),
      changes: z.array(
        z.object({
          field: editableFieldSchema,
          base: z.unknown(),
          current: z.unknown(),
          available: z.unknown(),
          status: z.enum(['same', 'incoming', 'local', 'conflict']),
        }),
      ),
    }),
  },
  'profiles.updateAll': {
    input: z
      .object({
        updates: z
          .array(
            z
              .object({
                profileId: z.uuid(),
                revision: z.number().int().positive(),
                version: z.number().int().positive(),
              })
              .strict(),
          )
          .min(1)
          .max(100),
        editorContext: editorContextSchema.optional(),
      })
      .strict(),
    output: z.object({ accepted: z.number(), changed: z.number() }),
  },
  'profiles.vendorApply': {
    input: z
      .object({
        profileId: profileIdSchema,
        expectedRevision: z.number().int().positive(),
        token: z.string().length(64),
        fields: z.array(editableFieldSchema).max(8),
        editorContext: editorContextSchema.optional(),
      })
      .strict(),
    output: unifiedRecordSchema,
  },
  'profiles.vendorSkip': {
    input: z
      .object({
        profileId: profileIdSchema,
        expectedRevision: z.number().int().positive(),
        token: z.string().length(64),
      })
      .strict(),
    output: unifiedRecordSchema,
  },
  'policies.get': { input: z.null(), output: managerPoliciesSchema },
  'policies.defaults': { input: z.null(), output: managerPoliciesSchema },
  'policies.save': { input: managerPoliciesSchema, output: z.object({ saved: z.boolean() }) },
  'access.get': { input: z.null(), output: accessSchema },
  'access.save': { input: accessSchema, output: accessSchema },
  'routing.get': { input: z.null(), output: routingSettingsSchema },
  'routing.save': { input: routingSettingsSchema, output: routingSettingsSchema },
  'projects.settings': {
    input: z.object({ ids: z.array(z.string()).max(100) }).strict(),
    output: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        configured: z.boolean(),
        valid: z.boolean(),
        fallbackEnabled: z.boolean(),
        modelSource: z.enum(['project', 'common']),
        selection: selectionSchema.nullable(),
      }),
    ),
  },
  'project.draft': {
    input: z.object({ projectId: z.string().min(1) }).strict(),
    output: z.object({ created: z.boolean() }),
  },
  'projects.search': {
    input: z
      .object({ query: z.string().max(200).default(''), ids: z.array(z.string()).max(100).optional() })
      .strict(),
    output: z.array(namedItem),
  },
  'threads.search': {
    input: z
      .object({
        query: z.string().max(200).default(''),
        projectId: z.string().optional(),
        ids: z.array(z.string()).max(100).optional(),
      })
      .strict(),
    output: z.array(namedItem),
  },
  'global.get': { input: z.null(), output: globalConfigSchema },
  'global.save': {
    input: globalConfigSchema,
    output: z.object({ saved: z.boolean(), modelValidated: z.boolean() }),
  },
  'global.modelSeed': { input: z.null(), output: selectionSchema },
  'project.remove': {
    input: z.object({ projectId: z.string().min(1) }).strict(),
    output: z.object({ removed: z.boolean() }),
  },
  'project.get': {
    input: z.object({ projectId: z.string().min(1) }).strict(),
    output: z.object({
      config: projectConfigSchema,
      inherited: z.boolean(),
      globalSelection: selectionSchema.nullable(),
      fallbackEnabled: z.boolean(),
      effectiveProfile: researchProfileSchema.optional(),
      limitations: z.array(z.string()),
    }),
  },
  'project.save': {
    input: projectConfigSchema,
    output: z.object({ saved: z.boolean(), modelValidated: z.boolean() }),
  },
  'project.modelSeed': { input: z.object({ projectId: z.string().min(1) }).strict(), output: selectionSchema },
  'router.set': {
    input: z.union([
      z.object({ enabled: z.boolean() }).strict(),
      z.object({ language: z.enum(['en', 'ru']) }).strict(),
      z.object({ activityMap: z.boolean() }).strict(),
    ]),
    output: z.boolean(),
  },
  'activity.runs': {
    input: z.object({ managerId: z.string().min(1) }).strict(),
    output: z.object({
      runs: z.array(
        z.object({
          id: z.string(),
          workerId: z.string().nullable(),
          name: z.string(),
          model: z.string().nullable(),
          reasoning: z.string().nullable(),
          serviceTier: z.string().nullable(),
          fallback: z.object({ model: z.string(), reason: z.enum(fallbackReasons) }).nullable(),
          createdAt: z.number(),
          executionState: z.string(),
          resultState: z.string(),
          issued: z.boolean(),
          outcome: z.object({ status: z.string(), seq: z.number(), at: z.number() }).nullable(),
          result: z.string().nullable(),
          diagnostic: z.string().nullable(),
        }),
      ),
      truncated: z.boolean(),
    }),
  },
  'stats.runs': {
    input: z.null(),
    output: z.object({
      runs: z.array(
        z.object({
          id: z.string(),
          managerId: z.string(),
          workerId: z.string().nullable(),
          profileId: z.string(),
          name: z.string(),
          projectId: z.string().nullable(),
          model: z.string().nullable(),
          reasoning: z.string().nullable(),
          fallback: z.boolean(),
          created: z.number().nullable(),
          finished: z.number().nullable(),
          outcome: z.enum(['unconfirmed', 'running', 'done', 'failed', 'stopped', 'unknown']),
          answer: z.enum(['accepted', 'rejected', 'unread']).nullable(),
          reason: z.string().nullable(),
          attention: z.boolean(),
          tokens: z.object({ fresh: z.number(), output: z.number(), cache: z.number() }).nullable(),
        }),
      ),
      truncated: z.boolean(),
    }),
  },
  'stats.catalogue': { input: z.null(), output: statCatalogueSchema },
  'runs.page': {
    // The statistics choose the runs themselves, so a filter has one meaning everywhere.
    input: z.union([
      z.object({ offset: z.number().int().min(0), attention: z.boolean() }),
      z.object({ ids: z.array(z.string()).min(1).max(20) }).strict(),
    ]),
    output: z.array(
      z.object({
        id: z.string(),
        managerId: z.string(),
        workerId: z.string().nullable(),
        name: z.string(),
        model: z.string().nullable(),
        fallback: z.object({ model: z.string(), reason: z.enum(fallbackReasons) }).nullable(),
        created: z.string(),
        updated: z.string(),
        finished: z.number().nullable(),
        state: z.string(),
        resultState: z.string(),
        diagnostic: z.string().nullable(),
        issued: z.boolean(),
        result: z.string().nullable(),
        managerTitle: z.string().nullable(),
      }),
    ),
  },
  'runs.check': { input: z.object({ id: z.string() }), output: z.boolean() },
  'runs.list': {
    input: z.null(),
    output: z.array(
      z.object({
        id: z.string(),
        managerId: z.string(),
        workerId: z.string().nullable(),
        executionState: z.string(),
        resultState: z.string(),
        result: z.string().nullable(),
        diagnostic: z.string().nullable(),
      }),
    ),
  },
  'runs.reconcile': { input: z.object({ id: z.string().min(1) }).strict(), output: z.string() },
});
const taskSchema = z
  .object({
    task: z.string().trim().min(1).max(2000),
    expectedOutput: z.string().trim().min(1).max(1000),
    scope: z.string().trim().max(1000).optional(),
    profile: z.enum(['RESEARCH', 'CODING', 'EVIDENCE']).optional(),
  })
  .strict();
type Task = z.infer<typeof taskSchema>;
const workerResponse = z
  .object({ findings: z.array(z.string()), references: z.array(z.string()), uncertainties: z.array(z.string()) })
  .strict();
type Result = {
  status: 'completed' | 'error';
  workerThreadId: string | null;
  model: string | null;
  reasoning: string | null;
  modelEvidence: string | null;
  findings: string[];
  references: string[];
  uncertainties: string[];
  error: { code: string; message: string } | null;
  tokenUsage: unknown | null;
  truncated: boolean;
};
const failure = (code: string, message: string, workerThreadId: string | null = null): Result => ({
  status: 'error',
  workerThreadId,
  model: null,
  reasoning: null,
  modelEvidence: null,
  findings: [],
  references: [],
  uncertainties: [],
  error: { code, message: message.slice(0, 600) },
  tokenUsage: null,
  truncated: false,
});

const cachedResultSchema = z
  .object({
    status: z.enum(['completed', 'error']),
    workerThreadId: z.string().nullable(),
    model: z.string().nullable(),
    reasoning: z.string().nullable(),
    modelEvidence: z.string().nullable(),
    findings: z.array(z.string().max(6000)).max(20),
    references: z.array(z.string().max(6000)).max(20),
    uncertainties: z.array(z.string().max(6000)).max(20),
    error: z
      .object({ code: z.string().max(100), message: z.string().max(600) })
      .strict()
      .nullable(),
    tokenUsage: z.unknown().nullable(),
    truncated: z.boolean(),
  })
  .strict()
  .refine(
    (value) =>
      [...value.findings, ...value.references, ...value.uncertainties].reduce((n, text) => n + text.length, 0) <=
      6000,
  );
type OperationResult = Result | RunResult;
const isTextContract = (value: string | null) => value === 'text-v1' || value === 'text-v2';
function operationFailure(row: LedgerRow, code: string, message: string): OperationResult {
  return isTextContract(row.result_contract)
    ? textFailure(row.profile ?? 'UNKNOWN', code, message, row.worker_id)
    : failure(code, message, row.worker_id);
}
/** Router's own reasons. Any other text comes from BB or a provider and stays in the run journal. */
const PUBLIC_REASONS = new Set([
  'worker_active',
  'worker_request_after_completion',
  'worker_terminal_evidence_missing',
  'worker_pending_or_changed',
  'worker_metadata_mismatch',
  'worker_provider_mismatch',
  'worker_model_mismatch',
  'worker_model_fallback',
  'worker_turn_changed',
  'fallback_evidence_incomplete',
  'invalid_operation_contract',
  'invalid_worker_output',
  'recorded_worker_ownership_missing',
  'manager_ownership_mismatch',
  'router_disabled',
  'caller_not_allowed',
  'worker_workspace_unavailable',
]);
function publicReason(reason: string) {
  return PUBLIC_REASONS.has(reason)
    ? reason
    : 'Worker outcome could not be verified. Recorded details are in the Delegation Router run journal.';
}
const PENDING_NEXT =
  'BB delivers the result to this thread by itself. Do not poll, sleep or wait with commands. Continue independent work; if there is none, end your turn. Use status only if no completion notice came.';
const APPROVAL_NEXT =
  'The Worker waits for a user decision in its thread. Tell the user and do not poll. The result arrives by itself after the decision.';
function cachedResult(row: LedgerRow): OperationResult {
  if (!operationContract(row))
    return operationFailure(
      row,
      'cached_result_invalid',
      'Stored operation contract or snapshot is invalid; original evidence preserved.',
    );
  if (isTextContract(row.result_contract)) {
    try {
      if (!row.cached_result_json || row.cached_result_json.length > 60000) throw new Error('Invalid cache');
      const value = (row.result_contract === 'text-v2' ? guidRunResultSchema : runResultSchema).parse(
        JSON.parse(row.cached_result_json),
      );
      if (value.profileId !== row.profile || value.workerThreadId !== row.worker_id)
        throw new Error('Cache ownership mismatch');
      return value;
    } catch {
      return textFailure(
        row.profile!,
        'cached_result_invalid',
        'Stored result is invalid; original evidence preserved.',
        row.worker_id,
      );
    }
  }
  try {
    if (!row.cached_result_json || row.cached_result_json.length > 60000) throw new Error('Invalid cache');
    return cachedResultSchema.parse(JSON.parse(row.cached_result_json)) as Result;
  } catch {
    return failure(
      'cached_result_invalid',
      'Stored result is invalid; its original evidence was preserved.',
      row.worker_id,
    );
  }
}

export async function registerPlugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    language: {
      type: 'select',
      label: 'Language',
      options: ['en', 'ru'],
      experimental_optionLabels: { en: 'English', ru: 'Русский' },
      default: 'en',
    },
    enabled: {
      type: 'boolean',
      label: 'Enable delegation',
      description: 'Master switch. A project and its root Manager must also be explicitly allowed.',
      default: false,
    },
    activityMap: {
      type: 'boolean',
      label: 'Agent activity map',
      description: 'Shows who works and what was done. It does not affect Workers or token use.',
      default: true,
    },
  });
  let config = await settings.get();
  settings.onChange((next) => {
    config = next;
  });
  const db = bb.storage.database();
  const { confirmFinished, settleOutstanding, reopenContinued, reopenWorker, reopenActive } = createRunMonitor(
    bb,
    db,
  );
  db.transaction(() => {
    const version = db.pragma('user_version', { simple: true }) as number;
    if (version > 5) throw new Error('unsupported_ledger_version');
    if (version >= 3) return;
    db.exec(`CREATE TABLE IF NOT EXISTS research_tasks (
      task_id TEXT PRIMARY KEY, manager_id TEXT NOT NULL, state TEXT NOT NULL,
      worker_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS project_configurations (project_id TEXT PRIMARY KEY, config_json TEXT NOT NULL);`);
    const columns = new Set(
      (db.prepare('PRAGMA table_info(research_tasks)').all() as { name: string }[]).map((x) => x.name),
    );
    for (const name of [
      'experiment_id',
      'project_id',
      'worker_environment_id',
      'provider_id',
      'model',
      'reasoning_level',
      'service_tier',
      'workspace_mode',
      'profile',
    ])
      if (!columns.has(name)) db.exec(`ALTER TABLE research_tasks ADD COLUMN ${name} TEXT`);
    for (const name of [
      'execution_state',
      'result_state',
      'applied_config_json',
      'completion_evidence_json',
      'cached_result_json',
      'diagnostic',
      'consent_json',
    ])
      if (!columns.has(name)) db.exec(`ALTER TABLE research_tasks ADD COLUMN ${name} TEXT`);
    if (!columns.has('reconciliation_required'))
      db.exec('ALTER TABLE research_tasks ADD COLUMN reconciliation_required INTEGER NOT NULL DEFAULT 1');
    db.exec(`UPDATE research_tasks SET execution_state=CASE WHEN state='completed' THEN 'finished' ELSE 'legacy_unresolved' END,result_state=CASE WHEN state='completed' THEN 'legacy' ELSE 'pending' END WHERE execution_state IS NULL;
      UPDATE research_tasks SET diagnostic='Invalid saved execution state or profile',execution_state='legacy_unresolved' WHERE execution_state NOT IN ('reserved','starting','running','unknown','finished','not_started','legacy_unresolved') OR (execution_state IN ('reserved','starting','running','unknown') AND (profile IS NULL OR profile<>'RESEARCH'));
      DROP INDEX IF EXISTS one_open_research; DROP INDEX IF EXISTS one_spawn_per_experiment;
      CREATE INDEX IF NOT EXISTS manager_profile_capacity ON research_tasks(manager_id,profile,execution_state);
      CREATE TABLE IF NOT EXISTS configuration_backups(key TEXT PRIMARY KEY,raw_json TEXT NOT NULL);
      UPDATE research_tasks SET reconciliation_required=1 WHERE execution_state IN ('reserved','starting','running','unknown','legacy_unresolved');
      PRAGMA user_version=3;`);
  }).immediate();
  if (db.pragma('user_version', { simple: true }) !== 5) migrateV4(db);
  const cursorKey = randomBytes(32);
  const projectConfigs = new Map<string, ProjectConfig | null>();
  for (const row of db.prepare('SELECT project_id,config_json FROM project_configurations').all() as {
    project_id: string;
    config_json: string;
  }[]) {
    try {
      const value = projectConfigSchema.parse(JSON.parse(row.config_json));
      projectConfigs.set(row.project_id, value.projectId === row.project_id ? value : null);
      if (value.projectId === row.project_id && JSON.stringify(value) !== row.config_json)
        db.transaction(() => {
          db.prepare('INSERT OR IGNORE INTO configuration_backups(key,raw_json) VALUES (?,?)').run(
            `project:${row.project_id}`,
            row.config_json,
          );
          db.prepare('UPDATE project_configurations SET config_json=? WHERE project_id=?').run(
            JSON.stringify(value),
            row.project_id,
          );
        }).immediate();
    } catch {
      projectConfigs.set(row.project_id, null);
    }
  }
  const storedRouting = await bb.storage.kv.get('routing-settings');
  const previousScope =
    storedRouting && typeof storedRouting === 'object' && 'projectScope' in storedRouting
      ? (storedRouting as Record<string, unknown>).projectScope
      : null;
  const routingValue =
    storedRouting && typeof storedRouting === 'object' && !Array.isArray(storedRouting)
      ? Object.fromEntries(Object.entries(storedRouting).filter(([key]) => key !== 'projectScope'))
      : storedRouting;
  const parsedRouting = routingSettingsSchema.safeParse(
    routingValue ?? { ...defaultRoutingSettings(), projectIds: [...projectConfigs.keys()] },
  );
  let routing = parsedRouting.success ? parsedRouting.data : null;
  const originalGlobal = await bb.storage.kv.get('global-configuration');
  let storedGlobal = originalGlobal;
  // One-time shape adaptation preserves prior settings without broadening old selected-project scope.
  if (storedGlobal && typeof storedGlobal === 'object' && !Array.isArray(storedGlobal)) {
    const { enabled: removedFlag, ...current } = storedGlobal as Record<string, unknown>;
    storedGlobal = {
      ...current,
      fallbackEnabled:
        typeof current.fallbackEnabled === 'boolean'
          ? current.fallbackEnabled
          : previousScope === 'all' && current.selection !== null && current.selection !== undefined,
    };
  }
  const parsedGlobal = globalConfigSchema.safeParse(storedGlobal ?? emptyGlobalConfig());
  let globalPolicy = parsedGlobal.success ? parsedGlobal.data : null;
  const storedPolicies = await bb.storage.kv.get('manager-policies');
  const parsedPolicies = managerPoliciesSchema.safeParse(storedPolicies ?? defaultManagerPolicies());
  let managerPolicies = parsedPolicies.success ? parsedPolicies.data : null;
  if (storedPolicies == null && managerPolicies) await bb.storage.kv.set('manager-policies', managerPolicies);
  else if (managerPolicies) {
    const upgraded = upgradeManagerPolicies(managerPolicies);
    if (upgraded !== managerPolicies) {
      await bb.storage.kv.set('manager-policies', upgraded);
      managerPolicies = upgraded;
    }
  }
  // Staged, idempotent KV migration. A failed write/readback aborts plugin startup;
  // SQL v3 may already exist, but no tool can spawn until all readbacks succeed.
  await bb.storage.kv.set('migration-v3', { stage: 'prepared' });
  for (const [key, raw, value] of [
    ['routing-settings', storedRouting, routing],
    ['global-configuration', originalGlobal, globalPolicy],
  ] as const) {
    if (value && JSON.stringify(raw) !== JSON.stringify(value)) {
      if (raw != null && (await bb.storage.kv.get(`backup-v2:${key}`)) == null)
        await bb.storage.kv.set(`backup-v2:${key}`, raw);
      await bb.storage.kv.set(key, value);
      if (JSON.stringify(await bb.storage.kv.get(key)) !== JSON.stringify(value))
        throw new Error('configuration_migration_readback_failed');
    }
  }
  await bb.storage.kv.set('migration-v3', {
    stage: 'ready',
    invalidProjects: [...projectConfigs].filter(([, v]) => !v).map(([id]) => id),
    globalValid: globalPolicy !== null,
  });
  const profiles = new UnifiedLibrary(db, globalPolicy, projectConfigs);
  const modelFallback = createModelFallback(bb, db);
  profiles.checkText = (profile) => {
    if (profile.workerInstructions.length > 4000)
      throw new CatalogueError('invalid_profile', 'Combined Worker instructions exceed 4000 characters.');
    if (profile.profileId === RESEARCH_ID) checkResearch(profile);
  };
  function refreshProfileViews() {
    globalPolicy = profiles.globalConfig(globalPolicy);
    for (const [id, value] of projectConfigs) if (value) projectConfigs.set(id, profiles.projectConfig(value));
  }
  refreshProfileViews();
  const commonSelection = () => {
    refreshProfileViews();
    return globalPolicy?.fallbackEnabled ? globalPolicy.profiles.RESEARCH.selection : null;
  };
  const ownApplies = (projectId: string) =>
    !!routing && routing.projectIds.includes(projectId) && projectConfigs.has(projectId);
  function inheritedFor(projectId: string) {
    refreshProfileViews();
    return routing
      ? inheritedResearch(
          ownApplies(projectId) ? (projectConfigs.get(projectId) ?? null) : undefined,
          globalPolicy,
        )
      : null;
  }
  function customAccess(projectId: string, threadId: string) {
    return (
      profiles.projectPolicy(projectId).enabled &&
      customManagerAccess(
        {
          routing,
          own: projectConfigs.get(projectId),
          global: globalPolicy,
          policiesValid: managerPolicies !== null,
          rule: profiles.projectAccess(projectId),
        },
        projectId,
        threadId,
      )
    );
  }
  /** The one project switch shown to the user: an older personal configuration can also keep it closed. */
  const projectOpen = (projectId: string) =>
    profiles.projectPolicy(projectId).enabled &&
    (!ownApplies(projectId) || !!projectConfigs.get(projectId)?.enabled);
  function accessRule(projectId: string): AccessRule {
    const saved = profiles.projectAccess(projectId),
      own = ownApplies(projectId) ? projectConfigs.get(projectId) : undefined;
    return saved ?? (own ? { mode: own.managerAccess, ids: own.allowedManagers } : { mode: 'default', ids: [] });
  }
  function projectSettings(projectId: string) {
    const view = profiles.projectView(projectId);
    return {
      ...view,
      policy: { ...view.policy, enabled: projectOpen(projectId) },
      access: accessRule(projectId),
      damaged: ownApplies(projectId) && projectConfigs.get(projectId) === null,
      common: {
        restricted: routing?.mode === 'advanced',
        all: globalPolicy?.allowAllRootManagers ?? false,
        count: globalPolicy?.allowedManagers.length ?? 0,
      },
    };
  }
  /** A thread the project admits: '' when any root thread is accepted, null when the project is closed. */
  function admittedManager(projectId: string) {
    const rule = accessRule(projectId),
      listed = rule.mode === 'default' ? (globalPolicy?.allowedManagers ?? []) : rule.ids;
    return ['', ...listed].find((id) => customAccess(projectId, id)) ?? null;
  }
  /** Where each profile can be launched now, or the first obstacle. The list and the statistics share it. */
  const availability = (entries: ReturnType<UnifiedLibrary['entries']>, list: { id: string }[]) =>
    profiles.readOnce(() => readAvailability(entries, list));
  function readAvailability(entries: ReturnType<UnifiedLibrary['entries']>, list: { id: string }[]) {
    const projects = list.map(({ id }) => ({
      id,
      view: profiles.projectView(id, entries),
      managerId: admittedManager(id),
    }));
    function block({ id, view, managerId }: (typeof projects)[number], profileId: string): ProjectBlock | null {
      const row = view.rows.find((r) => r.profile.profileId === profileId);
      if (!row || !assigned(view.policy.mode, row)) return 'not_assigned';
      if (managerId === null) return 'project_closed';
      // The same resolution that admits a launch, so the list cannot promise more than Router allows.
      try {
        return executionConfiguration(id, managerId, profileId).profile.selection ? null : 'model_not_configured';
      } catch {
        return 'unavailable';
      }
    }
    return entries.flatMap(({ profileId, record }) => {
      if (!record) return [];
      const blocked: Record<string, ProjectBlock> = {};
      const state = (reason: ProfileStatus['reason'], count = 0) => [{ profileId, reason, projects: count, blocked }];
      if (!record.settings.enabled) {
        const hasModel =
          !!record.profile.selection || profiles.overrides(profileId).some((own) => own.patch.selection);
        return state(hasModel ? 'profile_off' : 'model_not_configured');
      }
      let ready = 0;
      for (const project of projects) {
        const reason = block(project, profileId);
        if (reason) blocked[project.id] = reason;
        else ready++;
      }
      const reasons = Object.values(blocked);
      if (ready) return state(null, ready);
      if (reasons.includes('model_not_configured')) return state('model_not_configured');
      if (reasons.includes('unavailable')) return state('unavailable');
      return state(reasons.includes('project_closed') ? 'projects_closed' : 'not_assigned');
    });
  }
  function requireClient(context: { experimental_caller: { kind: string } }) {
    if (context.experimental_caller.kind !== 'client')
      throw new experimental_PluginRpcRefusal({ code: 'forbidden', message: 'BB client access is required.' });
  }
  async function catalogueRpc<T>(
    context: { experimental_caller: { kind: string } },
    action: () => T | Promise<T>,
  ): Promise<T> {
    if (context.experimental_caller.kind !== 'client')
      throw new experimental_PluginRpcRefusal({ code: 'forbidden', message: 'BB client access is required.' });
    try {
      return await action();
    } catch (error) {
      if (error instanceof CatalogueError)
        throw new experimental_PluginRpcRefusal({
          code: error.code.includes('conflict') ? 'conflict' : 'invalid',
          message: `${error.code}: ${error.message.slice(0, 600)}`,
        });
      throw error;
    }
  }
  async function catalogueContext(context?: z.infer<typeof editorContextSchema>): Promise<{
    route: { environmentId: string } | { projectId?: string };
    label: string;
    projectId?: string;
    managerId?: string;
  }> {
    if (context?.threadId) {
      const thread = await bb.sdk.threads.get({ threadId: context.threadId });
      if (
        thread.id !== context.threadId ||
        !thread.environmentId ||
        (context.projectId && thread.projectId !== context.projectId)
      )
        throw new CatalogueError('invalid_profile', 'Editor thread/project does not match.');
      await requireProject(thread.projectId);
      const env = await bb.sdk.environments.get({ environmentId: thread.environmentId });
      if (env.id !== thread.environmentId || env.projectId !== thread.projectId || env.status !== 'ready')
        throw new CatalogueError('worker_workspace_unavailable');
      return {
        route: { environmentId: env.id },
        label: `Editor environment ${env.id} (project ${thread.projectId}); each run validates its Manager environment.`,
        projectId: thread.projectId,
        managerId: thread.parentThreadId === null ? thread.id : undefined,
      };
    }
    if (context?.projectId) {
      await requireProject(context.projectId);
      return {
        route: { projectId: context.projectId },
        label: `Editor project ${context.projectId}; each run validates its Manager environment.`,
        projectId: context.projectId,
      };
    }
    return {
      route: {},
      label:
        'BB catalogue context (Settings has no project/environment selection); each run validates its Manager environment.',
    };
  }
  async function validateManagers(ids: string[], projectId?: string) {
    for (const id of ids) {
      let thread;
      try {
        thread = await bb.sdk.threads.get({ threadId: id });
      } catch {
        return refuse(
          'Selected thread is unavailable. Remove it from the list or choose an existing root thread.',
        );
      }
      if (thread.id !== id || thread.parentThreadId !== null || (projectId && thread.projectId !== projectId))
        return refuse('Only root threads from the configured project may be selected.');
    }
  }
  async function requireProject(projectId: string) {
    const project = await bb.sdk.projects.get({ projectId });
    if (project.id !== projectId) throw new Error('project_mismatch');
  }
  async function validateSelection(
    routing: { environmentId: string } | { projectId?: string },
    selected: Selection,
    signal?: AbortSignal,
  ) {
    return await validateModel(bb, routing, selected, signal);
  }
  /** The base model, or the fallback model of the profile while the base one cannot work. */
  async function chooseModel(
    base: Selection,
    spare: Selection | undefined,
    route: { environmentId: string },
    signal: AbortSignal,
  ) {
    let failure: unknown = null,
      permissionMode: Awaited<ReturnType<typeof validateSelection>> | null = null;
    try {
      permissionMode = await validateSelection(route, base, signal);
    } catch (error) {
      failure = error;
    }
    if (spare && !sameModel(spare, base)) {
      const reason = failure ? invalidReason(failure) : (await modelFallback.unavailable(base, true, signal))?.reason;
      if (reason && !(await modelFallback.unavailable(spare, true, signal)))
        try {
          return {
            selection: spare,
            permissionMode: await validateSelection(route, spare, signal),
            modelFallback: { from: base, reason },
          };
        } catch {
          /* Without a working fallback model the launch goes on as if there were none. */
        }
    }
    if (!permissionMode) throw failure;
    return { selection: base, permissionMode, modelFallback: null };
  }
  const refuse = (message: string): never => {
    throw new experimental_PluginRpcRefusal({ code: 'invalid', message });
  };
  function effectiveInstructions(profile: ProjectConfig['profiles']['RESEARCH'], policies = managerPolicies) {
    if (!policies) return refuse('Manager policies are invalid.');
    const instructions = composeManagerInstructions({
      ...policies,
      research: {
        ...policies.research,
        managerInstructions: profile.managerInstructions ?? policies.research.managerInstructions,
        expectedOutput: profile.expectedOutput ?? policies.research.expectedOutput,
      },
    });
    if (instructions.length > 4000) return refuse('Combined effective Manager policies must fit 4000 characters.');
    return instructions;
  }
  async function modelSeed(projectId?: string): Promise<Selection> {
    // Bootstrap the mandatory concrete picker value from BB's own catalogue.
    // This is an unconfirmed suggestion, never an automatic saved selection.
    try {
      const providers = await bb.sdk.providers.list();
      const provider = providers.find((p) => p.available);
      if (!provider) return refuse('Worker model: no available provider in this environment.');
      const catalog = await bb.sdk.providers.models({
        providerId: provider.id,
        ...(projectId ? { projectId } : {}),
      });
      if (catalog.modelLoadError || !catalog.providers.some((p) => p.id === provider.id && p.available))
        return refuse('Worker model: BB catalogue is unavailable for this environment.');
      const model = catalog.models.find((m) => m.isDefault) ?? catalog.models[0];
      if (!model) return refuse('Worker model: BB returned an empty catalogue.');
      const value = selectionSchema.parse({
        providerId: provider.id,
        model: model.model,
        reasoningLevel: model.defaultReasoningEffort,
      });
      await validateSelection(projectId ? { projectId } : {}, value);
      return value;
    } catch (error) {
      if (error instanceof experimental_PluginRpcRefusal) throw error;
      return refuse('Worker model: cannot initialize the native picker from the BB catalogue.');
    }
  }
  function checkResearch(p: { managerInstructions?: string; expectedOutput?: string }) {
    effectiveInstructions({
      ...p,
      profileId: 'RESEARCH',
      enabled: true,
      accessMode: 'INDEPENDENT',
      selection: null,
    });
  }
  async function validateProfile(
    draft: UnifiedRecord,
    context?: z.infer<typeof editorContextSchema>,
    changes: AssignmentChange[] = [],
  ) {
    if (draft.profile.profileId === RESEARCH_ID) checkResearch(draft.profile);
    for (const id of draft.settings.projects.ids)
      try {
        await requireProject(id);
      } catch {
        throw new CatalogueError('invalid_profile', `Project ${id} is unavailable.`);
      }
    const editor = await catalogueContext(context),
      overrides = profiles.overrides(draft.profile.profileId);
    if (!draft.profile.selection && !overrides.some((own) => own.patch.enabled !== false && own.patch.selection))
      throw new CatalogueError('model_not_configured');
    if (draft.profile.selection) await validateSelection(editor.route, draft.profile.selection);
    const changed = new Map(changes.map((change) => [change.projectId, change.assignment]));
    const added = changes
      .filter(
        (change) => change.assignment === 'on' && !overrides.some((own) => own.projectId === change.projectId),
      )
      .map(({ projectId }) => ({ projectId, patch: {} as (typeof overrides)[number]['patch'] }));
    for (const own of [...overrides, ...added]) {
      if (draft.profile.profileId === RESEARCH_ID) checkResearch({ ...draft.profile, ...own.patch });
      // A model matters only where the profile is connected; connecting it later checks the model again.
      const { mode, ids } = draft.settings.projects;
      const connected = assigned(profiles.projectPolicy(own.projectId).mode, {
        all: mode === 'all',
        selected: ids.includes(own.projectId),
        patch: { ...own.patch, assignment: changed.get(own.projectId) ?? own.patch.assignment },
      });
      if (!connected) continue;
      const selection =
        own.patch.selection === undefined ||
        (draft.profile.profileId === RESEARCH_ID && own.patch.selection === null)
          ? draft.profile.selection
          : own.patch.selection;
      if (!selection)
        throw new CatalogueError('model_not_configured', `Project ${own.projectId} has no effective model.`);
      await requireProject(own.projectId);
      await validateSelection({ projectId: own.projectId }, selection);
    }
    return editor.label;
  }
  /** The common thread rule; a project may replace it on its own page. */
  function accessView() {
    if (!globalPolicy) return refuse('Access configuration unavailable.');
    const data = { all: globalPolicy.allowAllRootManagers, ids: globalPolicy.allowedManagers };
    return {
      ...data,
      token: createHash('sha256')
        .update(JSON.stringify([data, routing]))
        .digest('hex'),
    };
  }
  bb.rpc.register(rpcContract, {
    async 'access.get'(_, context) {
      requireClient(context);
      return accessView();
    },
    async 'access.save'(input, context) {
      requireClient(context);
      const { all, ids, token } = input;
      if (!all) await validateManagers(ids);
      if (accessView().token !== token) return refuse('Access changed. Reload settings.');
      const next = globalConfigSchema.parse({ ...globalPolicy, allowAllRootManagers: all, allowedManagers: ids });
      profiles.writeGlobalAccess(next);
      globalPolicy = next;
      return accessView();
    },
    async 'projects.directory'(_, context) {
      return catalogueRpc(context, async () => {
        const projects = await bb.sdk.projects.list({ includePersonal: true });
        const entries = profiles.entries();
        return projects.map(({ id, name }) => {
          const { policy, rows } = profiles.projectView(id, entries);
          return {
            id,
            name,
            enabled: projectOpen(id),
            count: rows.filter((r) => assigned(policy.mode, r)).length,
            total: rows.length,
          };
        });
      });
    },
    async 'projects.profiles'({ projectId }, context) {
      return catalogueRpc(context, async () => {
        await requireProject(projectId);
        return projectSettings(projectId);
      });
    },
    async 'projects.saveProfiles'(input, context) {
      return catalogueRpc(context, async () => {
        const { projectId, access } = input;
        await requireProject(projectId);
        const personal = ownApplies(projectId) ? projectConfigs.get(projectId) : undefined;
        if (personal === null && input.policy.enabled)
          throw new CatalogueError('invalid_profile', 'Project configuration is corrupt; it was not overwritten.');
        const ruleChanged = !!access && JSON.stringify(access) !== JSON.stringify(accessRule(projectId));
        if (ruleChanged && access.mode === 'selected') await validateManagers(access.ids, projectId);
        // Both older switches follow the one on the page, in the same transaction.
        const next = personal && { ...personal, enabled: input.policy.enabled };
        await profiles.saveProjectView(
          input,
          async (selection) => {
            await validateSelection({ projectId }, selection);
          },
          () => {
            if (ruleChanged) profiles.writeProjectRule(projectId, access);
            if (next) profiles.writeProjectAccess(next);
          },
        );
        if (next) projectConfigs.set(projectId, next);
        return projectSettings(projectId);
      });
    },
    async 'profiles.projects'({ profileId }, context) {
      return catalogueRpc(context, async () => {
        const id = profiles.get(profileId).profile.profileId,
          overrides = new Map(profiles.overrides(id).map((own) => [own.projectId, own])),
          selected = new Set(profiles.get(id).settings.projects.ids);
        return (await bb.sdk.projects.list({ includePersonal: true })).map(({ id: projectId, name }) => {
          const own = overrides.get(projectId),
            patch = own?.patch ?? {};
          return {
            projectId,
            name: name || projectId,
            open: projectOpen(projectId),
            mode: profiles.projectPolicy(projectId).mode,
            assignment: assignment({ patch, selected: selected.has(projectId) }),
            ownModel: patch.selection?.model ?? null,
            revision: own?.revision ?? 0,
          };
        });
      });
    },
    async 'profiles.modelSeed'({ avoidProvider, ...input }, context) {
      return catalogueRpc(context, async () => {
        const editor = await catalogueContext(input);
        const seed = async (providerId: string) => {
          const catalog = await bb.sdk.providers.models({ providerId, ...editor.route });
          const model = catalog.models.find((m) => m.isDefault) ?? catalog.models[0];
          if (!model || catalog.modelLoadError) throw new CatalogueError('worker_catalog_unavailable');
          const selection = selectionSchema.parse({
            providerId,
            model: model.model,
            reasoningLevel: model.defaultReasoningEffort,
          });
          await validateSelection(editor.route, selection);
          return selection;
        };
        const ids = (await bb.sdk.providers.list()).filter((p) => p.available).map((p) => p.id);
        for (const id of avoidProvider ? ids.filter((id) => id !== avoidProvider) : [])
          try {
            return await seed(id);
          } catch {
            /* The next provider may have a usable model. */
          }
        const last = avoidProvider && ids.includes(avoidProvider) ? avoidProvider : ids[0];
        if (!last) throw new CatalogueError('worker_catalog_unavailable');
        return seed(last);
      });
    },
    async 'profiles.fallback'({ profileId }, context) {
      return catalogueRpc(context, async () => {
        const base = profiles.get(profileId).profile.selection,
          selection = profiles.fallbackModel(profileId);
        return { selection, active: base && selection ? await modelFallback.replaced(base, selection) : null };
      });
    },
    async 'profiles.status'(_, context) {
      return catalogueRpc(context, async () => {
        const entries = profiles.entries();
        const available = availability(entries, await bb.sdk.projects.list({ includePersonal: true }));
        const active = new Map<string, Outage | null>();
        // Profiles share models, so each pair is checked once.
        const outages = new Map<string, Outage | null>();
        for (const { profileId, record } of entries) {
          const base = record?.settings.enabled ? record.profile.selection : null,
            spare = base && profiles.fallbackModel(profileId);
          if (!base || !spare) continue;
          const key = JSON.stringify([base.providerId, base.model, spare.providerId, spare.model]);
          if (!outages.has(key)) outages.set(key, await modelFallback.replaced(base, spare));
          active.set(profileId, outages.get(key)!);
        }
        return available.map(({ profileId, reason, projects }) => ({
          profileId,
          reason,
          projects,
          ...(!reason && active.get(profileId) ? { fallback: active.get(profileId) } : {}),
        }));
      });
    },
    async 'stats.runs'(_, ctx) {
      requireClient(ctx);
      return readStatRuns(db);
    },
    async 'stats.catalogue'(_, context) {
      return catalogueRpc(context, async () => {
        const entries = profiles.entries(true),
          projects = await bb.sdk.projects.list({ includePersonal: true }),
          available = new Map(
            availability(
              entries.filter(({ record }) => !record?.metadata.deleted),
              projects,
            ).map((state) => [state.profileId, state]),
          );
        return {
          profiles: entries.map(({ profileId, record }) => ({
            profileId,
            name: record?.profile.name ?? profileId,
            deleted: record?.metadata.deleted ?? false,
            // A damaged record cannot be launched.
            reason: available.has(profileId) ? available.get(profileId)!.reason : ('unavailable' as const),
            blocked: available.get(profileId)?.blocked ?? {},
          })),
          projects: projects.map(({ id, name }) => ({ id, name })),
        };
      });
    },
    async 'profiles.readiness'(input, context) {
      return catalogueRpc(context, async () => {
        const record = input.editorContext?.projectId
            ? profiles.effective(input.profileId, input.editorContext.projectId)
            : profiles.get(input.profileId),
          editor = await catalogueContext(input.editorContext);
        let readinessCode: string | null = null;
        const selection =
          record.profile.profileId === RESEARCH_ID &&
          record.metadata.legacyCommon?.legacyRouting &&
          editor.projectId
            ? inheritedFor(editor.projectId)?.selection
            : record.profile.selection;
        if (!selection) readinessCode = 'model_not_configured';
        else
          try {
            await validateSelection(editor.route, selection);
          } catch (error) {
            readinessCode =
              error instanceof Error && error.message === 'worker_selection_invalid'
                ? error.message
                : 'worker_catalog_unavailable';
          }
        let projectAccess = 'not_evaluated';
        if (editor.projectId) {
          projectAccess =
            !projectOpen(editor.projectId)
              ? 'project_off'
              : !profiles.effective(input.profileId, editor.projectId).connected
                ? 'scope_mismatch'
                : editor.managerId && !customAccess(editor.projectId, editor.managerId)
                  ? 'manager_denied'
                  : 'allowed';
        }
        return {
          modelReady: readinessCode === null,
          readinessCode,
          validationContext: editor.label,
          projectAccess,
          enabled: record.settings.enabled,
        };
      });
    },
    async 'profiles.list'(input, context) {
      return catalogueRpc(context, () => {
        let after = '';
        if (input.cursor) {
          try {
            const parsed = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8'));
            if (typeof parsed.after !== 'string' || Object.keys(parsed).length !== 1) throw new Error();
            after = parsed.after;
          } catch {
            throw new CatalogueError('cursor_invalid');
          }
        }
        const entries = profiles.entries().filter((r) => r.profileId > after),
          page = entries.slice(0, 50),
          fallbackOf = (profileId: string) => {
            const fallback = profiles.fallbackModel(profileId);
            return fallback ? { fallback } : {};
          };
        return {
          items: page.map((r) => ({
            profileId: r.profileId,
            name: r.record?.profile.name ?? r.profileId,
            revision: r.revision,
            valid: r.valid,
            enabled: r.record?.settings.enabled ?? false,
            diagnostic: r.valid
              ? JSON.stringify(r.record?.profile ?? {}).includes('\uFFFD')
                ? 'Profile text contains damaged characters. Review the saved fields.'
                : JSON.stringify(r.record?.metadata.baseline ?? {}).includes('\uFFFD')
                  ? 'Unknown damaged baseline. Review before updating.'
                  : null
              : 'Stored profile is invalid; raw data preserved.',
            ...(r.record
              ? {
                  origin: r.record.metadata.origin,
                  ...(r.record.metadata.origin === 'vendor' &&
                  r.record.profile.description === r.record.metadata.baseline?.description
                    ? { standardDescription: r.record.profile.description }
                    : {}),
                  code: r.record.profile.code,
                  vendorVersion: r.record.metadata.vendorVersion,
                  selection: r.record.profile.selection,
                  ...fallbackOf(r.profileId),
                  projectScope: {
                    mode: r.record.settings.projects.mode,
                    count: r.record.settings.projects.ids.length,
                  },
                }
              : {}),
          })),
          nextCursor:
            entries.length > page.length
              ? Buffer.from(JSON.stringify({ after: page.at(-1)!.profileId })).toString('base64url')
              : null,
        };
      });
    },
    async 'profiles.get'({ profileId }, context) {
      return catalogueRpc(context, () => profiles.get(profileId));
    },
    async 'profiles.create'(input, context) {
      return catalogueRpc(context, () => profiles.create(input));
    },
    async 'profiles.import'({ jsonText, mode, expectedRevision, editorContext }, context) {
      return catalogueRpc(context, () =>
        profiles.import(jsonText, mode, expectedRevision, (draft) =>
          validateProfile(draft, editorContext).then(() => {}),
        ),
      );
    },
    async 'profiles.importPreview'({ jsonText }, context) {
      return catalogueRpc(context, () => profiles.importPreview(jsonText));
    },
    async 'profiles.export'({ profileId }, context) {
      return catalogueRpc(context, () => profiles.export(profileId));
    },
    async 'profiles.update'(input, context) {
      return catalogueRpc(context, async () => {
        let validationContext: string | null = null;
        if (profiles.resolve(input.profileId) === RESEARCH_ID)
          checkResearch(definitionSchema.parse(input.profile));
        for (const { projectId } of input.assignments ?? []) await requireProject(projectId);
        const record = await profiles.update(
          input.profileId,
          input.expectedRevision,
          input.profile,
          input.settings,
          async (draft) => {
            validationContext = await validateProfile(draft, input.editorContext, input.assignments);
            if (input.fallback)
              await validateSelection((await catalogueContext(input.editorContext)).route, input.fallback);
          },
          { assignments: input.assignments, fallback: input.fallback },
        );
        return { record, validationContext };
      });
    },
    async 'profiles.clone'(input, context) {
      return catalogueRpc(context, () => profiles.cloneProfile(input.profileId, input.expectedRevision));
    },
    async 'profiles.delete'(input, context) {
      return catalogueRpc(context, () => {
        profiles.deleteProfile(input.profileId, input.expectedRevision);
        return { deleted: true };
      });
    },
    async 'profiles.restore'(input, context) {
      return catalogueRpc(context, () => profiles.restore(input.profileId, input.expectedRevision));
    },
    async 'profiles.overrides'(input, context) {
      return catalogueRpc(context, () => {
        profiles.get(input.profileId);
        return profiles.overrides(input.profileId);
      });
    },
    async 'profiles.saveOverride'(input, context) {
      return catalogueRpc(context, async () => {
        await requireProject(input.projectId);
        return profiles.saveOverride(
          input.profileId,
          input.projectId,
          input.expectedRevision,
          input.patch,
          async (draft) => {
            if (!draft.profile.selection) throw new CatalogueError('model_not_configured');
            await validateSelection({ projectId: input.projectId }, draft.profile.selection);
          },
        );
      });
    },
    async 'profiles.vendors'(_input, context) {
      return catalogueRpc(context, () => profiles.availableVendors());
    },
    async 'profiles.vendorPreview'(input, context) {
      return catalogueRpc(context, () => profiles.vendorPreview(input.profileId));
    },
    async 'profiles.updateAll'(input, context) {
      return catalogueRpc(context, () =>
        profiles.updateAll(input.updates, (draft) => validateProfile(draft, input.editorContext).then(() => {})),
      );
    },
    async 'profiles.vendorApply'(input, context) {
      return catalogueRpc(context, () =>
        profiles.applyVendor(input.profileId, input.expectedRevision, input.token, input.fields, (draft) =>
          validateProfile(draft, input.editorContext).then(() => {}),
        ),
      );
    },
    async 'profiles.vendorSkip'(input, context) {
      return catalogueRpc(context, () =>
        profiles.skipVendor(input.profileId, input.expectedRevision, input.token),
      );
    },
    async 'router.set'(patch, ctx) {
      requireClient(ctx);
      config = await settings.experimental_set(patch);
      return true;
    },
    async 'activity.runs'({ managerId }, ctx) {
      requireClient(ctx);
      return readManagerRuns(db, managerId);
    },
    async 'runs.check'({ id }, ctx) {
      requireClient(ctx);
      const row = rowFor(id);
      if (!row?.worker_id || !operationContract(row)) return false;
      if (row.execution_state === 'finished') return true;
      try {
        await confirmFinished(row);
        return true;
      } catch (error) {
        if (!(error instanceof ActiveWorker)) unknown(id, error instanceof Error ? error.message : 'Unknown');
        return false;
      }
    },
    async 'runs.page'(input, ctx) {
      requireClient(ctx);
      const page = 'ids' in input ? readRunsById(db, input.ids) : readRunPage(db, input.offset, input.attention),
        titles = await readThreadTitles(bb, page.map((run) => run.managerId));
      return page.map((run) => ({ ...run, managerTitle: titles.get(run.managerId) ?? null }));
    },
    async 'runs.list'(_input, context) {
      if (context.experimental_caller.kind !== 'client') return refuse('BB client access is required.');
      return (
        db.prepare('SELECT * FROM research_tasks ORDER BY updated_at DESC LIMIT 20').all() as LedgerRow[]
      ).map((row) => ({
        id: row.task_id,
        managerId: row.manager_id,
        workerId: row.worker_id,
        executionState: row.execution_state ?? 'invalid',
        resultState: row.result_state ?? 'invalid',
        result: row.cached_result_json?.slice(0, 60000) ?? null,
        diagnostic: row.diagnostic?.slice(0, 600) ?? null,
      }));
    },
    async 'runs.reconcile'({ id }, context) {
      if (context.experimental_caller.kind !== 'client') return refuse('BB client access is required.');
      return JSON.stringify(await reconcileRecorded(id));
    },
    async 'policies.get'(_, context) {
      requireClient(context);
      if (!managerPolicies)
        return refuse('Manager policies are invalid. Delegation is disabled until valid policies are saved.');
      return managerPolicies;
    },
    async 'policies.defaults'(_, context) {
      requireClient(context);
      return defaultManagerPolicies();
    },
    async 'policies.save'(input, context) {
      requireClient(context);
      refreshProfileViews();
      if (globalPolicy) effectiveInstructions(globalPolicy.profiles.RESEARCH, input);
      for (const policy of projectConfigs.values())
        if (policy) effectiveInstructions(effectiveResearch(policy, globalPolicy), input);
      const base = profiles.entries().find((row) => row.profileId === RESEARCH_ID)?.record?.profile;
      if (base)
        for (const patch of [{}, ...profiles.overrides(RESEARCH_ID).map((row) => row.patch)])
          effectiveInstructions(
            { ...base, ...patch, profileId: 'RESEARCH', enabled: true, accessMode: 'INDEPENDENT' },
            input,
          );
      await bb.storage.kv.set('manager-policies', input);
      managerPolicies = input;
      return { saved: true };
    },
    async 'routing.get'(_, context) {
      requireClient(context);
      if (!routing) return refuse('Routing settings are corrupt. Delegation is disabled.');
      return routing;
    },
    async 'routing.save'(input, context) {
      requireClient(context);
      for (const id of input.projectIds) {
        if (!routing?.projectIds.includes(id)) await requireProject(id);
      }
      await bb.storage.kv.set('routing-settings', input);
      routing = input;
      return input;
    },
    async 'project.draft'({ projectId }, context) {
      requireClient(context);
      await requireProject(projectId);
      if (projectConfigs.has(projectId)) {
        if (projectConfigs.get(projectId) === null)
          return refuse('Project configuration is corrupt; it was not overwritten.');
        return { created: false };
      }
      const draft = emptyProjectConfig(projectId);
      profiles.writeProjectAccess(draft);
      projectConfigs.set(projectId, draft);
      return { created: true };
    },
    async 'projects.settings'({ ids }, context) {
      requireClient(context);
      refreshProfileViews();
      const projects = await bb.sdk.projects.list({ includePersonal: true });
      return ids.map((id) => {
        const own = projectConfigs.get(id);
        return {
          id,
          name: projects.find((p) => p.id === id)?.name ?? 'Project unavailable',
          configured: projectConfigs.has(id),
          valid: own !== null,
          fallbackEnabled: globalPolicy?.fallbackEnabled ?? false,
          modelSource: own?.profiles.RESEARCH.selection ? ('project' as const) : ('common' as const),
          selection: own?.profiles.RESEARCH.selection ?? commonSelection(),
        };
      });
    },
    async 'projects.search'({ query, ids }, context) {
      requireClient(context);
      const projects = await bb.sdk.projects.list({ includePersonal: true });
      return projects
        .filter((p) => (ids ? ids.includes(p.id) : p.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())))
        .slice(0, ids ? 100 : 30)
        .map((p) => ({ id: p.id, name: p.name }));
    },
    async 'threads.search'({ query, projectId, ids }, context) {
      requireClient(context);
      if (projectId) await requireProject(projectId);
      let threads;
      if (ids)
        threads = await bb.sdk.threads.list({
          threadIds: ids,
          ...(projectId ? { projectId } : {}),
          hasParent: false,
          limit: 100,
        });
      else if (query.trim()) {
        const found = await bb.sdk.threads.search({ query: query.trim(), limitPerGroup: '50' });
        threads = Object.values(found).flatMap((group) => group.results.map((hit) => hit.thread));
      } else
        threads = await bb.sdk.threads.list({
          ...(projectId ? { projectId } : {}),
          hasParent: false,
          archived: false,
          limit: 30,
        });
      const unique = new Map(
        threads
          .filter(
            (t) =>
              t.parentThreadId === null &&
              (!projectId || t.projectId === projectId) &&
              (ids ||
                !query.trim() ||
                (t.title ?? t.titleFallback ?? '').toLocaleLowerCase().includes(query.toLocaleLowerCase())),
          )
          .map((t) => [t.id, t]),
      );
      return [...unique.values()]
        .slice(0, ids ? 100 : 30)
        .map((t) => ({ id: t.id, name: t.title ?? t.titleFallback ?? 'Untitled thread', projectId: t.projectId }));
    },
    async 'global.get'(_, context) {
      requireClient(context);
      refreshProfileViews();
      if (!globalPolicy)
        return refuse('Global configuration is corrupt. Delegation is blocked until it is repaired.');
      return globalPolicy;
    },
    async 'global.modelSeed'(_, context) {
      requireClient(context);
      return modelSeed();
    },
    async 'global.save'(input, context) {
      requireClient(context);
      effectiveInstructions(input.profiles.RESEARCH);
      for (const policy of projectConfigs.values())
        if (policy) effectiveInstructions(effectiveResearch(policy, input));
      if (
        input.fallbackEnabled &&
        input.profiles.RESEARCH.selection &&
        routing?.mode === 'advanced' &&
        !input.allowAllRootManagers &&
        !input.allowedManagers.length
      )
        return refuse('Select at least one root Manager or allow all root Managers.');
      if (
        input.fallbackEnabled &&
        input.profiles.RESEARCH.selection &&
        routing?.mode === 'advanced' &&
        !input.allowAllRootManagers
      )
        await validateManagers(input.allowedManagers);
      if (
        input.fallbackEnabled &&
        input.profiles.RESEARCH.enabled &&
        input.profiles.RESEARCH.selection &&
        input.profiles.RESEARCH.accessMode === 'PROJECT_READ'
      )
        return refuse(PROJECT_READ_LIMITATION);
      if (input.fallbackEnabled && input.profiles.RESEARCH.enabled && !input.profiles.RESEARCH.selection)
        return refuse('Choose a common Research model before enabling common fallback.');
      if (input.fallbackEnabled && input.profiles.RESEARCH.selection) {
        try {
          await validateSelection({}, input.profiles.RESEARCH.selection);
        } catch {
          return refuse(
            'Global RESEARCH model: Provider / Model / Reasoning / Service tier could not be validated in the BB catalogue.',
          );
        }
      }
      profiles.saveGlobal(input);
      globalPolicy = profiles.globalConfig(input);
      return { saved: true, modelValidated: input.fallbackEnabled && input.profiles.RESEARCH.selection !== null };
    },
    async 'project.remove'({ projectId }, context) {
      requireClient(context);
      await requireProject(projectId);
      profiles.removeProject(projectId);
      projectConfigs.delete(projectId);
      return { removed: true };
    },
    async 'project.get'({ projectId }, context) {
      requireClient(context);
      refreshProfileViews();
      await requireProject(projectId);
      if (projectConfigs.has(projectId) && projectConfigs.get(projectId) === null)
        throw new Error('project_configuration_corrupt');
      const policy = projectConfigs.get(projectId) ?? emptyProjectConfig(projectId);
      return {
        config: policy,
        inherited: !projectConfigs.has(projectId),
        globalSelection: commonSelection(),
        fallbackEnabled: globalPolicy?.fallbackEnabled ?? false,
        effectiveProfile: JSON.parse(JSON.stringify(effectiveResearch(policy, globalPolicy))),
        limitations: [
          PROJECT_READ_LIMITATION,
          'Profiles use the calling Manager environment. Role instructions do not create a technical sandbox.',
        ],
      };
    },
    async 'project.modelSeed'({ projectId }, context) {
      requireClient(context);
      try {
        await requireProject(projectId);
      } catch {
        return refuse('Project: cannot load the selected BB project.');
      }
      return modelSeed(projectId);
    },
    async 'project.save'(input, context) {
      requireClient(context);
      effectiveInstructions(effectiveResearch(input, globalPolicy));
      try {
        await requireProject(input.projectId);
      } catch {
        return refuse('Project: cannot load the selected BB project.');
      }
      const effectiveSelection = input.profiles.RESEARCH.selection ?? commonSelection();
      if (input.enabled && input.profiles.RESEARCH.enabled && !effectiveSelection)
        return refuse(
          'Choose a personal Research model, or enable and configure common fallback before enabling this project.',
        );
      if (
        input.enabled &&
        routing?.mode === 'advanced' &&
        input.managerAccess === 'selected' &&
        !input.allowedManagers.length
      )
        return refuse('Allowed Manager thread IDs: select at least one root Manager.');
      if (routing?.mode === 'advanced' && input.managerAccess === 'selected')
        await validateManagers(input.allowedManagers, input.projectId);
      if (
        input.enabled &&
        input.profiles.RESEARCH.enabled &&
        input.profiles.RESEARCH.accessMode === 'PROJECT_READ'
      )
        return refuse(PROJECT_READ_LIMITATION);
      if (effectiveSelection) {
        try {
          await validateSelection({ projectId: input.projectId }, effectiveSelection);
        } catch (error) {
          return refuse(
            error instanceof Error && error.message === 'worker_selection_invalid'
              ? 'Worker model: Provider / Model / Reasoning / Service tier is not supported by this environment.'
              : 'Worker model: BB catalogue validation failed. Configuration was not saved.',
          );
        }
      }
      profiles.saveProject(input);
      profiles.writeProjectRule(input.projectId, null);
      projectConfigs.set(input.projectId, input);
      return { saved: true, modelValidated: effectiveSelection !== null };
    },
  });
  function executionConfiguration(projectId: string, managerId: string, profileId: string) {
    profileId = profiles.resolve(profileId);
    if (!customAccess(projectId, managerId)) throw new Error('caller_not_allowed');
    let effective: ReturnType<UnifiedLibrary['effective']>;
    try {
      effective = profiles.effective(profileId, projectId);
    } catch (error) {
      if (error instanceof CatalogueError && error.code === 'profile_deleted' && profileId === RESEARCH_ID)
        throw error;
      throw new Error(
        error instanceof CatalogueError && error.code === 'invalid_profile'
          ? 'profile_invalid'
          : 'profile_not_available',
      );
    }
    if (!effective.settings.enabled) throw new Error('profile_not_available');
    profiles.checkText(effective.profile);
    if (profileId === RESEARCH_ID) {
      if (!managerPolicies?.research.enabled) throw new Error('caller_not_allowed');
      const record = profiles.get(RESEARCH_ID);
      if (effective.profile.accessMode === 'PROJECT_READ') throw new Error(PROJECT_READ_LIMITATION);
      // Decode legacy project exclusions and inherited values until live equivalence is verified.
      if (record.metadata.legacyCommon && record.metadata.legacyCommon.legacyRouting !== false) {
        const inherited = inheritedFor(projectId);
        if (!inherited?.enabled) throw new Error('profile_not_available');
        if (inherited.accessMode === 'PROJECT_READ') throw new Error(PROJECT_READ_LIMITATION);
        const patch =
          ownApplies(projectId) || !projectConfigs.has(projectId)
            ? profiles.overrides(RESEARCH_ID).find((r) => r.projectId === projectId)?.patch
            : profiles.managedResearch(projectId);
        const { workerAppend, assignment, enabled, accessMode, selection, ...fields } = patch ?? {};
        const p = {
          ...inherited,
          ...fields,
          selection: selection ?? inherited.selection,
          ...(workerAppend !== undefined ? { workerInstructions: effective.profile.workerInstructions } : {}),
        };
        effectiveInstructions(p);
        effective = {
          ...effective,
          profile: {
            ...record.profile,
            ...p,
            profileId,
            selection: p.selection,
            maxConcurrentWorkers: p.maxConcurrentWorkers ?? 1,
          },
          settings: { ...effective.settings, consentMode: p.consentMode ?? 'PREAUTHORIZED' },
        };
      }
    }
    const { profile, settings: local, revision } = effective,
      fallback = profiles.fallbackModel(profileId);
    return {
      profileId,
      profile,
      selection: profile.selection,
      ...(fallback ? { fallback } : {}),
      consentMode: local.consentMode,
      revision,
      limit: profile.maxConcurrentWorkers,
      guard: JSON.stringify({
        routing,
        access: ownApplies(projectId) ? projectConfigs.get(projectId) : globalPolicy,
        rule: profiles.projectAccess(projectId),
        policies: profileId === RESEARCH_ID ? managerPolicies : managerPolicies?.commonManagerInstructions,
        effective,
      }),
    };
  }
  function immutable<T>(value: T): T {
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) immutable(item);
      Object.freeze(value);
    }
    return value;
  }
  async function verifyCaller(ctx: PluginAgentToolContext) {
    if (!(await settings.get()).enabled) throw new Error('router_disabled');
    const project = await bb.sdk.projects.get({ projectId: ctx.projectId, signal: ctx.signal });
    const manager = await bb.sdk.threads.get({ threadId: ctx.threadId, signal: ctx.signal });
    if (
      project.id !== ctx.projectId ||
      manager.id !== ctx.threadId ||
      manager.projectId !== ctx.projectId ||
      manager.parentThreadId !== null ||
      !manager.environmentId
    )
      throw new Error('caller_not_allowed');
    const env = await bb.sdk.environments.get({ environmentId: manager.environmentId, signal: ctx.signal });
    if (
      env.id !== manager.environmentId ||
      env.projectId !== ctx.projectId ||
      env.status !== 'ready' ||
      !env.hostId ||
      !env.path
    )
      throw new Error('worker_workspace_unavailable');
    // The switch may have been turned off during the reads above.
    if (!(await settings.get()).enabled) throw new Error('router_disabled');
    return { manager, workerEnvironmentId: env.id, projectName: project.name || project.id };
  }
  function listFailure(code: string, message: string, revision: string | null = null) {
    return {
      status: 'error',
      items: [],
      nextCursor: null,
      catalogueRevision: revision,
      error: { code, message: message.slice(0, 600) },
    };
  }
  function visibleConfigurations(ctx: Pick<PluginAgentToolContext, 'projectId' | 'threadId'>) {
    const items = [];
    for (const id of profiles
      .entries()
      .filter((r) => r.valid)
      .map((r) => r.profileId)
      .sort()) {
      try {
        items.push(executionConfiguration(ctx.projectId, ctx.threadId, id));
      } catch {
        /* Unavailable/invalid profiles are not published to Managers. */
      }
    }
    return items;
  }
  function catalogueRevision(ctx: PluginAgentToolContext, entries: ReturnType<typeof visibleConfigurations>) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          caller: ctx.threadId,
          project: ctx.projectId,
          routing,
          enabled: config.enabled,
          access: ownApplies(ctx.projectId)
            ? projectConfigs.get(ctx.projectId)
            : routing?.mode === 'advanced'
              ? globalPolicy
              : null,
          common: managerPolicies?.commonManagerInstructions,
          entries,
        }),
      )
      .digest('hex');
  }
  function encodeCursor(value: unknown) {
    const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
    return payload + '.' + createHmac('sha256', cursorKey).update(payload).digest('hex');
  }
  async function listAgents(input: AgentInput, incoming: PluginAgentToolContext) {
    let scope: ReturnType<typeof captureManagerScope>;
    try {
      scope = captureManagerScope(incoming);
    } catch {
      return listFailure('caller_not_allowed', 'Authenticated root Manager is required.');
    }
    const ctx = { threadId: scope.managerId, projectId: scope.projectId, signal: incoming.signal };
    try {
      await verifyCaller(ctx);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      return listFailure(
        ['router_disabled', 'caller_not_allowed', 'worker_workspace_unavailable'].includes(code)
          ? code
          : 'caller_not_allowed',
        'Caller or workspace could not be verified.',
      );
    }
    if (!customAccess(ctx.projectId, ctx.threadId))
      return listFailure('caller_not_allowed', 'Project or Manager access is disabled.');
    const entries = visibleConfigurations(ctx),
      revision = catalogueRevision(ctx, entries);
    let after = '';
    if (input.cursor) {
      try {
        const [payload, signature, ...rest] = input.cursor.split('.');
        if (rest.length || signature !== createHmac('sha256', cursorKey).update(payload).digest('hex'))
          throw new Error();
        const cursor = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (
          cursor.manager !== ctx.threadId ||
          cursor.project !== ctx.projectId ||
          typeof cursor.after !== 'string' ||
          typeof cursor.revision !== 'string'
        )
          throw new Error();
        if (cursor.revision !== revision)
          return listFailure('catalogue_changed', 'Catalogue changed; read list again.', revision);
        after = cursor.after;
      } catch {
        return listFailure('cursor_invalid', 'Cursor is invalid for this caller/project.');
      }
    }
    await reopenActive(ctx.threadId, ctx.signal);
    await settleOutstanding(undefined, ctx.threadId, ctx.signal);
    const items: unknown[] = [];
    const remaining = entries.filter((e) => e.profileId > after);
    let nextCursor: string | null = null;
    for (let index = 0; index < remaining.length; index++) {
      const e = remaining[index],
        p = e.profile;
      let readinessCode: string | null = null;
      if (!e.selection) readinessCode = 'model_not_configured';
      else
        try {
          const route = {
            environmentId: (await bb.sdk.threads.get({ threadId: ctx.threadId, signal: ctx.signal }))
              .environmentId!,
          };
          await validateSelection(route, e.selection, ctx.signal).catch(async (error) => {
            if (!e.fallback) throw error;
            await validateSelection(route, e.fallback, ctx.signal).catch(() => {
              throw error;
            });
          });
        } catch (error) {
          readinessCode =
            error instanceof Error && error.message === 'worker_selection_invalid'
              ? 'worker_selection_invalid'
              : 'worker_catalog_unavailable';
        }
      const slots = researchAvailability(db, ctx.threadId, e.limit, e.profileId);
      const rawDescription = p.description?.trim() || 'Bounded research';
      const item = {
        profileId: e.profileId,
        name: p.name,
        description: rawDescription.slice(0, 240),
        managerInstructions: p.managerInstructions,
        expectedOutput:
          p.expectedOutput?.trim() ||
          managerPolicies?.research.expectedOutput ||
          'Compact findings and references',
        modelReady: readinessCode === null,
        readinessCode,
        slots: { free: slots.ok ? slots.limit - slots.occupancy : 0, limit: slots.limit },
        descriptionTruncated: rawDescription.length > 240,
      };
      const cursor =
        index < remaining.length - 1
          ? encodeCursor({ manager: ctx.threadId, project: ctx.projectId, revision, after: e.profileId })
          : null;
      const candidate = {
        status: 'completed',
        items: [...items, item],
        nextCursor: cursor,
        catalogueRevision: revision,
        error: null,
      };
      if (items.length >= 20 || Buffer.byteLength(JSON.stringify(candidate), 'utf8') > 65536) break;
      items.push(item);
      nextCursor = cursor;
      if (items.length === 5) break;
    }
    if (!(await settings.get()).enabled || !customAccess(ctx.projectId, ctx.threadId))
      return listFailure('caller_not_allowed', 'Delegation access changed.');
    if (catalogueRevision(ctx, visibleConfigurations(ctx)) !== revision)
      return listFailure(
        'catalogue_changed',
        'Catalogue changed; read list again.',
        catalogueRevision(ctx, visibleConfigurations(ctx)),
      );
    return { status: 'completed', items, nextCursor, catalogueRevision: revision, error: null };
  }
  const rowFor = (id: string) =>
    db.prepare('SELECT * FROM research_tasks WHERE task_id=?').get(id) as LedgerRow | undefined;
  /** Stores the result of the turn in `row`. Throws TurnChanged when the task has moved on to another turn. */
  function recordResult(row: LedgerRow, result: OperationResult, digest?: string) {
    const id = row.task_id;
    return db
      .transaction(() => {
        const existing = rowFor(id);
        if (!existing || !sameTurn(existing, row)) throw new TurnChanged();
        if (existing.cached_result_json) return cachedResult(existing);
        if (digest)
          db.prepare(
            "UPDATE research_tasks SET completion_evidence_json=json_set(completion_evidence_json,'$.outputDigest',?) WHERE task_id=? AND execution_state='finished'",
          ).run(digest, id);
        db.prepare(
          "UPDATE research_tasks SET result_state=?,cached_result_json=?,diagnostic=?,reconciliation_required=0 WHERE task_id=? AND execution_state='finished'",
        ).run(
          result.status === 'completed' ? 'valid' : 'error',
          JSON.stringify(result),
          result.error?.message ?? null,
          id,
        );
        return result;
      })
      .immediate();
  }
  function unknown(id: string, message: string) {
    db.prepare(
      "UPDATE research_tasks SET execution_state=CASE WHEN execution_state='legacy_unresolved' THEN execution_state ELSE 'unknown' END,diagnostic=?,reconciliation_required=1 WHERE task_id=? AND execution_state NOT IN ('finished','not_started')",
    ).run(message.slice(0, 600), id);
  }
  /** Keeps the reason an unread result is unavailable for the run journal. */
  function unread(row: LedgerRow, message: string) {
    if (sameTurn(rowFor(row.task_id), row))
      db.prepare(
        'UPDATE research_tasks SET diagnostic=?,reconciliation_required=1 WHERE task_id=? AND cached_result_json IS NULL',
      ).run(message.slice(0, 600), row.task_id);
  }
  function modelEvidence(row: LedgerRow) {
    const text =
        'client/turn/requested; no provider/modelFallback event observed; inference model not independently attested',
      fallback = runFallback(row);
    return fallback ? `${text}; Router fallback model, base ${fallback.model} unavailable: ${fallback.reason}` : text;
  }
  async function readResult(row: LedgerRow, signal?: AbortSignal): Promise<OperationResult> {
    if (row.cached_result_json) return cachedResult(row);
    const evidence = JSON.parse(row.completion_evidence_json ?? '{}');
    if (evidence.outcome === 'failed' || evidence.outcome === 'interrupted')
      return recordResult(
        row,
        operationFailure(row, 'worker_' + evidence.outcome, 'Worker ' + evidence.outcome),
      );
    const workerId = row.worker_id!;
    try {
      const worker = await bb.sdk.threads.get({ threadId: workerId, signal });
      if (
        worker.id !== workerId ||
        worker.projectId !== row.project_id ||
        worker.parentThreadId !== row.manager_id ||
        worker.environmentId !== row.worker_environment_id
      )
        throw new Error('worker_metadata_mismatch');
      if (worker.providerId !== row.provider_id) throw new Error('worker_provider_mismatch');
      const execution = await bb.sdk.threads.events.list({
        threadId: workerId,
        types: ['client/turn/requested'],
        order: 'desc',
        limit: '1',
        signal,
      });
      const request = execution[0];
      if (evidence.requestSeq !== undefined && request?.seq !== evidence.requestSeq)
        throw new Error('worker_turn_changed');
      if (
        !request ||
        request.type !== 'client/turn/requested' ||
        request.data.execution.model !== row.model ||
        request.data.execution.reasoningLevel !== row.reasoning_level ||
        (row.service_tier !== null && request.data.execution.serviceTier !== row.service_tier)
      )
        throw new Error('worker_model_mismatch');
      const fallbacks = await bb.sdk.threads.events.list({
        threadId: workerId,
        types: ['provider/modelFallback'],
        order: 'desc',
        limit: '1',
        signal,
      });
      if (fallbacks.length) throw new Error('worker_model_fallback');
      const unhandled = await bb.sdk.threads.events.list({
        threadId: workerId,
        types: ['provider/unhandled'],
        order: 'desc',
        limit: '100',
        signal,
      });
      if (unhandled.length >= 100) throw new Error('fallback_evidence_incomplete');
      for (const event of unhandled) {
        if (event.type !== 'provider/unhandled' || event.data.rawEvent.method !== 'sdk/message') continue;
        const params = event.data.rawEvent.params;
        if (!params || typeof params !== 'object' || Array.isArray(params)) continue;
        const message = params.message;
        if (
          message &&
          typeof message === 'object' &&
          !Array.isArray(message) &&
          (message.subtype === 'model_fallback' || message.subtype === 'model_refusal_fallback')
        )
          throw new Error('worker_model_fallback');
      }
      const text = (await bb.sdk.threads.output({ threadId: workerId, signal })).output;
      const latestRequest = (
        await bb.sdk.threads.events.list({
          threadId: workerId,
          types: ['client/turn/requested'],
          order: 'desc',
          limit: '1',
          signal,
        })
      )[0];
      if (latestRequest?.seq !== request.seq) throw new Error('worker_turn_changed');
      if (!operationContract(row)) throw new Error('invalid_operation_contract');
      if (isTextContract(row.result_contract)) {
        if (!text?.trim())
          return recordResult(
            row,
            textFailure(row.profile!, 'worker_output_invalid', 'Worker output is empty.', workerId),
          );

        const usage = await bb.sdk.threads.events.list({
          threadId: workerId,
          types: ['thread/tokenUsage/updated'],
          order: 'desc',
          limit: '1',
          signal,
        });
        const normalized = text.slice(0, 1000000).trim();
        let output = normalized.slice(0, 6000);
        if (/[\uD800-\uDBFF]$/.test(output)) output = output.slice(0, -1);
        const result: RunResult = {
          status: 'completed',
          profileId: row.profile!,
          workerThreadId: workerId,
          model: row.model,
          reasoning: row.reasoning_level,
          modelEvidence: modelEvidence(row),
          output,
          error: null,
          tokenUsage: usage[0]?.type === 'thread/tokenUsage/updated' ? usage[0].data.tokenUsage.total : null,
          truncated: text.length > 1000000 || output.length < normalized.length,
        };
        if (JSON.stringify(result).length > 60000)
          return recordResult(
            row,
            textFailure(
              row.profile!,
              'result_too_large',
              'Serialized cache exceeds 60000 UTF-16 units.',
              workerId,
            ),
          );
        return recordResult(
          row,
          result,
          result.truncated ? createHash('sha256').update(text).digest('hex') : undefined,
        );
      }
      if (!text || text.length > 1000000) throw new Error('invalid_worker_output');
      const raw = text.trim();
      const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
      const parsed = workerResponse.safeParse(
        (() => {
          try {
            return JSON.parse(fenced?.[1] ?? raw);
          } catch {
            return null;
          }
        })(),
      );
      if (!parsed.success) throw new Error('invalid_worker_output');
      const content = parsed.data;
      const usage = await bb.sdk.threads.events.list({
        threadId: workerId,
        types: ['thread/tokenUsage/updated'],
        order: 'desc',
        limit: '1',
        signal,
      });
      let remaining = 6000,
        truncated = false;
      const bound = (arr: string[]) =>
        arr
          .slice(0, 20)
          .map((s) => {
            const v = s.slice(0, Math.max(0, remaining));
            remaining -= v.length;
            if (v.length < s.length) truncated = true;
            return v;
          })
          .filter(Boolean);
      const findings = bound(content.findings),
        references = bound(content.references),
        uncertainties = bound(content.uncertainties);
      if (content.findings.length > 20 || content.references.length > 20 || content.uncertainties.length > 20)
        truncated = true;
      return recordResult(row, {
        status: 'completed',
        workerThreadId: workerId,
        model: row.model,
        reasoning: row.reasoning_level,
        modelEvidence: modelEvidence(row),
        findings,
        references,
        uncertainties,
        error: null,
        tokenUsage: usage[0]?.type === 'thread/tokenUsage/updated' ? usage[0].data.tokenUsage.total : null,
        truncated,
      });
    } catch (error) {
      if (error instanceof TurnChanged) throw error;
      const reason = error instanceof Error ? error.message : 'Result unavailable';
      const result = operationFailure(row, 'worker_unverified', publicReason(reason));
      if (
        [
          'invalid_worker_output',
          'worker_provider_mismatch',
          'worker_model_mismatch',
          'worker_model_fallback',
          'worker_turn_changed',
        ].includes(reason)
      )
        return recordResult(row, result);
      unread(row, reason);
      return result;
    }
  }
  async function reconcileRecorded(id: string, signal?: AbortSignal) {
    return (await reconcileTurn(id, signal)).result;
  }
  /** The result together with the recorded turn it was read from. */
  async function reconcileTurn(
    id: string,
    signal?: AbortSignal,
    retries = 2,
  ): Promise<{ result: OperationResult; turn: LedgerRow | undefined }> {
    const row = rowFor(id);
    const from = (result: OperationResult, turn = row) => ({ result, turn });
    if (!row || !row.worker_id)
      return from(isTextContract(row?.result_contract ?? null)
        ? textFailure(
            row?.profile ?? 'UNKNOWN',
            'worker_unverified',
            'Recorded worker is required; unknown spawn remains unresolved.',
          )
        : failure(
            'recovery_unavailable',
            'Recorded worker is required; unknown spawn remains unresolved.',
            row?.worker_id,
          ));
    if (row.cached_result_json) return from(cachedResult(row));
    if (!operationContract(row)) {
      unknown(id, 'Invalid recorded result contract or snapshot');
      return from(operationFailure(row, 'worker_unverified', 'Invalid recorded result contract or snapshot'));
    }
    try {
      const manager = await bb.sdk.threads.get({ threadId: row.manager_id, signal });
      if (manager.id !== row.manager_id || manager.projectId !== row.project_id || manager.parentThreadId !== null)
        throw new Error('manager_ownership_mismatch');
      if (row.execution_state !== 'finished') await confirmFinished(row, signal);
      const turn = rowFor(id)!;
      return from(await readResult(turn, signal), turn);
    } catch (error) {
      if (error instanceof TurnChanged)
        return retries > 0
          ? reconcileTurn(id, signal, retries - 1)
          : from(operationFailure(row, 'worker_unverified', 'worker_active'));
      const message = error instanceof Error ? error.message : 'Worker outcome unresolved';
      if (!(error instanceof ActiveWorker)) {
        unknown(id, message);
        unread(row, message);
      }
      return from(operationFailure(row, 'worker_unverified', publicReason(message)));
    }
  }
  function pending(taskId: string, workerThreadId: string, profileId: string) {
    return { status: 'pending' as const, taskId, workerThreadId, profileId, next: PENDING_NEXT };
  }
  async function ownTasks(ctx: PluginAgentToolContext, cursor?: string) {
    const scope = captureManagerScope(ctx);
    const route = await verifyCaller(ctx);
    if (!customAccess(scope.projectId, scope.managerId)) throw new Error('caller_not_allowed');
    const owner = JSON.stringify([scope.managerId, scope.projectId, route.workerEnvironmentId]);
    if (cursor) {
      const [payload, signature, ...extra] = cursor.split('.');
      if (extra.length || signature !== createHmac('sha256', cursorKey).update(payload).digest('hex'))
        throw new Error('cursor_invalid');
      const saved = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (saved.owner !== owner || typeof saved.after !== 'string') throw new Error('cursor_invalid');
      cursor = saved.after;
    }
    const rows = db
      .prepare(
        `SELECT * FROM research_tasks WHERE manager_id=? AND project_id=? AND worker_environment_id=?
      AND (? IS NULL OR rowid < (SELECT rowid FROM research_tasks WHERE task_id=? AND manager_id=?)) ORDER BY rowid DESC LIMIT 21`,
      )
      .all(
        scope.managerId,
        scope.projectId,
        route.workerEnvironmentId,
        cursor ?? null,
        cursor ?? null,
        scope.managerId,
      ) as LedgerRow[];
    return {
      items: rows.slice(0, 20).map((row) => ({
        taskId: row.task_id,
        profileId: row.profile,
        workerThreadId: row.worker_id,
        createdAt: row.created_at,
        state: row.execution_state,
        resultState: row.result_state,
        issued: row.completion_evidence_json?.includes('"issued":1') ?? false,
      })),
      nextCursor: rows.length > 20 ? encodeCursor({ owner, after: rows[19].task_id }) : null,
    };
  }
  /** Null when the Worker moved on to another turn while the caller was checked. */
  async function deliver(id: string, result: OperationResult, turn: LedgerRow | undefined, ctx: PluginAgentToolContext) {
    const route = await verifyCaller(ctx),
      { enabled } = await settings.get();
    // Nothing is awaited from here on, so the turn cannot change before the answer leaves.
    const row = rowFor(id)!;
    if (
      row.manager_id !== ctx.threadId ||
      row.project_id !== ctx.projectId ||
      row.worker_environment_id !== route.workerEnvironmentId ||
      !enabled ||
      !customAccess(ctx.projectId, ctx.threadId)
    )
      return operationFailure(row, 'caller_not_allowed', 'Delegation access changed.');
    if (turn?.execution_state === 'finished' && !sameTurn(row, turn)) return null;
    if (row.cached_result_json && row.completion_evidence_json)
      db.prepare(
        "UPDATE research_tasks SET completion_evidence_json=json_set(completion_evidence_json,'$.issued',1) WHERE task_id=? AND cached_result_json=?",
      ).run(id, JSON.stringify(result));
    return result;
  }
  /** Reads and hands over the result of the latest turn; `ticket` answers while the Worker is busy. */
  async function issue<Refusal, Ticket>(
    id: string,
    ctx: PluginAgentToolContext,
    refusal: () => Refusal,
    ticket: () => Ticket,
  ) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { result, turn } = await reconcileTurn(id, ctx.signal);
      if (!(await settings.get()).enabled || !customAccess(ctx.projectId, ctx.threadId)) return refusal();
      if (result.error?.message === 'worker_active') return ticket();
      const delivered = await deliver(id, result, turn, ctx);
      if (delivered) return delivered;
      if (rowFor(id)!.execution_state !== 'finished') break;
    }
    return ticket();
  }
  async function taskStatus(taskId: string, ctx: PluginAgentToolContext) {
    const denied = () => textFailure('UNKNOWN', 'task_unavailable', 'Task unavailable for this Manager.');
    try {
      const scope = captureManagerScope(ctx);
      const route = await verifyCaller(ctx);
      const row = rowFor(taskId);
      if (
        !row?.worker_id ||
        !row.profile ||
        row.manager_id !== scope.managerId ||
        row.project_id !== scope.projectId ||
        row.worker_environment_id !== route.workerEnvironmentId ||
        !operationContract(row)
      )
        return denied();
      const allowed = async () =>
        (await settings.get()).enabled && customAccess(scope.projectId, scope.managerId);
      if (!customAccess(scope.projectId, scope.managerId)) return denied();
      try {
        if (await reopenContinued(row, ctx.signal)) row.execution_state = 'running';
      } catch {
        /* The recorded outcome stays available without BB evidence. */
      }
      if (row.execution_state !== 'finished') {
        const worker = await bb.sdk.threads.get({ threadId: row.worker_id, signal: ctx.signal });
        if (
          worker.id !== row.worker_id ||
          worker.projectId !== row.project_id ||
          worker.parentThreadId !== row.manager_id ||
          worker.environmentId !== row.worker_environment_id ||
          worker.deletedAt !== null
        )
          return denied();
        const interactions = await bb.sdk.threads.interactions.list({ threadId: worker.id, signal: ctx.signal });
        if (
          !['idle', 'error'].includes(worker.status) ||
          worker.failedTurn?.retryQueued ||
          worker.queuedMessageCount ||
          worker.activeBackgroundAgentCount ||
          interactions.length
        ) {
          if (!(await allowed())) return denied();
          return {
            ...pending(taskId, row.worker_id, row.profile),
            ...(interactions.length ? { waitingForApproval: true, next: APPROVAL_NEXT } : {}),
          };
        }
      }
      const { worker_id: workerId, profile } = row;
      return await issue(taskId, ctx, denied, () => pending(taskId, workerId, profile));
    } catch {
      return denied();
    }
  }
  async function outputPage(taskId: string, offset: number, ctx: PluginAgentToolContext) {
    const denied = () => textFailure('UNKNOWN', 'task_unavailable', 'Verified output is unavailable.');
    try {
      const scope = captureManagerScope(ctx);
      const route = await verifyCaller(ctx),
        row = rowFor(taskId);
      if (
        !row?.worker_id ||
        row.manager_id !== scope.managerId ||
        row.project_id !== scope.projectId ||
        row.worker_environment_id !== route.workerEnvironmentId ||
        !customAccess(scope.projectId, scope.managerId) ||
        operationContract(row) !== 'text-v2' ||
        !row.cached_result_json ||
        cachedResult(row).status !== 'completed'
      )
        return denied();
      const evidence = JSON.parse(row.completion_evidence_json ?? '{}');
      if (!evidence.outputDigest || !evidence.requestSeq) return denied();
      const args = { threadId: row.worker_id, signal: ctx.signal };
      const worker = await bb.sdk.threads.get(args);
      if (
        worker.parentThreadId !== scope.managerId ||
        worker.id !== row.worker_id ||
        worker.projectId !== scope.projectId ||
        worker.environmentId !== route.workerEnvironmentId ||
        worker.deletedAt !== null ||
        worker.providerId !== row.provider_id
      )
        return denied();
      const { output } = await bb.sdk.threads.output(args);
      const [last] = await bb.sdk.threads.events.list({
        ...args,
        types: ['client/turn/requested'],
        order: 'desc',
        limit: '1',
      });
      if (
        !output ||
        last?.seq !== evidence.requestSeq ||
        createHash('sha256').update(output).digest('hex') !== evidence.outputDigest ||
        offset >= output.length
      )
        return denied();
      if (
        (await verifyCaller(ctx)).workerEnvironmentId !== route.workerEnvironmentId ||
        !(await settings.get()).enabled ||
        !customAccess(scope.projectId, scope.managerId) ||
        !sameTurn(rowFor(taskId), row)
      )
        return denied();
      let end = Math.min(output.length, offset + 6000, 1000000);
      if (/[\uD800-\uDBFF]/.test(output[end - 1])) end--;
      return {
        taskId,
        offset,
        output: output.slice(offset, end),
        nextOffset: end < Math.min(output.length, 1000000) && end > offset ? end : null,
        limited: output.length > 1000000,
      };
    } catch {
      return denied();
    }
  }
  async function collect(
    id: string,
    workerId: string,
    ctx: PluginAgentToolContext,
    profileId: string,
    seconds: number,
    resumable: boolean,
  ) {
    const ticket = () =>
      resumable
        ? pending(id, workerId, profileId)
        : failure(
            'worker_pending',
            'In progress. The result arrives by itself; do not poll or restart. If no notice came, use delegate_agent status with taskId ' +
              id +
              '.',
            workerId,
          );
    if (seconds <= 0) return ticket();
    try {
      const waited = await bb.sdk.threads.wait({
        threadId: workerId,
        status: 'idle',
        timeoutMs: Math.min(seconds * 1000, 45000),
        signal: ctx.signal,
      });
      if (!waited.matched) return ticket();
      const refusal = () => operationFailure(rowFor(id)!, 'caller_not_allowed', 'Delegation access changed.');
      if (!(await settings.get()).enabled || !customAccess(ctx.projectId, ctx.threadId)) return refusal();
      return await issue(id, ctx, refusal, ticket);
    } catch (error) {
      if ((error as Error)?.name === 'ThreadWaitTimeoutError') return ticket();
      const message = ctx.signal.aborted
        ? 'Wait cancelled'
        : error instanceof Error
          ? error.message
          : 'Worker outcome unresolved';
      unknown(id, message);
      const result = operationFailure(
        rowFor(id)!,
        ctx.signal.aborted ? 'wait_cancelled' : 'worker_unverified',
        (ctx.signal.aborted ? message : publicReason(message)) + '; taskId ' + id,
      );
      return resumable ? { ...result, taskId: id } : result;
    }
  }
  async function execute(
    task: Task,
    incoming: PluginAgentToolContext,
    profileId = 'RESEARCH',
    resultContract: ResultContract = 'legacy-research-v1',
    background = false,
  ): Promise<OperationResult | ReturnType<typeof pending>> {
    const started = Date.now();
    profileId = profiles.resolve(profileId);
    const fail = (code: string, message: string, workerId: string | null = null): OperationResult =>
      resultContract === 'legacy-research-v1'
        ? failure(code, message, workerId)
        : textFailure(profileId, code, message, workerId);
    let scope: ReturnType<typeof captureManagerScope>;
    try {
      scope = captureManagerScope(incoming);
    } catch {
      return fail(
        isTextContract(resultContract) ? 'caller_not_allowed' : 'manager_scope_unknown',
        'Authenticated Manager context is required.',
      );
    }
    const ctx = { threadId: scope.managerId, projectId: scope.projectId, signal: incoming.signal };
    // Capture the whole operation before the first await. No mutable profile references cross awaits.
    let captured: ReturnType<typeof executionConfiguration>;
    try {
      captured = immutable(
        JSON.parse(JSON.stringify(executionConfiguration(ctx.projectId, ctx.threadId, profileId))),
      );
    } catch (error) {
      if (resultContract === 'legacy-research-v1') {
        if (error instanceof CatalogueError && error.code === 'profile_deleted')
          return failure(
            'profile_inactive',
            'The Research profile was deleted. Restore it explicitly before delegating.',
          );
        if (!managerPolicies?.research.enabled)
          return failure('policy_disabled', 'Research Manager policy is disabled or invalid.');
        if (task.profile && task.profile !== 'RESEARCH')
          return failure('profile_inactive', 'Only the RESEARCH profile can execute.');
        return error instanceof Error && error.message === PROJECT_READ_LIMITATION
          ? failure('project_read_unavailable', PROJECT_READ_LIMITATION)
          : failure('role_or_workspace_denied', 'Caller, workspace or worker selection could not be verified.');
      }
      return fail(
        error instanceof Error &&
          ['profile_not_available', 'caller_not_allowed', 'profile_invalid'].includes(error.message)
          ? error.message
          : 'profile_invalid',
        'Profile is not available to this Manager.',
      );
    }
    const migration = await bb.storage.kv.get('migration-v3');
    if (
      !migration ||
      typeof migration !== 'object' ||
      Array.isArray(migration) ||
      !('stage' in migration) ||
      migration.stage !== 'ready'
    )
      return fail(
        isTextContract(resultContract) ? 'router_unavailable' : 'migration_not_ready',
        'Configuration migration has not completed.',
      );
    if (resultContract === 'legacy-research-v1' && task.profile && task.profile !== 'RESEARCH')
      return failure('profile_inactive', 'Only the RESEARCH profile can execute.');
    let route: Awaited<ReturnType<typeof verifyCaller>>;
    let chosen: Awaited<ReturnType<typeof chooseModel>>;
    try {
      route = await verifyCaller(ctx);
      if (!captured.selection) throw new Error('model_not_configured');
      chosen = await chooseModel(
        captured.selection,
        captured.fallback,
        { environmentId: route.workerEnvironmentId },
        ctx.signal,
      );
    } catch (error) {
      return fail(
        resultContract === 'legacy-research-v1'
          ? 'role_or_workspace_denied'
          : error instanceof Error &&
              [
                'router_disabled',
                'caller_not_allowed',
                'worker_workspace_unavailable',
                'model_not_configured',
                'worker_selection_invalid',
                'worker_catalog_unavailable',
              ].includes(error.message)
            ? error.message
            : 'worker_catalog_unavailable',
        'Caller, workspace or worker selection could not be verified.',
      );
    }
    await reopenActive(ctx.threadId, ctx.signal);
    await settleOutstanding(undefined, ctx.threadId, ctx.signal);
    for (const row of db
      .prepare(
        "SELECT task_id FROM research_tasks WHERE manager_id=? AND execution_state='legacy_unresolved' AND worker_id IS NOT NULL",
      )
      .all(ctx.threadId) as { task_id: string }[])
      await reconcileRecorded(row.task_id, ctx.signal);
    const applied = captured.profile,
      { selection, permissionMode } = chosen;
    const resumable = resultContract === 'text-v2';
    const taskKey = resumable
      ? createHash('sha256')
          .update(JSON.stringify([task.task, task.scope ?? '']))
          .digest('hex')
      : undefined;
    const duplicate = () => {
      if (!taskKey) return;
      const active = db
        .prepare(
          `SELECT * FROM research_tasks WHERE manager_id=? AND project_id=? AND profile=?
        AND execution_state IN ('reserved','starting','running','unknown')`,
        )
        .all(ctx.threadId, ctx.projectId, profileId) as LedgerRow[];
      for (const row of active) {
        if (operationContract(row) !== 'text-v2' || JSON.parse(row.applied_config_json!).taskKey !== taskKey)
          continue;
        if (row.worker_id && row.worker_environment_id === route.workerEnvironmentId)
          return pending(row.task_id, row.worker_id, profileId);
        return fail('profile_capacity_reached', 'Identical task already reserved or unresolved. Do not retry.');
      }
    };
    const existing = duplicate();
    if (existing) return existing;
    const available = researchAvailability(db, ctx.threadId, captured.limit, profileId);
    if (!available.ok)
      return fail(
        available.code,
        `${applied.name} occupancy ${available.occupancy}/${available.limit}; unresolved legacy records require reconciliation.`,
      );
    const consentMode = captured.consentMode;
    let consentRecord: { source: string; mode: string; approved: boolean; managerId: string; projectId: string };
    if (consentMode === 'EXPLICIT_REQUIRED') {
      let approval;
      try {
        approval = await bb.ui.requestInput(
          {
            threadId: ctx.threadId,
            rendererId: 'research-consent',
            title:
              config.language === 'ru'
                ? `Разрешить запуск ${applied.name}?`
                : `Allow this ${applied.name} Worker?`,
            payload: {
              profileName: applied.name,
              projectId: ctx.projectId,
              projectName: route.projectName,
              permissionMode,
              workerInstructions: applied.workerInstructions ?? '',
              profileOutput: applied.expectedOutput ?? '',
              reasoning: selection.reasoningLevel,
              task: task.task,
              expectedOutput: task.expectedOutput,
              scope: task.scope ?? '',
              model: selection.model,
              provider: selection.providerId,
              ...(chosen.modelFallback
                ? {
                    baseModel: chosen.modelFallback.from.model,
                    baseProvider: chosen.modelFallback.from.providerId,
                    fallbackReason: chosen.modelFallback.reason,
                  }
                : {}),
              ...(isTextContract(resultContract) ? { profileId } : {}),
            },
            describeSubmission: (value) => ({
              detail: value === true ? 'Allowed this Worker only.' : 'Worker declined.',
            }),
          },
          { signal: ctx.signal },
        );
      } catch {
        return fail('delegation_not_authorized', 'Explicit approval was not available.');
      }
      if (approval.outcome !== 'submitted' || approval.value !== true)
        return fail('delegation_not_authorized', 'This Worker was not approved.');
      consentRecord = {
        source: 'bb.ui.requestInput',
        mode: 'EXPLICIT_REQUIRED',
        approved: true,
        managerId: ctx.threadId,
        projectId: ctx.projectId,
      };
    } else {
      // Standing approval comes from the saved RESEARCH policy itself; every other gate (master, routing, manager allow-list, capacity, model validation) still applies.
      consentRecord = {
        source: 'profile-preauthorization',
        mode: 'PREAUTHORIZED',
        approved: true,
        managerId: ctx.threadId,
        projectId: ctx.projectId,
      };
    }
    // Revalidate after the consent decision; a stale approval cannot override OFF/revocation.
    if (ctx.signal.aborted) return fail('delegation_cancelled', 'The call was cancelled before dispatch.');
    try {
      const latest = await verifyCaller(ctx);
      if (
        latest.workerEnvironmentId !== route.workerEnvironmentId ||
        JSON.stringify(executionConfiguration(ctx.projectId, ctx.threadId, profileId)) !== JSON.stringify(captured)
      )
        throw new Error('configuration_changed');
      if (
        !(await settings.get()).enabled ||
        JSON.stringify(executionConfiguration(ctx.projectId, ctx.threadId, profileId)) !== JSON.stringify(captured)
      )
        throw new Error('configuration_changed');
    } catch {
      return fail('configuration_changed', 'Delegation was revoked or its configuration/ownership changed.');
    }
    const snapshot = immutable({
      snapshotVersion: 5,
      lifecycleVersion: 2,
      taskKey,
      result_contract: resultContract,
      scope: { ...scope, profile: profileId },
      profileId,
      profile: applied,
      selection,
      ...(chosen.modelFallback ? { modelFallback: chosen.modelFallback } : {}),
      consentMode,
      revision: captured.revision,
      managerId: ctx.threadId,
      projectId: ctx.projectId,
      environmentId: route.workerEnvironmentId,
    });
    let reservation: ReturnType<typeof reserveResearch>;
    // Check again after consent, without yielding between lookup and reservation.
    const concurrent = duplicate();
    if (concurrent) return concurrent;
    try {
      reservation = reserveResearch(db, {
        managerId: ctx.threadId,
        projectId: ctx.projectId,
        environmentId: route.workerEnvironmentId,
        limit: captured.limit,
        snapshot: JSON.stringify(snapshot),
        profileId,
        resultContract,
        ...selection,
      });
    } catch {
      return fail('ledger_error', 'Reservation failed closed.');
    }
    if (!reservation.ok)
      return fail(
        reservation.code,
        `${applied.name} occupancy ${reservation.occupancy}/${reservation.limit}; unresolved legacy records require reconciliation.`,
      );
    const id = reservation.id;
    let workerId: string | null = null,
      dispatched = false;
    try {
      db.prepare('UPDATE research_tasks SET consent_json=? WHERE task_id=?').run(
        JSON.stringify(consentRecord),
        id,
      );
      const prompt =
        resultContract === 'legacy-research-v1'
          ? `Research in the calling Manager environment. Do not modify project files. This task does not provide a technical read-only sandbox. Do not create threads, call agents, run tests, edit files or launch models. Return ONLY JSON with arrays of strings: findings, references, uncertainties.\nProfile instructions: ${applied.workerInstructions ?? ''}\nProfile output requirements: ${applied.expectedOutput ?? ''}\nTask: ${task.task}\nExpected: ${task.expectedOutput}\nScope: ${task.scope ?? 'bounded to task'}`
          : `Work in the calling Manager environment. Do not create threads, delegate or launch models. Return a summary under 6000 characters. Put links or paths to available full reports first. Include no secrets. Role instructions are not a technical sandbox and do not override BB or user permissions.\nProfile: ${profileId}\nProfile instructions: ${applied.workerInstructions ?? ''}\nProfile output requirements: ${applied.expectedOutput ?? ''}\nTask: ${task.task}\nExpected: ${task.expectedOutput}\nScope: ${task.scope ?? 'bounded to task'}`;
      if (ctx.signal.aborted) throw new Error('cancelled_before_dispatch');
      db.prepare("UPDATE research_tasks SET execution_state='starting' WHERE task_id=?").run(id);
      dispatched = true;
      const worker = await bb.sdk.threads.spawn({
        projectId: ctx.projectId,
        parentThreadId: ctx.threadId,
        environment: { type: 'reuse', environmentId: route.workerEnvironmentId },
        ...selection,
        executionInputSources: {
          providerId: 'explicit',
          model: 'explicit',
          reasoningLevel: 'explicit',
          ...(selection.serviceTier ? { serviceTier: 'explicit' as const } : {}),
          permissionMode: 'explicit',
        },
        permissionMode,
        prompt,
        title: `${applied.name} ${id.slice(0, 12)}`,
      });
      workerId = worker.id;
      if (!workerId) throw new Error('missing_worker_id');
      db.prepare(
        "UPDATE research_tasks SET worker_id=?,execution_state='running',reconciliation_required=0 WHERE task_id=?",
      ).run(workerId, id);
      return await collect(
        id,
        workerId,
        ctx,
        profileId,
        background ? 0 : Math.min(applied.waitSeconds ?? 45, Math.max(0, 45 - (Date.now() - started) / 1000)),
        resumable,
      );
    } catch (error) {
      if (dispatched) {
        db.prepare(
          "UPDATE research_tasks SET worker_id=?,execution_state='unknown',reconciliation_required=1,diagnostic='Spawn outcome unknown' WHERE task_id=? AND execution_state<>'finished'",
        ).run(workerId, id);
        return fail('spawn_uncertain', 'Spawn outcome is uncertain; no automatic retry.', workerId);
      }
      const reason = error instanceof Error ? error.message : '';
      const cancelled = reason === 'cancelled_before_dispatch';
      db.prepare(
        "UPDATE research_tasks SET execution_state='not_started',result_state='error',diagnostic=? WHERE task_id=?",
      ).run('Confirmed pre-dispatch refusal' + (cancelled || !reason ? '' : ': ' + reason.slice(0, 560)), id);
      return fail(
        isTextContract(resultContract) ? 'ledger_error' : 'not_started',
        cancelled ? reason : 'Dispatch refused before the Worker started.',
      );
    }
  }
  bb.agents.registerTool({
    name: 'delegate_research',
    description:
      'Send one bounded read-only research task to the configured Worker. Provide a self-contained task, expectedOutput and optional scope; use profile RESEARCH. Returns compact findings, references and uncertainties, or a refusal. Follow the supplied Manager policies; no automatic retries. Use delegate_agent for other enabled roles.',
    parameters: taskSchema,
    execute: async (params, ctx) => {
      try {
        return JSON.stringify(await execute(params, ctx));
      } catch {
        return JSON.stringify(failure('router_unavailable', 'Router state is unavailable; no automatic retry.'));
      }
    },
  });
  registerAgentTool(bb, async (input, ctx) => {
    if (input.action === 'output') return JSON.stringify(await outputPage(input.taskId!, input.offset!, ctx));
    if (input.action === 'tasks')
      try {
        return JSON.stringify(await ownTasks(ctx, input.cursor));
      } catch {
        return JSON.stringify(listFailure('task_unavailable', 'Tasks unavailable.'));
      }
    if (input.action === 'status') return JSON.stringify(await taskStatus(input.taskId!, ctx));
    try {
      return JSON.stringify(
        input.action === 'list'
          ? await listAgents(input, ctx)
          : await execute(
              {
                task: input.task!,
                expectedOutput: input.expectedOutput!,
                ...(input.scope !== undefined ? { scope: input.scope } : {}),
              },
              ctx,
              input.profileId!,
              'text-v2',
              input.action === 'start',
            ),
      );
    } catch {
      return JSON.stringify(
        input.action === 'list'
          ? listFailure('router_unavailable', 'Router is unavailable.')
          : textFailure(input.profileId!, 'router_unavailable', 'Router is unavailable; no automatic retry.'),
      );
    }
  });
  for (const event of ['thread.idle', 'thread.failed'] as const)
    bb.events?.on?.(event, ({ thread }) =>
      reopenWorker(thread.id)
        .then(() => settleOutstanding(thread.id))
        .catch(() => {}),
    );
  bb.events?.on?.('turn.failed', (event) => modelFallback.record(event).catch(() => {}));
  // A follow-up message takes the slot back while the Worker is busy again.
  bb.events?.on?.('thread.active', ({ thread }) => reopenWorker(thread.id).catch(() => {}));
  await reopenActive();
  await settleOutstanding();
  bb.agents.configure((ctx) => {
    let research: ReturnType<typeof executionConfiguration> | null = null;
    if (ctx.thread.parentThreadId === null)
      try {
        research = executionConfiguration(ctx.project.id, ctx.thread.id, RESEARCH_ID);
      } catch {
        /* Deleted, disabled or unauthorized Research remains unavailable. */
      }
    const allowed = config.enabled && research !== null && !!research.selection;
    const access =
      config.enabled && ctx.thread.parentThreadId === null && customAccess(ctx.project.id, ctx.thread.id);
    const available =
      access && visibleConfigurations({ projectId: ctx.project.id, threadId: ctx.thread.id }).length > 0;
    const general =
      available ||
      (access &&
        !!db
          .prepare(
            'SELECT 1 FROM research_tasks WHERE manager_id=? AND project_id=? AND worker_id IS NOT NULL LIMIT 1',
          )
          .get(ctx.thread.id, ctx.project.id));
    return {
      tools: [...(allowed ? ['delegate_research'] : []), ...(general ? ['delegate_agent'] : [])],
      skills: [],
      ...(allowed && managerPolicies
        ? {
            instructions: effectiveInstructions({
              ...research!.profile,
              profileId: 'RESEARCH',
              enabled: true,
              accessMode: 'INDEPENDENT',
            }),
          }
        : available && managerPolicies
          ? { instructions: managerPolicies.commonManagerInstructions }
          : {}),
    };
  });
  return {
    recoverRecorded: async (id: string, ctx: PluginAgentToolContext) => {
      const row = rowFor(id);
      if (!row || row.manager_id !== ctx.threadId || row.project_id !== ctx.projectId)
        return failure('recovery_unavailable', 'Recorded ownership does not match.');
      return reconcileRecorded(id, ctx.signal);
    },
  };
}

export default async function plugin(bb: BbPluginApi) {
  await registerPlugin(bb);
}
