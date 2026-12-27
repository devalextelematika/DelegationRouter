import { useEffect, useState } from 'react';
import { useRpc } from '@get-bb/plugin-sdk/app';
import type { rpcContract } from './server.js';
import { composeManagerInstructions, type ManagerPolicies } from './manager-policies.js';
import { RESEARCH_ID } from './vendor-profiles.js';
import { useTranslate } from './language.js';

export function InstructionBudget({
  profile,
}: {
  profile: { profileId: string; managerInstructions: string; expectedOutput: string };
}) {
  const rpc = useRpc<typeof rpcContract>(),
    t = useTranslate();
  const [policies, setPolicies] = useState<ManagerPolicies>();
  useEffect(() => {
    if (profile.profileId !== RESEARCH_ID) return;
    let live = true;
    rpc
      .call('policies.get', null)
      .then((value) => {
        if (live) setPolicies(value);
      })
      .catch(() => {
        if (live) setPolicies(undefined);
      });
    return () => {
      live = false;
    };
  }, [rpc, profile.profileId]);
  if (!policies || profile.profileId !== RESEARCH_ID) return null;
  const text = composeManagerInstructions({
    ...policies,
    research: {
      ...policies.research,
      managerInstructions: profile.managerInstructions.trim(),
      expectedOutput: profile.expectedOutput.trim(),
    },
  });
  const remaining = 4000 - text.length;
  return (
    <p className={remaining < 0 ? 'text-destructive' : 'text-muted-foreground'} aria-live="polite">
      {t('Manager instructions')} · {t('Remaining')}: {remaining} / 4000
    </p>
  );
}
