import { expect, it } from 'vitest';
import { readTokens, splitTokens, type TokenSplit } from './stats-tokens.js';

const usage = (patch: Record<string, unknown>) => ({ totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, ...patch });

it('gives the same new tokens for the same real use, whoever counts the cache', () => {
  // 300 tokens read for the first time, 700 from the cache and 100 written.
  const expected = { fresh: 400, output: 100, cache: 700 };
  expect(splitTokens(usage({ totalTokens: 1100, inputTokens: 1000, cachedInputTokens: 700, outputTokens: 100 }))).toEqual(expected);
  expect(splitTokens(usage({ totalTokens: 1100, inputTokens: 300, cachedInputTokens: 700, cacheReadInputTokens: 700, outputTokens: 100 }))).toEqual(expected);
  // Writing to the cache is reading for the first time.
  expect(
    splitTokens(usage({ totalTokens: 1100, inputTokens: 50, cachedInputTokens: 950, cacheReadInputTokens: 700, cacheWriteInputTokens: 250, outputTokens: 100 })),
  ).toEqual(expected);
  expect(splitTokens(usage({ totalTokens: 30, inputTokens: 20, outputTokens: 10 }))).toEqual({ fresh: 30, output: 10, cache: 0 });
});
it('splits the records of real Codex and Claude chats', () => {
  expect(
    splitTokens({ totalTokens: 848399, inputTokens: 845528, cachedInputTokens: 812984, cacheReadInputTokens: 812984, cacheWriteInputTokens: 0, outputTokens: 2871, reasoningOutputTokens: 8 }),
  ).toEqual({ fresh: 35415, output: 2871, cache: 812984 });
  expect(
    splitTokens({ totalTokens: 973703, inputTokens: 16, cachedInputTokens: 963562, cacheReadInputTokens: 810740, cacheWriteInputTokens: 152822, outputTokens: 10125, reasoningOutputTokens: 0 }),
  ).toEqual({ fresh: 162963, output: 10125, cache: 810740 });
});
it('treats an unclear record as missing, never as zero', () => {
  for (const total of [
    null,
    undefined,
    'text',
    [],
    {},
    usage({ totalTokens: NaN }),
    usage({ totalTokens: -1 }),
    usage({ totalTokens: '5' }),
    { totalTokens: 5 },
    // The parts do not make up the total.
    usage({ totalTokens: 5000, inputTokens: 1000, cachedInputTokens: 700, outputTokens: 100 }),
    // The cache is larger than everything read.
    usage({ totalTokens: 110, inputTokens: 100, cachedInputTokens: 700, outputTokens: 10 }),
  ])
    expect(splitTokens(total)).toBeNull();
});

const split: TokenSplit = { fresh: 1, output: 1, cache: 0 };
const runs = Array.from({ length: 30 }, (_, i) => ({ id: `run-${i}`, workerId: `worker-${i}` }));
it('reads at most four Workers at a time and goes on after a failure', async () => {
  let now = 0,
    most = 0;
  const found = new Map<string, TokenSplit | null>();
  await readTokens(
    runs,
    async (workerId) => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 1));
      now--;
      if (workerId === 'worker-3') throw new Error('chat deleted');
      return split;
    },
    new AbortController().signal,
    (id, tokens) => found.set(id, tokens),
  );
  expect(most).toBe(4);
  expect(found.size).toBe(30);
  expect([found.get('run-3'), found.get('run-4')]).toEqual([null, split]);
});
it('stops when the page is left', async () => {
  const stop = new AbortController(),
    asked: string[] = [],
    told: string[] = [];
  await readTokens(
    runs,
    async (workerId) => {
      asked.push(workerId);
      if (asked.length === 6) stop.abort();
      return split;
    },
    stop.signal,
    (id) => told.push(id),
  );
  expect(asked.length).toBeLessThanOrEqual(8);
  expect(told.length).toBeLessThan(asked.length);
});
