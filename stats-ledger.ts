import type { Database } from './catalogue-storage.js';
import { ATTENTION, runFallback, runName, turnOutcome } from './run-monitor.js';
import { reasonCode } from './run-text.js';
import type { StatRun } from './stats-model.js';
import { splitTokens } from './stats-tokens.js';

export const MAX_STAT_RUNS = 10_000;

type StatRow = {
  task_id: string;
  manager_id: string;
  worker_id: string | null;
  project_id: string | null;
  profile: string | null;
  model: string | null;
  reasoning_level: string | null;
  execution_state: string | null;
  result_state: string | null;
  completion_evidence_json: string | null;
  diagnostic: string | null;
  applied_config_json: string;
  usage: string | null;
  attention: number;
  started_ms: number | null;
};

function outcomeOf(row: StatRow): StatRun['outcome'] {
  if (!row.worker_id) return 'unconfirmed';
  if (row.execution_state === 'starting' || row.execution_state === 'running') return 'running';
  if (row.execution_state !== 'finished') return 'unknown';
  switch (turnOutcome(row.completion_evidence_json)?.status) {
    case 'completed':
      return 'done';
    case 'failed':
      return 'failed';
    case 'interrupted':
      return 'stopped';
    default:
      return 'unknown';
  }
}
function answerOf(row: StatRow, outcome: StatRun['outcome']): StatRun['answer'] {
  if (row.execution_state !== 'finished') return null;
  if (row.result_state === 'valid') return 'accepted';
  if (row.result_state === 'pending') return 'unread';
  return row.result_state === 'error' && outcome === 'done' ? 'rejected' : null;
}
/** BB may start the total again between turns, so without proof of a single turn the page asks BB. */
function usageOf(json: string | null, evidence: string | null) {
  try {
    return JSON.parse(evidence ?? '{}').singleTurn === true ? splitTokens(JSON.parse(json ?? 'null')) : null;
  } catch {
    return null;
  }
}

/** The recorded runs without any text of tasks, answers or instructions, newest first. Only reads the ledger. */
export function readStatRuns(db: Database, limit = MAX_STAT_RUNS): { runs: StatRun[]; truncated: boolean } {
  const aliases = new Map(
    (db.prepare('SELECT alias,profile_id FROM profile_aliases').all() as { alias: string; profile_id: string }[]).map(
      (row) => [row.alias, row.profile_id],
    ),
  );
  // Snapshots and answers are large, so SQLite keeps only the needed fields. Damaged JSON must not stop the reading.
  const rows = db
    .prepare(
      `SELECT task_id,manager_id,worker_id,project_id,profile,model,reasoning_level,execution_state,result_state,
        completion_evidence_json,diagnostic,COALESCE(${ATTENTION},0) AS attention,
        CASE WHEN json_valid(applied_config_json) THEN json_object(
          'profile',json_object('name',json_extract(applied_config_json,'$.profile.name')),
          'modelFallback',json_extract(applied_config_json,'$.modelFallback')) ELSE '{}' END AS applied_config_json,
        CASE WHEN json_valid(cached_result_json) THEN json_extract(cached_result_json,'$.tokenUsage') END AS usage,
        CAST(ROUND((julianday(created_at)-2440587.5)*86400000) AS INTEGER) AS started_ms
        FROM research_tasks ORDER BY started_ms DESC,task_id DESC LIMIT ?`,
    )
    .all(limit + 1) as StatRow[];
  const runs = rows.slice(0, limit).map((row): StatRun => {
    const outcome = outcomeOf(row);
    return {
      id: row.task_id,
      managerId: row.manager_id,
      workerId: row.worker_id,
      profileId: row.profile ? (aliases.get(row.profile) ?? row.profile.toLowerCase()) : 'unknown',
      name: runName(row),
      projectId: row.project_id,
      model: row.model,
      reasoning: row.reasoning_level,
      fallback: runFallback(row) !== null,
      created: row.started_ms,
      finished: row.execution_state === 'finished' ? (turnOutcome(row.completion_evidence_json)?.at ?? null) : null,
      outcome,
      answer: answerOf(row, outcome),
      reason: reasonCode(row.diagnostic),
      attention: row.attention === 1,
      tokens: usageOf(row.usage, row.completion_evidence_json),
    };
  });
  return { runs, truncated: rows.length > limit };
}
