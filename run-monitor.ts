import type { Database } from './catalogue-storage.js';
import type { BbPluginApi } from '@get-bb/plugin-sdk';
import { operationContract } from './catalogue-storage.js';
import { fallbackReasons, type UsedFallback } from './fallback-text.js';
/** BB accepts at most 200 thread IDs per list call. */
const LIST_LIMIT = 200;
export type LedgerRow = {
  completion_evidence_json: string | null;
  created_at: string;
  updated_at: string;
  task_id: string;
  manager_id: string;
  project_id: string | null;
  worker_id: string | null;
  worker_environment_id: string | null;
  provider_id: string | null;
  model: string | null;
  reasoning_level: string | null;
  service_tier: string | null;
  profile: string | null;
  execution_state: string;
  result_state: string;
  cached_result_json: string | null;
  diagnostic: string | null;
  result_contract: string | null;
  applied_config_json: string | null;
};
export function runName(row: Pick<LedgerRow, 'profile' | 'applied_config_json'>) {
  try {
    const value = JSON.parse(row.applied_config_json ?? '{}')?.profile?.name;
    if (typeof value === 'string') return value;
  } catch {
    /* Preserve malformed historical rows. */
  }
  return row.profile ?? 'Unknown';
}
/** Set when Router launched the fallback model: the base model it replaced and why. */
export function runFallback(row: Pick<LedgerRow, 'applied_config_json'>): UsedFallback | null {
  try {
    const { from, reason } = JSON.parse(row.applied_config_json ?? '{}').modelFallback;
    return typeof from.model === 'string' && fallbackReasons.includes(reason) ? { model: from.model, reason } : null;
  } catch {
    return null;
  }
}
export function wasIssued(row: Pick<LedgerRow, 'completion_evidence_json'>) {
  return row.completion_evidence_json?.includes('"issued":1') ?? false;
}
/** The oldest and damaged rows have no evidence of a turn. Until rc.2 only completed turns were recorded, without a status. */
export function turnOutcome(json: string | null): { status: string; seq: number; at: number } | null {
  try {
    const { outcome = 'completed', terminalSeq, updatedAt } = JSON.parse(json ?? '{}') as Record<string, unknown>;
    if (typeof outcome !== 'string' || typeof terminalSeq !== 'number' || typeof updatedAt !== 'number')
      return null;
    return { status: outcome, seq: terminalSeq, at: updatedAt };
  } catch {
    return null;
  }
}

/** Runs that need a look: unfinished, failed or with a recorded problem. */
export const ATTENTION =
  "(reconciliation_required=1 OR execution_state NOT IN ('finished','not_started') OR result_state='error' OR diagnostic IS NOT NULL)";
