import { z } from 'zod';
import type { BbPluginApi, PluginAgentToolContext } from '@get-bb/plugin-sdk';

const text = (max: number, min = 0) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => v.length <= max, 'UTF-16 length exceeded');
export const legacyProfileIdSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
export const profileIdSchema = z.union([
  legacyProfileIdSchema,
  z.uuid().transform((value) => value.toLowerCase()),
]);
export const catalogueSelectionSchema = z
  .object({
    providerId: text(512, 1),
    model: text(512, 1),
    reasoningLevel: text(128, 1),
    serviceTier: text(128, 1).optional(),
  })
  .strict();
export const profileImportSchema = z
  .object({
    schemaVersion: z.literal(1),
    profileId: z
      .string()
      .trim()
      .pipe(legacyProfileIdSchema)
      .refine((id) => id !== 'RESEARCH'),
    name: text(80, 1),
    description: text(240, 1),
    managerInstructions: text(2000).default(''),
    workerInstructions: text(2000, 1),
    expectedOutput: text(2000, 1),
    selection: catalogueSelectionSchema.nullable().default(null),
    maxConcurrentWorkers: z.number().int().min(1).max(2147483647).default(1),
  })
  .strict();
export const profileSettingsSchema = z
  .object({
    enabled: z.boolean(),
    projects: z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('all'), ids: z.array(text(100, 1)).max(0) }).strict(),
      z
        .object({
          mode: z.literal('selected'),
          ids: z
            .array(text(100, 1))
            .max(100)
            .refine((ids) => new Set(ids).size === ids.length),
        })
        .strict(),
    ]),
    consentMode: z.enum(['PREAUTHORIZED', 'EXPLICIT_REQUIRED']),
  })
  .strict();
export const profileRecordSchema = z
  .object({ profile: profileImportSchema, settings: profileSettingsSchema, revision: z.number().int().positive() })
  .strict();
export type ProfileRecord = z.infer<typeof profileRecordSchema>;
export const agentInputSchema = z
  .object({
    action: z.enum(['list', 'run', 'start', 'status', 'tasks', 'output']),
    cursor: text(2048, 1).optional(),
    taskId: text(128, 1).optional(),
    offset: z.number().int().min(0).max(999999).optional(),
    profileId: profileIdSchema.optional(),
    task: text(8000, 1).optional(),
    expectedOutput: text(1000, 1).optional(),
    scope: text(1000).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const required =
      v.action === 'list' || v.action === 'tasks'
        ? []
        : v.action === 'output'
          ? ['taskId', 'offset']
          : v.action === 'status'
            ? ['taskId']
            : ['profileId', 'task', 'expectedOutput'];
    const allowed = [
      'action',
      ...required,
      v.action === 'list' || v.action === 'tasks'
        ? 'cursor'
        : v.action === 'status' || v.action === 'output'
          ? ''
          : 'scope',
    ];
    for (const key of Object.keys(v))
      if (!allowed.includes(key))
        ctx.addIssue({ code: 'custom', path: [key], message: 'Unexpected field for ' + v.action });
    for (const key of required)
      if (v[key as keyof typeof v] === undefined)
        ctx.addIssue({ code: 'custom', path: [key], message: 'Required for ' + v.action });
  });
export type AgentInput = z.infer<typeof agentInputSchema>;
export const resultContracts = ['legacy-research-v1', 'text-v1', 'text-v2'] as const;
export type ResultContract = (typeof resultContracts)[number];
export const runResultSchema = z
  .object({
    status: z.enum(['completed', 'error']),
    profileId: legacyProfileIdSchema,
    workerThreadId: text(128, 1).nullable(),
    model: text(512, 1).nullable(),
    reasoning: text(128, 1).nullable(),
    modelEvidence: text(2000, 1).nullable(),
    output: z
      .string()
      .min(1)
      .max(6000)
      .refine((v) => v.length <= 6000, 'UTF-16 length exceeded')
      .nullable(),
    error: z
      .object({ code: text(100, 1), message: text(600, 1) })
      .strict()
      .nullable(),
    tokenUsage: z.unknown(),
    truncated: z.boolean(),
  })
  .strict()
  .superRefine((v, c) => {
    if (
      v.status === 'completed'
        ? !v.workerThreadId ||
          !v.model ||
          !v.reasoning ||
          !v.modelEvidence ||
          !v.output?.trim() ||
          v.error !== null
        : v.output !== null || !v.error
    )
      c.addIssue({ code: 'custom', message: 'Invalid result state' });
  });
export type RunResult = z.infer<typeof runResultSchema>;
export const guidRunResultSchema = runResultSchema.safeExtend({ profileId: z.uuid() });
export function textFailure(
  profileId: string,
  code: string,
  message: string,
  workerThreadId: string | null = null,
): RunResult {
  return {
    status: 'error',
    profileId,
    workerThreadId,
    model: null,
    reasoning: null,
    modelEvidence: null,
    output: null,
    error: { code, message: message.slice(0, 600) },
    tokenUsage: null,
    truncated: false,
  };
}
export function registerAgentTool(
  bb: Pick<BbPluginApi, 'agents'>,
  execute: (input: AgentInput, ctx: PluginAgentToolContext) => Promise<string>,
) {
  bb.agents.registerTool({
    name: 'delegate_agent',
    description:
      'Delegate an independent review, large truly parallel parts, or much reading with a short answer; do small or sequential work yourself. Call action list for profiles, their instructions and free slots before writing a task. Task: goal, exact paths to read, boundaries, acceptance check; do not retell the specification. Use run for short tasks, start with the same fields for long ones. On pending, BB delivers the result to this thread by itself: do not poll, sleep or wait; continue independent work or end the turn. Use status with taskId alone only if no completion notice came. Use tasks to recover IDs for previously started tasks, including research. For a truncated text result, use output with taskId and offset 0, then nextOffset until null. Never restart a pending task. No automatic retries or alternative spawn.',
    parameters: agentInputSchema,
    execute,
  });
}
