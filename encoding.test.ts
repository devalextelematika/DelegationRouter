import { expect, it } from 'vitest';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { catalogueFixture } from './catalogue-fixture.js';
import { UnifiedLibrary } from './unified-library.js';
import { adoptedProfilesV1 } from './vendor-profiles.js';

it('decodes the supplied sources and templates as strict UTF-8', () => {
  const files = ['vendor-profiles.ts', 'profile-update-preview.tsx', 'unified-ui.test.tsx', 'language.ts'];
  if (existsSync('dist'))
    files.push(
      ...readdirSync('dist')
        .filter((name) => /\.(js|css|json|map)$/.test(name))
        .map((name) => 'dist/' + name),
    );
  for (const path of files) {
    expect(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path))).not.toContain('\uFFFD');
  }
});
const decoder = new TextDecoder('windows-1251');
const codes = new Map(Array.from({ length: 256 }, (_, i) => [decoder.decode(Uint8Array.of(i)), i] as const));
const damage = (text: string) => decoder.decode(Buffer.from(text));
/** Non-ASCII runs whose windows-1251 bytes are valid UTF-8, so they were decoded with the wrong charset. */
function damagedText(source: string) {
  return (source.match(/[^\x00-\x7f]+/g) ?? []).filter((run) => {
    const bytes = [...run].map((c) => codes.get(c));
    if (bytes.includes(undefined)) return false;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes as number[]));
      return true;
    } catch {
      return false;
    }
  });
}
it('recognises UTF-8 text decoded as windows-1251', () => {
  const page = (separator: string, name: string) => `<option>${name}</option> {row.id} ${separator} s`;
  expect(damagedText(page(damage('·'), damage('Русский')))).toEqual([damage('Русский'), damage('·')]);
  expect(damagedText(page('·', 'Русский') + ' «Сёстры» — ОС» Всё… В')).toEqual([]);
});
it('keeps production sources free of text decoded with the wrong charset', () => {
  const files = readdirSync('.').filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name));
  expect(files).toContain('profile-page.tsx');
  for (const path of files) expect(damagedText(readFileSync(path, 'utf8')), path).toEqual([]);
});
it('repairs exactly six damaged template baselines once, preserving personal text', async () => {
  const f = await catalogueFixture();
  try {
    const reload = () => new UnifiedLibrary(f.db, null, new Map());
    const library = reload();
    for (const { profile } of adoptedProfilesV1) {
      const record = library.get(profile.profileId);
      record.profile.description = 'User text';
      record.metadata.vendorVersion = 1;
      record.metadata.baseline = JSON.parse(
        Buffer.from([...JSON.stringify(profile)].map((c) => codes.get(c)!)).toString('utf8'),
      );
      f.db
        .prepare('UPDATE unified_profiles SET record_json=? WHERE profile_id=?')
        .run(JSON.stringify(record), profile.profileId);
    }
    const repaired = reload(),
      snapshot = JSON.stringify(repaired.entries());
    for (const { profile } of adoptedProfilesV1) {
      const saved = repaired.get(profile.profileId);
      expect(saved.metadata.baseline).toEqual(profile);
      expect(saved.profile.description).toBe('User text');
    }
    expect(JSON.stringify(reload().entries())).toBe(snapshot);
  } finally {
    await f.harness.lifecycle.dispose();
  }
});
