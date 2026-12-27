import type { PluginAgentToolContext } from '@get-bb/plugin-sdk';

// Native BB caller identity; root/project/environment are verified before reserve.
// This deliberately identifies a Manager thread, never a user prompt or tool call.
export function captureManagerScope(ctx: Pick<PluginAgentToolContext, 'threadId' | 'projectId'>) {
  if (!ctx.threadId || !ctx.projectId) throw new Error('manager_scope_unknown');
  return Object.freeze({ managerId: ctx.threadId, projectId: ctx.projectId, profile: 'RESEARCH' as const });
}
