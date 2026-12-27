import { z } from 'zod';
import type { BbPluginApi, PluginThreadEventPayloads } from '@get-bb/plugin-sdk';
import type { Database } from './catalogue-storage.js';
import type { Selection } from './configuration.js';
import { fallbackReasons, type FallbackReason } from './fallback-text.js';

export const outageSchema = z
  .object({ reason: z.enum(fallbackReasons), until: z.number() })
  .strict();
export type Outage = z.infer<typeof outageSchema>;
type TurnFailure = PluginThreadEventPayloads['turn.failed'];
type Stored = Outage & { at: number };

const KEY = 'model-outages';
/** Without a known reset time the base model is tried again after this. */
export const RETRY_AFTER = 30 * 60_000;
const USAGE_TIMEOUT = 3000;
const DECISION_WAIT = 60_000;

export const sameModel = (a: Selection, b: Selection) => a.providerId === b.providerId && a.model === b.model;

/** Why the model itself could not work. Null means the task, the answer or the user ended the turn. */
export function failureReason({ errorInfo, rateLimits }: Pick<TurnFailure, 'errorInfo' | 'rateLimits'>): FallbackReason | null {
  const category = errorInfo?.category ?? 'unknown',
    blocked = rateLimits?.status === 'blocked';
  if (category === 'rate-limit' || (category === 'unknown' && blocked))
    return blocked && ['credits', 'spend-control'].includes(rateLimits.kind) ? 'credits' : 'limit';
  if (category === 'budget-exceeded' || category === 'billing') return 'credits';
  if (category === 'unauthorized') return 'login';
  return ['overloaded', 'connection-failed', 'stream-disconnected', 'internal'].includes(category) ? 'failure' : null;
}

