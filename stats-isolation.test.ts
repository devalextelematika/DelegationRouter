import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const sources = readdirSync('.').filter((name) => /\.tsx?$/.test(name) && !/(\.test\.tsx?|-fixture\.ts)$/.test(name));
const source = (name: string) => readFileSync(name, 'utf8');
const own = sources.filter((name) => name.startsWith('stats-'));
const imports = (name: string) => [...source(name).matchAll(/(?:from |import\()'([^']+)'/g)].map((match) => match[1]!);
const members = (owner: RegExp) => [...new Set(own.flatMap((name) => [...source(name).matchAll(owner)].map((match) => match[1])))].sort();

it('lets the statistics only read', () => {
  expect(own).toHaveLength(8);
  expect(members(/\bsdk\.((?:\w+\.)*\w+)\(/g)).toEqual(['threads.events.list']);
  expect(members(/\brpc\.call\(\s*'([^']+)'/g)).toEqual(['stats.catalogue', 'stats.runs']);
  for (const name of own)
    expect(source(name), name).not.toMatch(
      /\b(?:fetch|XMLHttpRequest|localStorage|sessionStorage|indexedDB|sendBeacon|dangerouslySetInnerHTML|setInterval)\b|\b(?:INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE)\s+(?:INTO|TABLE|FROM|INDEX|\w+ SET)\b|\.spawn\(|\.exec\(['"`]|\.run\(/,
    );
});
it('keeps the statistics, the activity map and delegation apart', () => {
  for (const name of own) expect(imports(name).filter((from) => from.startsWith('./activity-')), name).toEqual([]);
  for (const name of sources.filter((name) => name.startsWith('activity-')))
    expect(imports(name).filter((from) => from.startsWith('./stats-')), name).toEqual([]);
  // The server only answers what was recorded; the pages show it.
  const users = sources
    .filter((name) => !own.includes(name))
    .flatMap((name) => imports(name).filter((from) => from.startsWith('./stats-')).map((from) => `${name} ${from}`));
  expect(users).toEqual([
    'profile-page.tsx ./stats-model.js',
    'profile-page.tsx ./stats-source.js',
    'profile-page.tsx ./stats-page.js',
    'runs-page.tsx ./stats-filters.js',
    'runs-page.tsx ./stats-model.js',
    'runs-page.tsx ./stats-source.js',
    'server.ts ./stats-ledger.js',
  ]);
  // Only the shape of the contract comes from the server.
  expect(source('stats-source.ts')).toContain("import type { rpcContract } from './server.js'");
});
it('loads the chart library only with the page of the statistics', () => {
  const users = sources.filter((name) => imports(name).some((from) => from.startsWith('@visx/')));
  expect(users).toEqual(['stats-chart.tsx']);
  const reach = (name: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(name)) return seen;
    seen.add(name);
    for (const [, from] of source(name).matchAll(/^import (?!type )[^;]*?from '\.\/([^']+)\.js'/gm)) {
      const file = sources.find((item) => item.replace(/\.tsx?$/, '') === from);
      if (file) reach(file, seen);
    }
    return seen;
  };
  expect(reach('app.tsx').has('runs-page.tsx')).toBe(true);
  expect(reach('app.tsx').has('stats-page.tsx')).toBe(false);
  expect(reach('app.tsx').has('stats-chart.tsx')).toBe(false);
});
