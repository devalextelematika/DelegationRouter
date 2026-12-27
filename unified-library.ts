import {
  accessRuleSchema,
  policySchema,
  projectSaveSchema,
  assigned,
  workerText,
  type AccessRule,
  type AssignmentChange,
} from './project-access.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Database } from './catalogue-storage.js';
import { CatalogueError } from './profile-repository.js';
import { catalogueSelectionSchema, profileImportSchema, profileSettingsSchema } from './profile-contracts.js';
import {
  emptyGlobalConfig,
  emptyProjectConfig,
  globalConfigSchema,
  projectConfigSchema,
  type GlobalConfig,
  type ProjectConfig,
} from './configuration.js';
import {
  definitionSchema,
  unifiedRecordSchema,
  overrideSchema,
  vendorSchema,
  freshSettings,
  freshMetadata,
  templateChanges,
  hasTemplateUpdate,
  templateFields,
  equalValue,
  type Definition,
  type UnifiedRecord,
  type VendorProfile,
  type EditableField,
  type ProfileOverride,
} from './unified-contracts.js';
import { BROWSER_QA_ID, adoptedProfilesV1, vendorProfiles, RESEARCH_ID } from './vendor-profiles.js';

type Validation = (record: UnifiedRecord) => Promise<void>;
type Stored = { profile_id: string; record_json: string; revision: number };
type Entry = { profileId: string; revision: number } & (
  | { valid: true; record: UnifiedRecord }
  | { valid: false; record: null }
);
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const damagedV1: Record<string, string> = {
  '1f96eddb-c995-46fb-992e-f9bed6c9678b': 'c2c750bd1c387a49e2b53ad1e4777305b1b0eb6ee64a9e631f2b292f883019c8',
  '4ffddb5f-8586-429a-851f-b0175b0b35a1': 'ce3f8951936b79fd9b6e299ad18e4832df8d0b7e15b64b150b3965d7004f7b46',
  'ba444269-2f2e-4782-8e68-751a3a3027a2': 'ee271d89b554c2fb902a72dc4e9582d75cfbb0560a503d6883c935907e395d47',
  'ba4b0414-1502-4c2e-a14a-4470d5fe8297': '578724b29a01622d46f464349c89d7cbaaf2030aa47323fe2d95dfd29408d2c9',
  'c530bd47-e056-4fe9-9ccb-d663f72dc6f3': '18aaf0b93e4828dfce728e5ec18ca6f62d0dec20b57a8e02ea992b7cc39260a8',
  'fba0b42b-17ea-4265-bd21-1b5a881e702f': '0bbbf3339b990c4b819d9fd52d7666014d9a025466d756a877cf5c7a49b4b855',
};
const optionalCommon = [
  'description',
  'managerInstructions',
  'workerInstructions',
  'expectedOutput',
  'maxConcurrentWorkers',
  'consentMode',
] as const;

