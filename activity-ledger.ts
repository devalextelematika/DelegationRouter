import type { ActivityRun } from './activity-types.js';
import type { Database } from './catalogue-storage.js';
import { runFallback, runName, turnOutcome, wasIssued, type LedgerRow } from './run-monitor.js';

const MAX_RUNS = 100;

type RunRow = Pick<
  LedgerRow,
  | 'task_id'
  | 'worker_id'
  | 'profile'
  | 'applied_config_json'
  | 'model'
  | 'reasoning_level'
  | 'service_tier'
  | 'execution_state'
  | 'result_state'
  | 'completion_evidence_json'
  | 'cached_result_json'
  | 'diagnostic'
> & { created_ms: number | null };

/** The latest runs of one Manager, oldest first. Only reads the ledger. */
export function readManagerRuns(db: Database, managerId: string): { runs: ActivityRun[]; truncated: boolean } {
  // SQLite reads both stored time formats as UTC and gives NULL for damaged text, which sorts as the oldest.
  const rows = db
    .prepare(
      `SELECT task_id,worker_id,profile,applied_config_json,model,reasoning_level,service_tier,
        execution_state,result_state,completion_evidence_json,cached_result_json,diagnostic,
        CAST(ROUND((julianday(created_at)-2440587.5)*86400000) AS INTEGER) AS created_ms
        FROM research_tasks WHERE manager_id=? ORDER BY created_ms DESC,task_id DESC LIMIT ?`,
    )
    .all(managerId, MAX_RUNS + 1) as RunRow[];
  return { runs: rows.slice(0, MAX_RUNS).reverse().map(toRun), truncated: rows.length > MAX_RUNS };
}

function toRun(row: RunRow): ActivityRun {
  return {
    id: row.task_id,
    workerId: row.worker_id,
    name: runName(row),
    model: row.model,
    reasoning: row.reasoning_level,
    serviceTier: row.service_tier,
    fallback: runFallback(row),
    // 0 marks an unreadable time: the run stays visible and the answer stays valid JSON.
    createdAt: row.created_ms ?? 0,
    executionState: row.execution_state ?? 'unknown',
    resultState: row.result_state ?? 'unknown',
    issued: wasIssued(row),
    outcome: turnOutcome(row.completion_evidence_json),
    result: row.cached_result_json?.slice(0, 2000) ?? null,
    diagnostic: row.diagnostic?.slice(0, 600) ?? null,
  };
}