export function readRunPage(db: Database, offset: number, attention: boolean) {
  const rows = db
    .prepare(
      `SELECT * FROM research_tasks WHERE ?=0 OR ${ATTENTION}
        ORDER BY created_at DESC,task_id DESC LIMIT 21 OFFSET ?`,
    )
    .all(Number(attention), offset) as LedgerRow[];
  return rows.map(toPageRun);
}
/** The same rows by id, in the asked order. A run that is gone is left out. */
export function readRunsById(db: Database, ids: string[]) {
  const rows = db
    .prepare(`SELECT * FROM research_tasks WHERE task_id IN (${ids.map(() => '?').join()})`)
    .all(...ids) as LedgerRow[];
  const byId = new Map(rows.map((row) => [row.task_id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []).map(toPageRun);
}
function toPageRun(row: LedgerRow) {
  return {
    id: row.task_id,
    managerId: row.manager_id,
    workerId: row.worker_id,
    name: runName(row),
    model: row.model,
    fallback: runFallback(row),
    created: String(row.created_at),
    updated: String(row.updated_at),
    // The last change of the Worker chat, recorded when the finish was confirmed.
    finished: row.execution_state === 'finished' ? (turnOutcome(row.completion_evidence_json)?.at ?? null) : null,
    state: row.execution_state ?? 'unknown',
    resultState: row.result_state ?? 'unknown',
    diagnostic: row.diagnostic,
    issued: wasIssued(row),
    result: row.cached_result_json?.slice(0, 2000) ?? null,
  };
}
/** Chat titles for display, archived chats included. A chat BB does not return has no title. */
export async function readThreadTitles(bb: BbPluginApi, threadIds: string[]) {
  const titles = new Map<string, string>();
  try {
    for (const archived of [false, true]) {
      const missing = [...new Set(threadIds)].filter((id) => !titles.has(id));
      if (!missing.length) break;
      const threads = await bb.sdk.threads.list({
        threadIds: missing,
        archived,
        includeHidden: true,
        limit: LIST_LIMIT,
      });
      for (const thread of threads) {
        const title = thread.title ?? thread.titleFallback;
        if (title) titles.set(thread.id, title);
      }
    }
  } catch {
    /* The journal stays readable without titles. */
  }
  return titles;
}
export class ActiveWorker extends Error {}
/** The task moved on to another turn while this one was being read. */
export class TurnChanged extends Error {}
/** The finished turn an outcome belongs to. Other evidence, such as the issued mark, may change within one turn. */
export function sameTurn(a: LedgerRow | undefined, b: LedgerRow) {
  const turn = (row: LedgerRow) => {
    const text = row.completion_evidence_json ?? '{}';
    try {
      const { requestSeq, terminalSeq, turnId } = JSON.parse(text);
      return JSON.stringify([requestSeq, terminalSeq, turnId]);
    } catch {
      return text;
    }
  };
  return a?.execution_state === 'finished' && turn(a) === turn(b);
}
export function createRunMonitor(bb: BbPluginApi, db: Database) {
  async function confirmFinished(row: LedgerRow, signal?: AbortSignal) {
    if (!row.worker_id || !row.project_id || !row.worker_environment_id)
      throw new Error('recorded_worker_ownership_missing');
    const args = { threadId: row.worker_id, signal };
    const worker = await bb.sdk.threads.get(args);
    if (
      worker.id !== row.worker_id ||
      worker.projectId !== row.project_id ||
      worker.parentThreadId !== row.manager_id ||
      worker.environmentId !== row.worker_environment_id ||
      worker.deletedAt !== null
    )
      throw new Error('worker_metadata_mismatch');

    if (
      row.execution_state === 'legacy_unresolved' &&
      row.profile === 'RESEARCH' &&
      row.provider_id &&
      row.model &&
      row.reasoning_level
    ) {
      db.prepare(
        "UPDATE research_tasks SET execution_state=?,reconciliation_required=1 WHERE task_id=? AND execution_state='legacy_unresolved'",
      ).run(worker.status === 'active' ? 'running' : 'unknown', row.task_id);
    }
    if (!['idle', 'error'].includes(worker.status) || worker.failedTurn?.retryQueued)
      throw new ActiveWorker('worker_active');
    const terminals = await bb.sdk.threads.events.list({
      ...args,
      types: ['turn/completed'],
      order: 'desc',
      limit: '2',
    });
    const terminal = terminals[0];
    if (
      !terminal ||
      terminal.type !== 'turn/completed' ||
      !['completed', 'failed', 'interrupted'].includes(terminal.data.status) ||
      terminal.scope.kind !== 'turn'
    )
      throw new Error('worker_terminal_evidence_missing');
    const requests = await bb.sdk.threads.events.list({
      ...args,
      types: ['client/turn/requested'],
      order: 'desc',
      limit: '2',
    });
    const request = requests[0];
    if (!request || request.type !== 'client/turn/requested' || request.seq >= terminal.seq)
      throw new Error('worker_request_after_completion');
    if (requests.length > 1) {
      // Follow-up messages are allowed; the terminal turn must be the one that took the latest message.
      const [accepted] = await bb.sdk.threads.events.list({
        ...args,
        types: ['turn/input/accepted'],
        order: 'desc',
        limit: '1',
      });
      if (
        accepted?.type !== 'turn/input/accepted' ||
        accepted.data.clientRequestId !== request.data.requestId ||
        accepted.scope.kind !== 'turn' ||
        accepted.scope.turnId !== terminal.scope.turnId
      )
        throw new Error('worker_request_after_completion');
    }
    const interactions = await bb.sdk.threads.interactions.list(args);
    const latest = await bb.sdk.threads.get(args);
    if (
      latest.id !== worker.id ||
      latest.projectId !== worker.projectId ||
      latest.parentThreadId !== worker.parentThreadId ||
      latest.environmentId !== worker.environmentId ||
      latest.updatedAt !== worker.updatedAt ||
      latest.deletedAt !== null ||
      latest.status !== worker.status ||
      (latest.status !== 'idle' && terminal.data.status !== 'failed') ||
      latest.failedTurn?.retryQueued ||
      latest.queuedMessageCount !== 0 ||
      latest.activeBackgroundAgentCount !== 0 ||
      interactions.length
    )
      throw new Error('worker_pending_or_changed');
    db.transaction(() => {
      db.prepare(
        "UPDATE research_tasks SET execution_state='finished',completion_evidence_json=?,updated_at=CASE WHEN applied_config_json IS NULL THEN updated_at ELSE datetime('now') END,reconciliation_required=0,diagnostic=NULL WHERE task_id=? AND execution_state<>'finished'",
      ).run(
        JSON.stringify({
          source: 'BB terminal turn and no pending work',
          outcome: terminal.data.status,
          turnId: terminal.scope.kind === 'turn' ? terminal.scope.turnId : null,
          terminalSeq: terminal.seq,
          requestSeq: request.seq,
          updatedAt: latest.updatedAt,
          // Only the token total of a single turn is certain to be complete.
          singleTurn: terminals.length === 1,
        }),
        row.task_id,
      );
    }).immediate();
  }
  /** A finished task whose Worker received a later message is running again; its old outcome is superseded. */
  async function reopenContinued(row: LedgerRow, signal?: AbortSignal) {
    if (row.execution_state !== 'finished' || !row.worker_id || !row.completion_evidence_json) return false;
    if (!operationContract(row) || JSON.parse(row.applied_config_json ?? '{}')?.lifecycleVersion !== 2)
      return false;
    const { requestSeq } = JSON.parse(row.completion_evidence_json);
    if (typeof requestSeq !== 'number') return false;
    const [request] = await bb.sdk.threads.events.list({
      threadId: row.worker_id,
      types: ['client/turn/requested'],
      order: 'desc',
      limit: '1',
      signal,
    });
    // A turn on another model cannot be attributed to this task, so the verified result stays.
    if (
      request?.type !== 'client/turn/requested' ||
      request.seq <= requestSeq ||
      request.data.execution.model !== row.model ||
      request.data.execution.reasoningLevel !== row.reasoning_level ||
      (row.service_tier !== null && request.data.execution.serviceTier !== row.service_tier)
    )
      return false;
    return db
      .transaction(() => {
        const current = db.prepare('SELECT * FROM research_tasks WHERE task_id=?').get(row.task_id);
        if (!sameTurn(current as LedgerRow | undefined, row)) return false;
        db.prepare(
          "UPDATE research_tasks SET execution_state='running',result_state='pending',cached_result_json=NULL,completion_evidence_json=NULL,diagnostic=NULL,reconciliation_required=0,updated_at=datetime('now') WHERE task_id=?",
        ).run(row.task_id);
        return true;
      })
      .immediate();
  }
  async function reopenWorker(workerId: string) {
    const rows = db
      .prepare("SELECT * FROM research_tasks WHERE worker_id=? AND execution_state='finished'")
      .all(workerId) as LedgerRow[];
    for (const row of rows)
      try {
        await reopenContinued(row);
      } catch {
        /* Without evidence the recorded outcome stays. */
      }
  }
  /** Events are missed while the plugin reloads. One BB list names the finished Workers that are busy again. */
  async function reopenActive(managerId?: string, signal?: AbortSignal) {
    const ids = (
      db
        .prepare(
          `SELECT DISTINCT worker_id FROM research_tasks WHERE worker_id IS NOT NULL AND execution_state='finished'
      AND completion_evidence_json IS NOT NULL AND (? IS NULL OR manager_id=?)`,
        )
        .all(managerId ?? null, managerId ?? null) as { worker_id: string }[]
    ).map((row) => row.worker_id);
    for (let start = 0; start < ids.length; start += LIST_LIMIT) {
      if (signal?.aborted) return;
      try {
        const threads = await bb.sdk.threads.list({
          threadIds: ids.slice(start, start + LIST_LIMIT),
          includeHidden: true,
          limit: LIST_LIMIT,
          signal,
        });
        for (const thread of threads)
          if (!['idle', 'error'].includes(thread.status)) await reopenWorker(thread.id);
      } catch {
        /* Without evidence the recorded outcome stays. */
      }
    }
  }
  async function settleOutstanding(workerId?: string, managerId?: string, signal?: AbortSignal) {
    const rows = db
      .prepare(
        `SELECT * FROM research_tasks WHERE worker_id IS NOT NULL AND execution_state IN ('unknown','running','starting')
      AND (? IS NULL OR worker_id=?) AND (? IS NULL OR manager_id=?)`,
      )
      .all(workerId ?? null, workerId ?? null, managerId ?? null, managerId ?? null) as LedgerRow[];
    for (const row of rows) {
      if (signal?.aborted) return;
      try {
        if (
          !row.applied_config_json ||
          !operationContract(row) ||
          JSON.parse(row.applied_config_json)?.lifecycleVersion !== 2
        )
          continue;
        await confirmFinished(row, signal);
      } catch {
        /* Missing proof keeps the slot occupied. */
      }
    }
  }
  return { confirmFinished, settleOutstanding, reopenContinued, reopenWorker, reopenActive };
}
