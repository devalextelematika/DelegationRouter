/** What the run journal says in plain words. English texts are translation keys. */
export type RunState = { icon: 'run' | 'done' | 'fail' | 'start' | 'unknown'; text: string };
export function runState(run: { state: string; resultState: string; issued: boolean }): RunState {
  if (run.state === 'running') return { icon: 'run', text: 'Running' };
  if (run.state === 'starting' || run.state === 'reserved') return { icon: 'start', text: 'Starting' };
  if (run.state === 'not_started') return { icon: 'fail', text: 'Not started' };
  if (run.state === 'finished') {
    if (run.resultState === 'error') return { icon: 'fail', text: 'Finished with an error' };
    if (run.issued) return { icon: 'done', text: 'Result delivered' };
    return run.resultState === 'pending'
      ? { icon: 'done', text: 'Finished, result not read' }
      : { icon: 'done', text: 'Result ready' };
  }
  return { icon: 'unknown', text: 'State needs a check' };
}
export const runReasons: Record<string, string> = {
  capacity_reached: 'No free Worker slots.',
  profile_capacity_reached: 'No free Worker slots.',
  router_disabled: 'Delegation is off.',
  caller_not_allowed: 'This chat may not delegate.',
  delegation_not_authorized: 'The launch was not allowed.',
  delegation_cancelled: 'The launch was cancelled.',
  configuration_changed: 'The settings changed before the launch.',
  model_not_configured: 'Model not chosen.',
  profile_not_available: 'The profile is not available.',
  worker_selection_invalid: 'The chosen model is not available.',
  worker_catalog_unavailable: 'The model list could not be read.',
  worker_workspace_unavailable: 'The project folder is not available.',
  worker_turn_changed: 'The Worker started another turn.',
  worker_active: 'The Worker is still working.',
  worker_metadata_mismatch: 'The Worker chat does not match the run.',
  worker_provider_mismatch: 'The Worker ran on another provider.',
  worker_model_mismatch: 'The Worker ran on another model.',
  worker_model_fallback: 'The provider replaced the model.',
  fallback_evidence_incomplete: 'The model used could not be confirmed.',
  worker_terminal_evidence_missing: 'BB has no record of the finish.',
  worker_pending_or_changed: 'The Worker is still working or has changed.',
  worker_request_after_completion: 'The Worker received a new message after finishing.',
  worker_multiple_turns: 'The Worker ran several turns.',
  invalid_worker_output: 'The Worker answer could not be read.',
  manager_ownership_mismatch: 'The Manager chat does not match the run.',
  recorded_worker_ownership_missing: 'The run has no recorded Worker.',
  spawn_uncertain: 'It is unknown whether the Worker started.',
  'Spawn outcome unknown': 'It is unknown whether the Worker started.',
  'Confirmed pre-dispatch refusal': 'BB refused the launch.',
  'Worker failed': 'The Worker stopped with an error.',
  'Worker interrupted': 'The Worker was stopped.',
  'Worker output is empty.': 'The Worker answer is empty.',
  'Invalid recorded result contract or snapshot': 'The run record is damaged.',
  'Invalid saved execution state or profile': 'The run record is damaged.',
};
const reasonDetail = (text: string) => text.replace(/^Error: /, '').replace(/^Confirmed pre-dispatch refusal: /, '');
/** These only repeat the outcome of the turn. */
const NO_DETAIL = ['Worker failed', 'Worker interrupted'];
/** The key of a known reason, `other` for a text from BB or a provider, null when nothing explains the outcome. */
export function reasonCode(text: string | null): string | null {
  const detail = text && reasonDetail(text);
  if (!detail || NO_DETAIL.includes(detail)) return null;
  return Object.hasOwn(runReasons, detail) ? detail : 'other';
}
/** A known reason in plain words; a text from BB or a provider stays as it is. */
export function runReason(text: string): string {
  const detail = reasonDetail(text);
  return Object.hasOwn(runReasons, detail) ? runReasons[detail]! : detail;
}
/** The readable part of a stored result. */
export function resultText(json: string): string {
  try {
    const value = JSON.parse(json);
    if (typeof value.output === 'string') return value.output;
    const parts = [value.findings, value.references, value.uncertainties].flat().filter((part) => typeof part === 'string');
    if (parts.length) return parts.join('\n\n');
  } catch {
    /* A damaged record is shown as it is. */
  }
  return json;
}