/** v5 is authoritative. v4 rows and old KV payloads are preserved as migration evidence. */
function standardSettings(id: string): UnifiedRecord['settings'] {
  const settings = freshSettings();
  return id === BROWSER_QA_ID ? { ...settings, consentMode: 'EXPLICIT_REQUIRED' } : settings;
}
/** The text of an imported profile comes from elsewhere, so the user confirms each launch until they change this. */
const importedSettings = (): UnifiedRecord['settings'] => ({ ...freshSettings(), consentMode: 'EXPLICIT_REQUIRED' });
export class UnifiedLibrary {
  constructor(
    private db: Database,
    global: GlobalConfig | null,
    projects: Map<string, ProjectConfig | null>,
    private vendors: readonly VendorProfile[] = vendorProfiles,
  ) {
    this.vendors = vendors.map((value) => vendorSchema.parse(value));
    if (
      this.vendors.length > 100 ||
      new Set(this.vendors.map((v) => v.profile.profileId)).size !== this.vendors.length
    )
      throw new Error('invalid_vendor_manifest');
    this.migrate(global, projects);
  }
  private meta(key: string) {
    const row = this.db.prepare('SELECT value_json FROM profile_library_meta WHERE key=?').get(key) as
      | { value_json: string }
      | undefined;
    return row ? JSON.parse(row.value_json) : null;
  }
  private setMeta(key: string, value: unknown) {
    this.db
      .prepare(
        'INSERT INTO profile_library_meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',
      )
      .run(key, JSON.stringify(value));
  }
  private put(record: UnifiedRecord) {
    const clean = unifiedRecordSchema.parse(record);
    this.db
      .prepare(
        'INSERT INTO unified_profiles VALUES (?,?,?) ON CONFLICT(profile_id) DO UPDATE SET record_json=excluded.record_json,revision=excluded.revision',
      )
      .run(clean.profile.profileId, JSON.stringify(clean), clean.revision);
    return clone(clean);
  }
  private migrate(global: GlobalConfig | null, projects: Map<string, ProjectConfig | null>) {
    this.db
      .transaction(() => {
        const version = this.db.pragma('user_version', { simple: true });
        if (version !== 4 && version !== 5) throw new Error('unsupported_ledger_version');
        if (version === 5) {
          this.db.prepare('SELECT profile_id,record_json,revision FROM unified_profiles LIMIT 0').all();
          this.db.prepare('SELECT alias,profile_id FROM profile_aliases LIMIT 0').all();
          this.db.prepare('SELECT profile_id,project_id,patch_json,revision FROM profile_overrides LIMIT 0').all();
          if (!this.meta('initialized')) throw new Error('profile_library_not_initialized');
          // Adopt only the original GUIDs. Never match by mutable name or code.
          const installed = new Map(this.entries(true).map((entry) => [entry.profileId, entry.record]));
          for (const template of adoptedProfilesV1) {
            const id = template.profile.profileId;
            const record = installed.get(id);
            if (
              record?.metadata.origin === 'vendor' &&
              record.metadata.vendorVersion === 1 &&
              record.metadata.baseline
            ) {
              const base = record.metadata.baseline;
              const fingerprint = hash(
                Object.fromEntries(Object.entries(base).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
              );
              if (fingerprint === damagedV1[id])
                this.put({
                  ...record,
                  revision: record.revision + 1,
                  metadata: { ...record.metadata, baseline: template.profile },
                });
            }
            if (
              !record ||
              record.metadata.origin !== 'user' ||
              !this.vendors.some((v) => v.profile.profileId === id)
            )
              continue;
            this.put({
              ...record,
              revision: record.revision + 1,
              metadata: {
                ...record.metadata,
                origin: 'vendor',
                vendorVersion: template.version,
                baseline: template.profile,
              },
            });
          }
          return;
        }
        this.db
          .exec(`CREATE TABLE unified_profiles(profile_id TEXT PRIMARY KEY,record_json TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0));
        CREATE TABLE profile_aliases(alias TEXT PRIMARY KEY,profile_id TEXT NOT NULL);
        CREATE TABLE profile_overrides(profile_id TEXT NOT NULL,project_id TEXT NOT NULL,patch_json TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),PRIMARY KEY(profile_id,project_id));
        CREATE TABLE profile_library_meta(key TEXT PRIMARY KEY,value_json TEXT NOT NULL);`);
        for (const row of this.db.prepare('SELECT * FROM delegation_profiles ORDER BY profile_id').all() as {
          profile_id: string;
          profile_json: string;
          revision: number;
        }[]) {
          const id = randomUUID();
          this.db.prepare('INSERT INTO profile_aliases VALUES (?,?)').run(row.profile_id, id);
          try {
            const parsed = JSON.parse(row.profile_json),
              profile = profileImportSchema.parse(parsed.profile),
              settings = profileSettingsSchema.parse(parsed.settings);
            if (
              profile.profileId !== row.profile_id ||
              parsed.revision !== row.revision ||
              !Number.isInteger(row.revision) ||
              row.revision < 1
            )
              throw new Error('mismatch');
            this.put({
              profile: { ...profile, schemaVersion: 2, profileId: id, code: row.profile_id },
              settings,
              revision: row.revision,
              metadata: freshMetadata(),
            });
          } catch {
            // Preserve malformed data byte-for-byte; never turn it into a runnable default.
            this.db
              .prepare('INSERT INTO unified_profiles VALUES (?,?,?)')
              .run(id, row.profile_json, Math.max(1, row.revision));
          }
        }
        this.db.prepare('INSERT INTO profile_aliases VALUES (?,?)').run('RESEARCH', RESEARCH_ID);
        const hasLegacy =
          global !== null &&
          (global.fallbackEnabled ||
            global.profiles.RESEARCH.selection !== null ||
            projects.size > 0 ||
            (this.db.prepare('SELECT COUNT(*) n FROM research_tasks').get() as { n: number }).n > 0);
        for (const vendor of this.vendors) {
          let record: UnifiedRecord = {
            profile: clone(vendor.profile),
            settings: standardSettings(vendor.profile.profileId),
            revision: 1,
            metadata: {
              ...freshMetadata(),
              origin: 'vendor',
              vendorVersion: vendor.version,
              baseline: clone(vendor.profile),
            },
          };
          if (vendor.profile.profileId === RESEARCH_ID && hasLegacy && global) {
            const p = global.profiles.RESEARCH;
            record.profile = this.fromLegacy(p, RESEARCH_ID, record.profile);
            record.settings = {
              enabled:
                p.enabled ||
                [...projects.values()].some((project) => project?.enabled && project.profiles.RESEARCH.enabled),
              projects: { mode: 'all', ids: [] },
              consentMode: p.consentMode ?? 'PREAUTHORIZED',
            };
            record.metadata = {
              ...record.metadata,
              vendorVersion: null,
              baseline: null,
              legacyCommon: {
                enabled: p.enabled,
                accessMode: p.accessMode,
                legacyRouting: true,
                omitted: optionalCommon.filter((field) => p[field] === undefined),
              },
            };
          }
          if (vendor.profile.profileId === RESEARCH_ID && global && !record.metadata.legacyCommon) {
            const p = global.profiles.RESEARCH;
            record.metadata.legacyCommon = {
              enabled: p.enabled,
              accessMode: p.accessMode,
              legacyRouting: false,
              omitted: optionalCommon.filter((field) => p[field] === undefined),
            };
          }
          this.put(record);
        }
        if (global) {
          const { profiles, ...access } = global;
          this.setMeta('global-access', access);
        } else this.setMeta('global-access-invalid', true);
        for (const [projectId, project] of projects)
          if (project) this.writeOverride(RESEARCH_ID, projectId, this.legacyPatch(project.profiles.RESEARCH));
        this.setMeta('initialized', { version: 5, seeded: this.vendors.map((v) => v.profile.profileId) });
        this.db.pragma('user_version=5');
      })
      .immediate();
  }
  private fromLegacy(p: ProjectConfig['profiles']['RESEARCH'], id: string, base: Definition): Definition {
    return definitionSchema.parse({
      ...base,
      profileId: id,
      selection: p.selection,
      maxConcurrentWorkers: p.maxConcurrentWorkers ?? 1,
      ...Object.fromEntries(
        ['description', 'managerInstructions', 'workerInstructions', 'expectedOutput']
          .filter((key) => (p as any)[key] !== undefined)
          .map((key) => [key, (p as any)[key]]),
      ),
    });
  }
  private legacyPatch(p: ProjectConfig['profiles']['RESEARCH']): ProfileOverride {
    const { profileId, ...patch } = p;
    return overrideSchema.parse(patch);
  }
  resolve(id: string): string {
    const row = this.db.prepare('SELECT profile_id FROM profile_aliases WHERE alias=?').get(id) as
      | { profile_id: string }
      | undefined;
    return row?.profile_id ?? id.toLowerCase();
  }
  private once: Entry[] | null = null;
  /** Reads the saved profiles once for a calculation over many projects. `work` must be synchronous and only read. */
  readOnce<T>(work: () => T): T {
    if (this.once) return work();
    this.once = this.entries(true);
    try {
      return work();
    } finally {
      this.once = null;
    }
  }
  entries(includeDeleted = false): Entry[] {
    if (this.once) return this.once.filter(({ record }) => includeDeleted || !record?.metadata.deleted);
    return (
      this.db.prepare('SELECT * FROM unified_profiles ORDER BY profile_id').all() as Stored[]
    ).flatMap<Entry>((row) => {
      try {
        const record = unifiedRecordSchema.parse(JSON.parse(row.record_json));
        if (record.profile.profileId !== row.profile_id || record.revision !== row.revision)
          throw new Error('mismatch');
        return record.metadata.deleted && !includeDeleted
          ? []
          : [{ profileId: row.profile_id, revision: row.revision, valid: true as const, record }];
      } catch {
        return [{ profileId: row.profile_id, revision: row.revision, valid: false as const, record: null }];
      }
    });
  }
  get(id: string, includeDeleted = false): UnifiedRecord {
    const entry = this.entries(true).find((row) => row.profileId === this.resolve(id));
    if (!entry) throw new CatalogueError('profile_not_available');
    if (!entry.valid)
      throw new CatalogueError('invalid_profile', 'Stored profile is invalid; raw evidence retained.');
    if (entry.record.metadata.deleted && !includeDeleted) throw new CatalogueError('profile_deleted');
    return clone(entry.record);
  }
  private parse(value: unknown, id?: string): Definition {
    try {
      if (value && typeof value === 'object' && (value as any).schemaVersion === 1) {
        const old = profileImportSchema.parse(value);
        return definitionSchema.parse({
          ...old,
          schemaVersion: 2,
          profileId: id ?? randomUUID(),
          code: old.profileId,
        });
      }
      return definitionSchema.parse(value);
    } catch (error) {
      throw new CatalogueError('invalid_profile', error instanceof Error ? error.message : 'Invalid definition');
    }
  }
  create(value: unknown) {
    const old =
      value && typeof value === 'object' && (value as any).schemaVersion === 1
        ? profileImportSchema.safeParse(value)
        : null;
    const profile = this.parse({
      ...(value as object),
      profileId: (value as any)?.schemaVersion === 1 ? (value as any).profileId : randomUUID(),
    });
    return this.db
      .transaction(() => {
        if (old?.success && this.db.prepare('SELECT 1 FROM profile_aliases WHERE alias=?').get(old.data.profileId))
          throw new CatalogueError('profile_id_conflict');
        const record = this.put({ profile, settings: freshSettings(), revision: 1, metadata: freshMetadata() });
        if (old?.success)
          this.db.prepare('INSERT INTO profile_aliases VALUES (?,?)').run(old.data.profileId, profile.profileId);
        return record;
      })
      .immediate();
  }
  checkText: (profile: Definition) => void = () => {};
  private checkBase(profile: Definition) {
    this.checkText(profile);
    for (const { patch } of this.overrides(profile.profileId))
      this.checkText({ ...profile, ...patch, workerInstructions: workerText(profile.workerInstructions, patch) });
  }
  async update(
    id: string,
    revision: number,
    value: unknown,
    settingsValue: unknown,
    validate: Validation,
    {
      imported = false,
      assignments = [],
      fallback,
    }: { imported?: boolean; assignments?: AssignmentChange[]; fallback?: Definition['selection'] } = {},
  ) {
    const current = this.get(id);
    if (current.revision !== revision) throw new CatalogueError('revision_conflict');
    if (
      (value as any)?.schemaVersion === 1 &&
      this.resolve((value as any).profileId) !== current.profile.profileId
    )
      throw new CatalogueError('invalid_profile', 'Profile identity is immutable.');
    const profile = this.parse(value, current.profile.profileId);
    if (profile.profileId !== current.profile.profileId)
      throw new CatalogueError('invalid_profile', 'Profile GUID is immutable.');
    const settings = profileSettingsSchema.safeParse(settingsValue);
    if (!settings.success) throw new CatalogueError('invalid_profile', 'Invalid local activation settings.');
    const metadata = clone(current.metadata);
    if (metadata.legacyCommon) {
      metadata.legacyCommon.omitted = [];
      if (
        !equalValue(current.settings.projects, settings.data.projects) ||
        current.settings.enabled !== settings.data.enabled
      )
        metadata.legacyCommon.legacyRouting = false;
      if (!current.settings.enabled && settings.data.enabled) metadata.legacyCommon.enabled = true;
    }
    const next = { ...current, profile, settings: settings.data, metadata, revision: revision + 1 };
    this.checkBase(profile);
    if (next.settings.enabled) await validate(next);
    return this.db
      .transaction(() => {
        if (this.get(id).revision !== revision) throw new CatalogueError('revision_conflict');
        const stored = new Map(this.overrides(id).map((row) => [row.projectId, row]));
        if (assignments.some((change) => (stored.get(change.projectId)?.revision ?? 0) !== change.revision))
          throw new CatalogueError('revision_conflict');
        if (current.settings.projects.mode === 'selected' && next.settings.projects.mode === 'all') {
          const patches = this.overrides(id);
          for (const project of current.settings.projects.ids) {
            const patch = patches.find((p) => p.projectId === project)?.patch ?? {};
            if (!patch.assignment && patch.enabled !== false)
              this.writeOverride(current.profile.profileId, project, { ...patch, assignment: 'on' });
          }
        }
        for (const { projectId, assignment } of assignments) {
          const old = this.overrides(id).find((row) => row.projectId === projectId)?.patch ?? {},
            patch: ProfileOverride = { ...old, assignment };
          if (
            assignment === 'inherit' &&
            !next.settings.projects.ids.includes(projectId) &&
            patch.enabled !== false
          )
            delete patch.assignment;
          this.trackResearch(current.profile.profileId, projectId, old, patch);
          this.writeOverride(current.profile.profileId, projectId, patch);
        }
        // A project may allow launches on its own. That was granted to the previous text, not to the imported one.
        if (imported)
          for (const { projectId, patch } of this.overrides(id))
            if (patch.consentMode === 'PREAUTHORIZED') {
              const { consentMode: _, ...rest } = patch;
              this.writeOverride(current.profile.profileId, projectId, rest);
            }
        if (fallback !== undefined) this.setMeta('fallback-model:' + current.profile.profileId, fallback);
        return this.put(next);
      })
      .immediate();
  }
  cloneProfile(id: string, revision: number) {
    return this.db
      .transaction(() => {
        const source = this.get(id);
        if (source.revision !== revision) throw new CatalogueError('revision_conflict');
        const profileId = randomUUID(),
          fallback = this.fallbackModel(id);
        if (fallback) this.setMeta('fallback-model:' + profileId, fallback);
        return this.put({
          profile: {
            ...source.profile,
            profileId,
            code: '',
            name: `Copy: ${source.profile.name}`.slice(0, 80),
          },
          // The text is the same, so a launch that needed permission still does.
          settings: { ...freshSettings(), consentMode: source.settings.consentMode },
          revision: 1,
          metadata: {
            ...freshMetadata(),
            cloneSource: {
              profileId: source.profile.profileId,
              version: source.metadata.vendorVersion,
              revision: source.revision,
            },
          },
        });
      })
      .immediate();
  }
  deleteProfile(id: string, revision: number) {
    return this.db
      .transaction(() => {
        const current = this.get(id);
        if (current.revision !== revision) throw new CatalogueError('revision_conflict');
        return this.put({
          ...current,
          revision: revision + 1,
          settings: { ...current.settings, enabled: false },
          metadata: { ...current.metadata, deleted: true },
        });
      })
      .immediate();
  }
  restore(id: string, expectedRevision: number) {
    return this.db
      .transaction(() => {
        const vendor = this.vendors.find((v) => v.profile.profileId === id);
        if (!vendor) throw new CatalogueError('profile_not_available');
        const entry = this.entries(true).find((row) => row.profileId === id);
        if (
          (entry && (!entry.valid || !entry.record.metadata.deleted || entry.revision !== expectedRevision)) ||
          (!entry && expectedRevision !== 0)
        )
          throw new CatalogueError('revision_conflict');
        const previousOverrides = this.overrides(id);
        if (previousOverrides.length)
          this.setMeta(`restored-overrides:${id}:${expectedRevision}`, previousOverrides);
        this.db.prepare('DELETE FROM profile_overrides WHERE profile_id=?').run(id);
        this.db.prepare('DELETE FROM profile_library_meta WHERE key=?').run('fallback-model:' + id);
        return this.put({
          profile: clone(vendor.profile),
          settings: standardSettings(vendor.profile.profileId),
          revision: expectedRevision + 1,
          metadata: {
            ...freshMetadata(),
            origin: 'vendor',
            vendorVersion: vendor.version,
            baseline: clone(vendor.profile),
          },
        });
      })
      .immediate();
  }
  /** Kept beside the profile: it is a local setting, and older versions can still read the profile. */
  fallbackModel(id: string): Definition['selection'] {
    return catalogueSelectionSchema.nullable().catch(null).parse(this.meta('fallback-model:' + this.resolve(id)));
  }
  export(id: string) {
    return this.get(id).profile;
  }
  private parseImport(jsonText: string) {
    if (Buffer.byteLength(jsonText, 'utf8') > 65536)
      throw new CatalogueError('invalid_profile', 'Import exceeds 65536 UTF-8 bytes.');
    let value: unknown;
    try {
      value = JSON.parse(jsonText);
    } catch {
      throw new CatalogueError('invalid_profile', 'Import must be one JSON object.');
    }
    const alias = (value as any)?.schemaVersion === 1 ? (value as any)?.profileId : null;
    const binding = alias
      ? (this.db.prepare('SELECT profile_id FROM profile_aliases WHERE alias=?').get(alias) as
          | { profile_id: string }
          | undefined)
      : undefined;
    return { profile: this.parse(value, binding?.profile_id), alias };
  }
  importPreview(jsonText: string) {
    const parsed = this.parseImport(jsonText);
    let existing: UnifiedRecord | null = null;
    try {
      existing = this.get(parsed.alias ?? parsed.profile.profileId, true);
    } catch (error) {
      if (!(error instanceof CatalogueError) || error.code !== 'profile_not_available') throw error;
    }
    return { profile: parsed.profile, existing };
  }
  async import(
    jsonText: string,
    mode: 'create' | 'copy' | 'update' = 'create',
    expectedRevision?: number,
    validate: Validation = async () => {},
  ) {
    const { profile, alias } = this.parseImport(jsonText);
    const id = this.resolve(alias ?? profile.profileId);
    if (mode === 'update') {
      if (expectedRevision === undefined) throw new CatalogueError('revision_conflict');
      const existing = this.get(id);
      return this.update(
        id,
        expectedRevision,
        { ...profile, profileId: existing.profile.profileId },
        { ...existing.settings, consentMode: 'EXPLICIT_REQUIRED' },
        validate,
        { imported: true },
      );
    }
    return this.db
      .transaction(() => {
        const existing = this.entries(true).some((row) => row.profileId === id);
        if (mode === 'create' && existing) throw new CatalogueError('profile_id_conflict');
        if (mode === 'create' && this.vendors.some((v) => v.profile.profileId === profile.profileId))
          throw new CatalogueError(
            'profile_id_conflict',
            'Use Add/Restore standard profile for a supplier identity.',
          );
        const actualId = mode === 'copy' || alias ? randomUUID() : profile.profileId;
        const record = this.put({
          profile: { ...profile, profileId: actualId },
          settings: importedSettings(),
          revision: 1,
          metadata: freshMetadata(),
        });
        if (alias && mode === 'create')
          this.db.prepare('INSERT INTO profile_aliases VALUES (?,?)').run(alias, actualId);
        return record;
      })
      .immediate();
  }
  overrides(id: string) {
    return (
      this.db
        .prepare('SELECT * FROM profile_overrides WHERE profile_id=? ORDER BY project_id')
        .all(this.resolve(id)) as { project_id: string; patch_json: string; revision: number }[]
    ).map((row) => ({
      projectId: row.project_id,
      patch: overrideSchema.parse(JSON.parse(row.patch_json)),
      revision: row.revision,
    }));
  }
  /** Remembers which Research fields the project itself set, apart from the older configuration. */
  private trackResearch(id: string, projectId: string, old: ProfileOverride, patch: ProfileOverride) {
    if (id !== RESEARCH_ID) return;
    const key = 'research-fields:' + projectId;
    const fields = new Set<string>(this.meta(key) ?? []);
    for (const k of Object.keys({ ...old, ...patch }) as (keyof ProfileOverride)[])
      if (!equalValue(old[k], patch[k])) fields.add(k);
    this.setMeta(key, [...fields]);
  }
  private writeOverride(id: string, projectId: string, patch: ProfileOverride) {
    this.db
      .prepare(
        'INSERT INTO profile_overrides VALUES (?,?,?,1) ON CONFLICT(profile_id,project_id) DO UPDATE SET patch_json=excluded.patch_json,revision=profile_overrides.revision+1',
      )
      .run(id, projectId, JSON.stringify(overrideSchema.parse(patch)));
  }
  async saveOverride(
    id: string,
    projectId: string,
    expectedRevision: number,
    value: unknown,
    validate: Validation,
  ) {
    const record = this.get(id),
      patch = overrideSchema.parse(value),
      prior = this.overrides(id).find((row) => row.projectId === projectId);
    if ((prior?.revision ?? 0) !== expectedRevision) throw new CatalogueError('revision_conflict');
    const effective = {
      ...record,
      profile: { ...record.profile, ...patch },
      settings: { ...record.settings, enabled: record.settings.enabled && patch.enabled !== false },
    };
    this.checkText({
      ...effective.profile,
      workerInstructions: workerText(record.profile.workerInstructions, patch),
    });
    if (effective.settings.enabled) await validate(effective);
    return this.db
      .transaction(() => {
        if (
          this.get(id).revision !== record.revision ||
          (this.overrides(id).find((row) => row.projectId === projectId)?.revision ?? 0) !== expectedRevision
        )
          throw new CatalogueError('revision_conflict');
        this.writeOverride(record.profile.profileId, projectId, patch);
        return this.overrides(id).find((row) => row.projectId === projectId)!;
      })
      .immediate();
  }
  projectAccess(projectId: string) {
    const saved = this.meta('router-access:' + projectId);
    return saved === null ? null : accessRuleSchema.parse(saved);
  }
  /** null returns the project to its older personal configuration, or to the common rule without one. */
  writeProjectRule(projectId: string, rule: AccessRule | null) {
    this.setMeta('router-access:' + projectId, rule);
  }
  projectPolicy(projectId: string) {
    return policySchema.parse(
      this.meta('router-project:' + projectId) ?? { enabled: true, mode: 'inherit', revision: 0 },
    );
  }
  projectView(projectId: string, entries = this.entries()) {
    const policy = this.projectPolicy(projectId);
    const patches = this.db
      .prepare('SELECT * FROM profile_overrides WHERE project_id=? ORDER BY profile_id')
      .all(projectId) as { profile_id: string; patch_json: string; revision: number }[];
    const index = new Map(patches.map((p) => [p.profile_id, p]));
    const rows = entries.flatMap(({ record }) => {
      if (!record) return [];
      const own = index.get(record.profile.profileId);
      return [
        {
          profile: record.profile,
          enabled: record.settings.enabled,
          all: record.settings.projects.mode === 'all',
          selected: record.settings.projects.ids.includes(projectId),
          patch: overrideSchema.parse(own ? JSON.parse(own.patch_json) : {}),
        },
      ];
    });
    const token = hash({
      projectId,
      policy,
      access: this.projectAccess(projectId),
      entries: entries.map((e) => [e.profileId, e.revision, e.valid]),
      patches,
    });
    return { projectId, token, policy, rows };
  }
  // A dormant personal Research configuration must not leak into common routing.
  managedResearch(projectId: string) {
    const patch = this.overrides(RESEARCH_ID).find((row) => row.projectId === projectId)?.patch ?? {};
    const keys = new Set<string>(this.meta('research-fields:' + projectId) ?? []);
    return overrideSchema.parse(Object.fromEntries(Object.entries(patch).filter(([key]) => keys.has(key))));
  }
  async saveProjectView(
    value: unknown,
    validate: (selection: NonNullable<Definition['selection']>) => Promise<void>,
    commit?: () => void,
  ) {
    const input = projectSaveSchema.parse(value),
      before = this.projectView(input.projectId);
    const changes = new Map(input.rows.map((r) => [r.id, r.patch]));
    if (
      input.token !== before.token ||
      changes.size !== input.rows.length ||
      input.rows.length !== before.rows.length
    )
      throw new CatalogueError('revision_conflict');
    const writes = new Map<string, ProfileOverride>();
    for (const row of before.rows) {
      const id = row.profile.profileId,
        patch = changes.get(id);
      if (!patch) throw new CatalogueError('revision_conflict');
      if (
        patch.enabled !== row.patch.enabled ||
        patch.accessMode !== row.patch.accessMode ||
        patch.description !== row.patch.description
      )
        throw new CatalogueError('invalid_profile');
      if (patch.assignment === 'inherit' && !row.selected && patch.enabled !== false) delete patch.assignment;
      const changed = !equalValue(patch, row.patch);
      const activating =
        input.policy.enabled &&
        row.enabled &&
        assigned(input.policy.mode, { ...row, patch }) &&
        (!before.policy.enabled || !assigned(before.policy.mode, row) || changed);
      const selection =
        patch.selection === undefined || (id === RESEARCH_ID && patch.selection === null)
          ? row.profile.selection
          : patch.selection;
      if (activating || changed)
        this.checkText({
          ...row.profile,
          ...patch,
          workerInstructions: workerText(row.profile.workerInstructions, patch),
        });
      if (activating && !selection) throw new CatalogueError('model_not_configured', row.profile.name);
      if (selection && (activating || !equalValue(patch.selection, row.patch.selection)))
        await validate(selection);
      if (changed) writes.set(id, patch);
    }
    return this.db
      .transaction(() => {
        if (this.projectView(input.projectId).token !== input.token) throw new CatalogueError('revision_conflict');
        for (const [id, patch] of writes) {
          this.trackResearch(id, input.projectId, before.rows.find((r) => r.profile.profileId === id)!.patch, patch);
          this.writeOverride(id, input.projectId, patch);
        }
        this.setMeta('router-project:' + input.projectId, {
          ...input.policy,
          revision: before.policy.revision + 1,
        });
        commit?.();
        return this.projectView(input.projectId);
      })
      .immediate();
  }
  effective(id: string, projectId: string) {
    const record = this.get(id),
      own = this.overrides(id).find((row) => row.projectId === projectId);
    const patch = own?.patch ?? {},
      policy = this.projectPolicy(projectId);
    const { assignment, workerAppend, ...fields } = patch;
    const profile = {
      ...record.profile,
      ...fields,
      workerInstructions: workerText(record.profile.workerInstructions, patch),
    };
    if (record.profile.profileId === RESEARCH_ID && patch.selection === null)
      profile.selection = record.profile.selection;
    const connected = assigned(policy.mode, {
      patch,
      selected: record.settings.projects.ids.includes(projectId),
      all: record.settings.projects.mode === 'all',
    });
    return {
      ...record,
      profile,
      connected,
      policy,
      settings: {
        ...record.settings,
        enabled: record.settings.enabled && policy.enabled && connected,
        consentMode: patch.consentMode ?? record.settings.consentMode,
      },
      overrideRevision: own?.revision ?? 0,
    };
  }
  private legacyResearch(record: UnifiedRecord): ProjectConfig['profiles']['RESEARCH'] {
    const common = record.metadata.legacyCommon;
    const profile: any = {
      ...record.profile,
      profileId: 'RESEARCH',
      enabled: record.settings.enabled && (common?.enabled ?? true),
      accessMode: common?.accessMode ?? 'INDEPENDENT',
      consentMode: record.settings.consentMode,
    };
    delete profile.waitSeconds;
    delete profile.schemaVersion;
    delete profile.code;
    delete profile.name;
    for (const key of common?.omitted ?? []) delete profile[key];
    return profile;
  }
  globalConfig(fallback: GlobalConfig | null): GlobalConfig | null {
    if (this.meta('global-access-invalid')) return null;
    const access = this.meta('global-access') ?? fallback ?? emptyGlobalConfig();
    let research: ProjectConfig['profiles']['RESEARCH'];
    try {
      research = this.legacyResearch(this.get(RESEARCH_ID));
    } catch {
      research = { ...emptyProjectConfig('global').profiles.RESEARCH, enabled: false };
    }
    return globalConfigSchema.parse({
      ...access,
      profiles: { ...emptyGlobalConfig().profiles, RESEARCH: research },
    });
  }
  projectConfig(source: ProjectConfig): ProjectConfig {
    const own = this.overrides(RESEARCH_ID).find((row) => row.projectId === source.projectId);
    const { assignment, workerAppend, waitSeconds, ...legacy } = own?.patch ?? {};
    const research = { ...emptyProjectConfig(source.projectId).profiles.RESEARCH, ...legacy };
    return projectConfigSchema.parse({ ...source, profiles: { ...source.profiles, RESEARCH: research } });
  }
  writeGlobalAccess({ profiles, ...access }: GlobalConfig) {
    this.setMeta('global-access', access);
  }
  writeProjectAccess(input: ProjectConfig) {
    this.db
      .prepare(
        'INSERT INTO project_configurations VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET config_json=excluded.config_json',
      )
      .run(input.projectId, JSON.stringify(input));
  }
  saveGlobal(input: GlobalConfig) {
    return this.db
      .transaction(() => {
        const record = this.get(RESEARCH_ID, true),
          p = input.profiles.RESEARCH,
          { profiles, ...access } = input;
        const previousAccess = this.meta('global-access');
        this.setMeta('global-access', access);
        this.setMeta('global-access-invalid', false);
        if (record.metadata.deleted) return;
        const enablingCommon =
          input.fallbackEnabled &&
          p.enabled &&
          (!previousAccess?.fallbackEnabled ||
            !record.settings.enabled ||
            record.metadata.legacyCommon?.enabled === false);
        this.put({
          ...record,
          profile: this.fromLegacy(p, RESEARCH_ID, record.profile),
          settings: {
            ...record.settings,
            enabled: record.settings.enabled || (input.fallbackEnabled && p.enabled),
            projects: enablingCommon ? { mode: 'all', ids: [] } : record.settings.projects,
            consentMode: p.consentMode ?? 'PREAUTHORIZED',
          },
          revision: record.revision + 1,
          metadata: {
            ...record.metadata,
            legacyCommon: {
              enabled: p.enabled,
              accessMode: p.accessMode,
              legacyRouting: true,
              omitted: optionalCommon.filter((key) => p[key] === undefined),
            },
          },
        });
      })
      .immediate();
  }
  saveProject(input: ProjectConfig) {
    this.db
      .transaction(() => {
        const record = this.get(RESEARCH_ID, true);
        const previous = this.overrides(RESEARCH_ID).find((r) => r.projectId === input.projectId)?.patch;
        const legacy = this.legacyPatch(input.profiles.RESEARCH);
        const preserved = {
          assignment: previous?.assignment,
          waitSeconds: previous?.waitSeconds,
          workerAppend: legacy.workerInstructions === undefined ? previous?.workerAppend : undefined,
        };
        this.writeOverride(RESEARCH_ID, input.projectId, { ...legacy, ...preserved });
        this.setMeta('research-fields:' + input.projectId, Object.keys(preserved));
        if (!record.metadata.deleted && input.enabled && input.profiles.RESEARCH.enabled)
          this.put({
            ...record,
            settings: {
              ...record.settings,
              enabled: true,
              projects:
                record.settings.projects.mode === 'all'
                  ? record.settings.projects
                  : { mode: 'selected', ids: [...new Set([...record.settings.projects.ids, input.projectId])] },
            },
            metadata: {
              ...record.metadata,
              legacyCommon: record.metadata.legacyCommon
                ? { ...record.metadata.legacyCommon, legacyRouting: true }
                : null,
            },
            revision: record.revision + 1,
          });
        this.db
          .prepare(
            'INSERT INTO project_configurations VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET config_json=excluded.config_json',
          )
          .run(input.projectId, JSON.stringify(input));
      })
      .immediate();
  }
  removeProject(projectId: string) {
    this.db
      .transaction(() => {
        this.db.prepare('DELETE FROM project_configurations WHERE project_id=?').run(projectId);
        const patch = this.managedResearch(projectId);
        if (Object.keys(patch).length) this.writeOverride(RESEARCH_ID, projectId, patch);
        else
          this.db
            .prepare('DELETE FROM profile_overrides WHERE profile_id=? AND project_id=?')
            .run(RESEARCH_ID, projectId);
      })
      .immediate();
  }
  availableVendors() {
    const records = new Map(this.entries(true).map((row) => [row.profileId, row]));
    return this.vendors.map((v) => {
      const current = records.get(v.profile.profileId),
        record = current?.record;
      return {
        profileId: v.profile.profileId,
        name: v.profile.name,
        version: v.version,
        installed: !!record && !record.metadata.deleted,
        deleted: record?.metadata.deleted ?? false,
        revision: current?.revision ?? 0,
        updateAvailable: !!record && hasTemplateUpdate(record, v),
      };
    });
  }
  vendorPreview(id: string) {
    const current = this.get(id),
      vendor = this.vendors.find((v) => v.profile.profileId === current.profile.profileId);
    if (current.metadata.origin !== 'vendor' || !vendor) throw new CatalogueError('vendor_update_unavailable');
    if (current.metadata.vendorVersion !== null && vendor.version < current.metadata.vendorVersion)
      throw new CatalogueError('vendor_update_unavailable', 'The installed supplier version is newer.');
    if (
      current.metadata.vendorVersion === vendor.version &&
      current.metadata.baseline &&
      !equalValue(current.metadata.baseline, vendor.profile)
    )
      throw new CatalogueError('vendor_version_conflict', 'Supplier content changed without a version increment.');
    return {
      profileId: current.profile.profileId,
      revision: current.revision,
      version: vendor.version,
      token: hash({ revision: current.revision, vendor }),
      whatsNew: vendor.whatsNew ?? [],
      changes: templateChanges(current, vendor),
    };
  }
  private prepareUpdate(id: string, revision: number, token: string, selected: EditableField[]) {
    const preview = this.vendorPreview(id);
    if (preview.revision !== revision || preview.token !== token)
      throw new CatalogueError('revision_conflict', 'Update preview is stale.');
    if (new Set(selected).size !== selected.length || selected.some((field) => !templateFields.includes(field)))
      throw new CatalogueError('invalid_profile');
    const current = this.get(id),
      vendor = this.vendors.find((v) => v.profile.profileId === current.profile.profileId)!;
    const profile = definitionSchema.parse({
      ...current.profile,
      ...Object.fromEntries(selected.map((field) => [field, vendor.profile[field]])),
    });
    const metadata = {
      ...current.metadata,
      baseline: clone(vendor.profile),
      vendorVersion: vendor.version,
      skippedVersion: null,
    };
    if (metadata.legacyCommon)
      metadata.legacyCommon = {
        ...metadata.legacyCommon,
        omitted: metadata.legacyCommon.omitted.filter((field) => !selected.includes(field as EditableField)),
      };
    return { ...current, profile, metadata, revision: revision + 1 };
  }
  async applyVendor(id: string, revision: number, token: string, selected: EditableField[], validate: Validation) {
    const next = this.prepareUpdate(id, revision, token, selected);
    if (selected.length) this.checkBase(next.profile);
    if (next.settings.enabled && selected.length) await validate(next);
    return this.db.transaction(() => this.put(this.prepareUpdate(id, revision, token, selected))).immediate();
  }
  async updateAll(requests: { profileId: string; revision: number; version: number }[], validate: Validation) {
    const available = this.availableVendors().filter((v) => v.updateAvailable);
    if (
      !requests.length ||
      requests.length !== available.length ||
      new Set(requests.map((r) => r.profileId)).size !== requests.length
    )
      throw new CatalogueError('revision_conflict');
    const plans = requests.map((r) => {
      if (
        !available.some((v) => v.profileId === r.profileId && v.version === r.version && v.revision === r.revision)
      )
        throw new CatalogueError('revision_conflict');
      const preview = this.vendorPreview(r.profileId);
      const fields = preview.changes.filter((c) => c.status === 'incoming').map((c) => c.field);
      const prepare = () => this.prepareUpdate(r.profileId, r.revision, preview.token, fields);
      return { prepare, changed: fields.length > 0 };
    });
    for (const plan of plans) {
      const next = plan.prepare();
      if (plan.changed) this.checkBase(next.profile);
      if (next.settings.enabled && plan.changed) await validate(next);
    }
    return this.db
      .transaction(() => {
        for (const plan of plans) this.put(plan.prepare());
        return { accepted: plans.length, changed: plans.filter((p) => p.changed).length };
      })
      .immediate();
  }
  skipVendor(id: string, revision: number, token: string) {
    return this.db
      .transaction(() => {
        const preview = this.vendorPreview(id);
        if (preview.revision !== revision || preview.token !== token)
          throw new CatalogueError('revision_conflict');
        const current = this.get(id);
        return this.put({
          ...current,
          revision: revision + 1,
          metadata: { ...current.metadata, skippedVersion: preview.version },
        });
      })
      .immediate();
  }
}
