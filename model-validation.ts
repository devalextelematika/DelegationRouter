import type {BbPluginApi} from '@get-bb/plugin-sdk';
import type {Selection} from './configuration.js';
import type {FallbackReason} from './fallback-text.js';
/** The message is the public code; `reason` says what exactly is wrong with the model. */
class SelectionError extends Error{constructor(code:string,readonly reason:FallbackReason){super(code);}}
/** A check that failed without an answer from BB says nothing about the model itself. */
export const invalidReason=(error:unknown):FallbackReason=>error instanceof SelectionError?error.reason:'catalogue';
export async function validateModel(bb:BbPluginApi,routing:{environmentId:string}|{projectId?:string},selected:Selection,signal?:AbortSignal){
  const catalog=await bb.sdk.providers.models({providerId:selected.providerId,...routing,signal});
  if(catalog.modelLoadError)throw new SelectionError('worker_catalog_unavailable','catalogue');
  if(!catalog.providers.some(p=>p.id===selected.providerId && p.available))throw new SelectionError('worker_catalog_unavailable','missing');
  const model=catalog.models.find(m=>m.model===selected.model);
  if(!model || (model.routeProviderId && model.routeProviderId!==selected.providerId))throw new SelectionError('worker_selection_invalid','missing');
  if(!model.supportedReasoningEfforts.some(r=>r.reasoningEffort===selected.reasoningLevel) || (selected.serviceTier && selected.serviceTier!=='default' && !model.supportedServiceTiers?.some(t=>t.id===selected.serviceTier)))throw new SelectionError('worker_selection_invalid','settings');
  // Never escalate: providers without automatic review keep the previous mode.
  const modes=catalog.providers.find(p=>p.id===selected.providerId)?.capabilities?.permissionModes;
  return modes?.includes('auto')?'auto' as const:'accept-edits' as const;
}