/** Remembers which models cannot work and until when. The memory survives a plugin reload. */
export function createModelFallback(bb: BbPluginApi, db: Database) {
  function read(): Record<string, Stored> {
    try {
      const row = db.prepare('SELECT value_json FROM profile_library_meta WHERE key=?').get(KEY) as
        | { value_json: string }
        | undefined;
      const all = z.record(z.string(), outageSchema.extend({ at: z.number() })).parse(JSON.parse(row?.value_json ?? '{}'));
      return Object.fromEntries(Object.entries(all).filter(([, outage]) => outage.until > Date.now()));
    } catch {
      return {};
    }
  }
  function write(change: (all: Record<string, Stored>) => void) {
    db.transaction(() => {
      const all = read();
      change(all);
      db.prepare(
        'INSERT INTO profile_library_meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',
      ).run(KEY, JSON.stringify(all));
    }).immediate();
  }
  // A limit may belong to one model; money, sign-in and connection concern the whole provider.
  const modelKey = ({ providerId, model }: Pick<Selection, 'providerId' | 'model'>) => JSON.stringify([providerId, model]);
  const providerKey = ({ providerId }: Pick<Selection, 'providerId'>) => JSON.stringify([providerId]);

  /** The used-up windows that apply to the model. Null when BB cannot tell. */
  async function usage(selection: Selection, refresh: boolean, signal?: AbortSignal) {
    try {
      const timeout = AbortSignal.timeout(USAGE_TIMEOUT);
      const all = await bb.sdk.system.usageLimits({
        providerId: selection.providerId,
        ...(refresh ? { refresh } : {}),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const provider = all[selection.providerId];
      if (provider?.status !== 'ok') return null;
      const windows = provider.windows.filter(
        ({ cost, model }) =>
          !cost && (typeof model !== 'string' || selection.model.toLowerCase().includes(model.toLowerCase())),
      );
      if (!windows.length) return null;
      const resets = windows
        .filter(({ usedPercent }) => usedPercent >= 100)
        .map(({ resetsAt }) => (resetsAt === null ? NaN : Date.parse(resetsAt)))
        .map((time) => (Number.isNaN(time) ? Date.now() + RETRY_AFTER : time))
        .filter((time) => time > Date.now());
      return { until: resets.length ? Math.max(...resets) : null };
    } catch {
      return null;
    }
  }
  /** Null when nothing is known against the model. `launch` also asks for fresh limits to return to it early. */
  async function unavailable(selection: Selection, launch = false, signal?: AbortSignal): Promise<Outage | null> {
    const all = read(),
      known = all[providerKey(selection)] ?? all[modelKey(selection)];
    if (known) {
      const early = launch && known.reason === 'limit' && Date.now() - known.at >= RETRY_AFTER;
      const fresh = early ? await usage(selection, true, signal) : null;
      if (!fresh || fresh.until !== null) return { reason: known.reason, until: known.until };
      write((stored) => delete stored[modelKey(selection)]);
      return null;
    }
    const until = (await usage(selection, false, signal))?.until;
    return until ? { reason: 'limit', until } : null;
  }
  /** Why launches use the fallback model now. Null when the base model works or neither does. */
  async function replaced(base: Selection, spare: Selection) {
    if (sameModel(base, spare)) return null;
    const outage = await unavailable(base);
    return outage && !(await unavailable(spare)) ? outage : null;
  }
  /** BB repeats short failures itself. True while it is going to try this turn again or already did. */
  async function retried({ threadId, requestId }: TurnFailure) {
    const outputSchema = z
      .object({ requestId: z.string(), decision: z.object({ kind: z.string() }) })
      .nullable();
    for (const deadline = Date.now() + DECISION_WAIT; Date.now() < deadline; ) {
      try {
        const last = await bb.sdk.plugins.callRpc({
          pluginId: 'provider-retry',
          method: 'decision.get',
          input: { threadId },
          outputSchema,
        });
        if (last?.requestId === requestId) return last.decision.kind === 'retry';
      } catch {
        /* No answer is not a refusal to repeat: ask again until the deadline. */
      }
      await new Promise((resolve) => setTimeout(resolve, 1000).unref());
    }
    // Not every provider gets a decision, so the thread itself tells whether the failure is final.
    const thread = await bb.sdk.threads.get({ threadId });
    return thread.status !== 'error' || !!thread.failedTurn?.retryQueued;
  }
  /** The model the failed turn ran on. A follow-up may use another one than the task. Null when it is not proven. */
  async function failedModel({ threadId, requestId }: TurnFailure) {
    const task = db
      .prepare(
        'SELECT provider_id AS providerId FROM research_tasks WHERE worker_id=? AND provider_id IS NOT NULL AND model IS NOT NULL ORDER BY rowid DESC LIMIT 1',
      )
      .get(threadId) as Pick<Selection, 'providerId'> | undefined;
    if (!task || (await bb.sdk.threads.get({ threadId })).providerId !== task.providerId) return null;
    const requests = await bb.sdk.threads.events.list({
      threadId,
      types: ['client/turn/requested'],
      order: 'desc',
      limit: '100',
    });
    for (const request of requests)
      if (request.type === 'client/turn/requested' && request.data.requestId === requestId)
        return { providerId: task.providerId, model: request.data.execution.model };
    return null;
  }
  async function record(event: TurnFailure) {
    const reason = failureReason(event),
      model = reason && (await failedModel(event));
    if (!model || (reason === 'failure' && (await retried(event)))) return;
    const now = Date.now();
    const resets = (reason === 'limit' ? (event.rateLimits?.windows ?? []) : []).flatMap(({ status, resetsAtMs }) =>
      status === 'blocked' && resetsAtMs !== null && resetsAtMs > now ? [resetsAtMs] : [],
    );
    write((all) => {
      all[reason === 'limit' ? modelKey(model) : providerKey(model)] = {
        reason,
        until: resets.length ? Math.max(...resets) : now + RETRY_AFTER,
        at: now,
      };
    });
  }
  return { unavailable, replaced, record };
}
