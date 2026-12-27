import { it, expect } from 'vitest';
import { catalogueFixture, selected } from './catalogue-fixture.js';
import { emptyGlobalConfig, emptyProjectConfig } from './configuration.js';
import { customManagerAccess, inheritedResearch } from './profile-access.js';
import { RESEARCH_ID } from './vendor-profiles.js';

it('preserves legacy effective access, consent and model for all manager and project combinations', () => {
  let checked = 0;
  for (let mask = 0; mask < 4096; mask++) {
    const bit = (n: number) => !!(mask & (1 << n));
    const own = emptyProjectConfig('p'),
      base = emptyGlobalConfig();
    base.fallbackEnabled = bit(0);
    base.profiles.RESEARCH.selection = bit(1) ? selected : null;
    base.allowAllRootManagers = bit(2);
    base.allowedManagers = bit(3) ? ['m'] : [];
    own.enabled = bit(4);
    own.managerAccess = bit(5) ? 'all' : 'selected';
    own.allowedManagers = bit(6) ? ['m'] : [];
    const personal = { ...selected, model: 'other' };
    own.profiles.RESEARCH.selection = bit(7) ? personal : null;
    base.profiles.RESEARCH.consentMode = bit(8) ? 'EXPLICIT_REQUIRED' : 'PREAUTHORIZED';
    own.profiles.RESEARCH.consentMode = bit(9) ? 'EXPLICIT_REQUIRED' : undefined;
    const project = bit(10) ? own : undefined;
    const routing = {
      mode: bit(11) ? ('advanced' as const) : ('normal' as const),
      projectIds: project ? ['p'] : [],
    };
    const admitted = customManagerAccess({ routing, global: base, own: project, policiesValid: true }, 'p', 'm');
    const result = inheritedResearch(project, base);
    const priorAccess = (!project || bit(4)) && (!bit(11) || (project ? bit(5) || bit(6) : bit(2) || bit(3)));
    expect(admitted).toBe(priorAccess);
    const model = project && bit(7) ? 'other' : bit(0) && bit(1) ? selected.model : null;
    expect(admitted && result?.enabled ? (result.selection?.model ?? null) : null).toBe(
      priorAccess ? model : null,
    );
    if (result)
      expect(result.consentMode).toBe(bit(8) || (project && bit(9)) ? 'EXPLICIT_REQUIRED' : 'PREAUTHORIZED');
    checked++;
  }
  expect(checked).toBe(4096);
  expect(inheritedResearch(null, emptyGlobalConfig())).toBeNull();
});
it('a saved project rule replaces only the thread list: closed projects and invalid settings stay closed', () => {
  const own = emptyProjectConfig('p'),
    base = emptyGlobalConfig();
  base.allowAllRootManagers = false;
  base.allowedManagers = ['common'];
  own.managerAccess = 'selected';
  own.allowedManagers = ['personal'];
  const ask = (rule: any, personal: any, manager: string, mode: 'normal' | 'advanced' = 'advanced') =>
    customManagerAccess(
      { routing: { mode, projectIds: ['p'] }, own: personal, global: base, policiesValid: true, rule },
      'p',
      manager,
    );
  const rules = [null, { mode: 'default', ids: [] }, { mode: 'all', ids: [] }, { mode: 'selected', ids: ['rule'] }];
  for (const rule of rules)
    for (const manager of ['common', 'personal', 'rule', 'other'])
      for (const mode of ['normal', 'advanced'] as const) {
        own.enabled = false;
        expect(ask(rule, own, manager, mode)).toBe(false);
        expect(ask(rule, null, manager, mode)).toBe(false);
        own.enabled = true;
        const listed = rule === null ? 'personal' : rule.mode === 'default' ? 'common' : 'rule';
        expect(ask(rule, own, manager, mode)).toBe(mode === 'normal' || rule?.mode === 'all' || manager === listed);
      }
});
it('access-only updates preserve the Researcher definition, activation and overrides, reject stale writes', async () => {
  const f = await catalogueFixture();
  try {
    const rpc = f.harness.behavior;
    const read = () => rpc.callRpc('profiles.get', { profileId: RESEARCH_ID });
    const before = await read();
    await rpc.callRpc('project.draft', { projectId: 'project' });
    const draft = (await rpc.callRpc('access.get', null)) as any;
    await rpc.callRpc('access.save', { ...draft, all: !draft.all });
    await expect(rpc.callRpc('access.save', draft)).rejects.toThrow();
    const { token, projectId, policy, rows } = (await rpc.callRpc('projects.profiles', { projectId: 'project' })) as any;
    const save = {
      token,
      projectId,
      policy,
      access: { mode: 'selected', ids: ['manager'] },
      rows: rows.map((row: any) => ({ id: row.profile.profileId, patch: row.patch })),
    };
    await rpc.callRpc('projects.saveProfiles', save);
    await expect(rpc.callRpc('projects.saveProfiles', save)).rejects.toThrow();
    expect(await read()).toEqual(before);
    expect(await rpc.callRpc('profiles.overrides', { profileId: RESEARCH_ID })).toEqual([]);
  } finally {
    await f.harness.lifecycle.dispose();
  }
});
