import { fill, type Translate } from './time-text.js';

/** Why a base model could not work. English texts are translation keys. */
export const fallbackReasons = ['limit', 'credits', 'login', 'failure', 'missing', 'settings', 'catalogue'] as const;
export type FallbackReason = (typeof fallbackReasons)[number];
export type UsedFallback = { model: string; reason: FallbackReason };

export const fallbackReasonText: Record<FallbackReason, string> = {
  limit: '{model} has used up its limit',
  credits: '{model} has run out of credits',
  login: '{model} needs a sign-in',
  failure: '{model} is not responding',
  missing: '{model} is not available in BB',
  settings: '{model} no longer supports its settings',
  catalogue: 'the model list for {model} could not be read',
};
/** `model` is the base model that could not work. */
export const fallbackReason = ({ model, reason }: UsedFallback, t: Translate) =>
  fill(t(fallbackReasonText[reason]), { model });
