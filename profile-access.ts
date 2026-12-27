import type { RoutingSettings, ProjectConfig, GlobalConfig } from './configuration.js';
import type { AccessRule } from './project-access.js';
export function customManagerAccess(
  input: {
    routing: RoutingSettings | null;
    own: ProjectConfig | null | undefined;
    global: GlobalConfig | null;
    policiesValid: boolean;
    /** Saved on the project page; replaces the older personal configuration's thread list. */
    rule?: AccessRule | null;
  },
  projectId: string,
  managerId: string,
) {
  const { routing, own, global, policiesValid, rule } = input;
  if (!routing || !policiesValid) return false;
  const personal = routing.projectIds.includes(projectId) ? own : undefined;
  if (personal !== undefined && !personal?.enabled) return false;
  if (routing.mode === 'normal') return true;
  const mode = rule?.mode ?? personal?.managerAccess ?? 'default';
  if (mode === 'default')
    return !!global && (global.allowAllRootManagers || global.allowedManagers.includes(managerId));
  return mode === 'all' || (rule?.ids ?? personal?.allowedManagers ?? []).includes(managerId);
}

import { effectiveResearch } from './configuration.js';
// Translate legacy eligibility and inheritance before merging the library override.
// Manager authorization is shared by every role in customManagerAccess.
export function inheritedResearch(
  project: ProjectConfig | null | undefined,
  global: GlobalConfig | null,
): ProjectConfig['profiles']['RESEARCH'] | null {
  if (project === null) return null;
  if (project !== undefined) return project.enabled ? effectiveResearch(project, global) : null;
  if (!global?.fallbackEnabled || !global.profiles.RESEARCH.selection) return null;
  return effectiveResearch({ ...global, projectId: 'global', enabled: true }, global);
}
