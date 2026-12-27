import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRpc, useSdk } from '@get-bb/plugin-sdk/app';
import type { StatCatalogue } from './project-access.js';
import type { rpcContract } from './server.js';
import type { StatRun } from './stats-model.js';
import { readTokens, splitTokens, type TokenSplit } from './stats-tokens.js';

type TokenCache = Map<string, TokenSplit | null>;
export type StatsData = {
  /** null until the first reading succeeds. */
  runs: StatRun[] | null;
  truncated: boolean;
  catalogue: StatCatalogue | null;
  /** The moment of the last successful reading. Every period ends here. */
  at: number;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
  tokens: TokenCache;
};

/** Reads the recorded runs when they are first needed and on request. There is no polling. */
export function useStats(needed: boolean): StatsData {
  const rpc = useRpc<typeof rpcContract>();
  const [attempt, retry] = useState(0),
    [loading, setLoading] = useState(false),
    [failed, setFailed] = useState(false),
    [data, setData] = useState<Pick<StatsData, 'runs' | 'truncated' | 'catalogue' | 'at'>>({
      runs: null,
      truncated: false,
      catalogue: null,
      at: 0,
    });
  const tokens = useRef<TokenCache>(new Map());
  useEffect(() => {
    if (!needed) return;
    let live = true;
    setLoading(true);
    void Promise.allSettled([rpc.call('stats.runs', null), rpc.call('stats.catalogue', null)]).then(([runs, catalogue]) => {
      if (!live) return;
      setLoading(false);
      setFailed(runs.status === 'rejected');
      if (runs.status === 'rejected') return;
      // What could not be read before may be readable now.
      for (const [key, value] of tokens.current) if (!value) tokens.current.delete(key);
      setData({
        ...runs.value,
        catalogue: catalogue.status === 'fulfilled' ? catalogue.value : null,
        at: Date.now(),
      });
    });
    return () => {
      live = false;
    };
  }, [rpc, needed, attempt]);
  const refresh = useCallback(() => retry((count) => count + 1), []);
  return { ...data, loading, failed, refresh, tokens: tokens.current };
}

/** Reads of one selection. The rest is shown as missing. */
const MAX_READS = 1000;
/** The page is redrawn after this many answers, not after each one. */
const STEP = 25;
const keyOf = (run: StatRun) => `${run.id}:${run.finished}`;
const readable = (run: StatRun) =>
  !run.tokens && run.workerId !== null && run.outcome !== 'running' && run.outcome !== 'unconfirmed';

/**
 * Adds the tokens BB recorded in the Worker chats of `selection`, the newest first. Reads nothing while
 * not `active` and stops when the page is left. `runs` keep the tokens the journal already has.
 */
export function useTokens(data: StatsData, selection: readonly StatRun[], active: boolean) {
  const sdk = useSdk(),
    { runs, tokens } = data;
  const [version, redraw] = useState(0);
  const wanted = useMemo(
    () => (active ? selection.filter(readable).slice(0, MAX_READS) : []),
    [selection, active],
  );
  useEffect(() => {
    const queue = wanted.filter((run) => !tokens.has(keyOf(run)));
    if (!queue.length) return;
    const stop = new AbortController(),
      keys = new Map(queue.map((run) => [run.id, keyOf(run)]));
    let read = 0;
    void readTokens(
      queue.map((run) => ({ id: run.id, workerId: run.workerId! })),
      async (threadId, signal) => {
        // BB keeps only the last total, and it may start again when the session of a chat is restarted.
        // Only the total of the single turn is certain to be complete.
        const turns = await sdk.threads.events.list({
          threadId,
          types: ['turn/completed'],
          order: 'desc',
          limit: '2',
          signal,
        });
        if (turns.length !== 1) return null;
        const [event] = await sdk.threads.events.list({
          threadId,
          types: ['thread/tokenUsage/updated'],
          order: 'desc',
          limit: '1',
          signal,
        });
        return event?.type === 'thread/tokenUsage/updated' ? splitTokens(event.data.tokenUsage.total) : null;
      },
      stop.signal,
      (id, value) => {
        tokens.set(keys.get(id)!, value);
        if (++read % STEP === 0 || read === queue.length) redraw((count) => count + 1);
      },
    );
    return () => stop.abort();
  }, [sdk, wanted, tokens]);
  return useMemo(() => {
    const waiting = wanted.filter((run) => !tokens.has(keyOf(run)));
    return {
      runs: (runs ?? []).map((run) => {
        const value = readable(run) ? tokens.get(keyOf(run)) : null;
        return value ? { ...run, tokens: value } : run;
      }),
      total: wanted.length,
      left: waiting.length,
      /** Profiles whose numbers are still incomplete. */
      waiting: new Set(waiting.map((run) => run.profileId)),
    };
  }, [runs, wanted, tokens, version]);
}
