/** `fresh` is everything the model read for the first time or wrote; repeated reading of the cache is apart. */
export type TokenSplit = { fresh: number; output: number; cache: number };

/**
 * Splits the total of a BB usage record. Providers disagree whether `inputTokens` includes the cache,
 * so only the total is used and `inputTokens` proves how it was put together. Anything else is unknown, not zero.
 */
export function splitTokens(total: unknown): TokenSplit | null {
  if (typeof total !== 'object' || total === null) return null;
  const usage = total as Record<string, unknown>;
  const count = (key: string) => {
    const value = usage[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  };
  const all = count('totalTokens'),
    input = count('inputTokens'),
    output = count('outputTokens'),
    cached = count('cachedInputTokens') ?? 0,
    cache = count('cacheReadInputTokens') ?? cached,
    written = count('cacheWriteInputTokens') ?? 0;
  if (all === null || input === null || output === null) return null;
  const apart = [cached, cache, cache + written, cached + written].some((part) => all === input + output + part);
  const within = all === input + output && input >= cache;
  if (!apart && !within) return null;
  const fresh = all - cache;
  return fresh >= output ? { fresh, output, cache } : null;
}

export type TokenRead = { id: string; workerId: string };
const READERS = 4;
/** Reads the usage of several Workers, a few at a time. A failed read is reported as unknown. */
export async function readTokens(
  runs: readonly TokenRead[],
  read: (workerId: string, signal: AbortSignal) => Promise<TokenSplit | null>,
  signal: AbortSignal,
  onRead: (id: string, tokens: TokenSplit | null) => void,
) {
  const queue = [...runs];
  const reader = async () => {
    for (let run = queue.shift(); run && !signal.aborted; run = queue.shift()) {
      const tokens = await read(run.workerId, signal).catch(() => null);
      if (!signal.aborted) onRead(run.id, tokens);
    }
  };
  await Promise.all(Array.from({ length: READERS }, reader));
}
