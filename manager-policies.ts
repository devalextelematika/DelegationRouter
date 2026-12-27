import {z} from 'zod';

// Default text up to rc.5, kept to recognise a saved policy the user never edited.
export const RC5_COMMON_INSTRUCTIONS='Prefer delegating suitable bounded work to the configured economical Worker. Keep architecture, implementation and final acceptance with the Manager. Send only the question, scope and required output, not the full conversation. Use Worker findings and verify only material or doubtful claims; do not repeat the entire research. Respect user restrictions and BB permissions. Router uses the saved profile approval mode and limits concurrent Workers per Manager thread and profile. After refusal or failure, do not automatically retry, use another spawn mechanism, or escalate the model.';
// Default text of rc.6 to rc.8.
export const RC6_COMMON_INSTRUCTIONS="Delegate only when it pays off: an independent review of finished work, large parts that can really run in parallel, or much reading that returns a short answer. Do small, sequential or tightly coupled work yourself, including fixes and documentation for files already in your context. Keep architecture and final acceptance with the Manager. Check free slots in delegate_agent list before writing a task. Keep the task short: goal, exact paths to read, boundaries, acceptance check. Point to the specification instead of retelling it. Results arrive by themselves: do not poll or wait with commands; without other work, end the turn. Verify only material or doubtful claims; do not repeat the Worker's work. Respect user restrictions and BB permissions. After refusal or failure, do not automatically retry, use another spawn mechanism, or escalate the model.";
export const defaultManagerPolicies=()=>({
  commonManagerInstructions:"Delegate only when it pays off: an independent review of finished work, large parts that can really run in parallel, or much reading that returns a short answer. Do small, sequential or tightly coupled work yourself, including fixes and documentation for files already in your context. In a small or single-file project delegate only the independent review and write the tests yourself. Keep architecture and final acceptance with the Manager. Check free slots in delegate_agent list before writing a task. Keep the task short: goal, exact paths to read, boundaries, acceptance check. Point to the specification instead of retelling it. Finish the review and its fixes before delegating tests. Do not change code that a Worker is testing, and do not run its files before it reports. Results arrive by themselves: do not poll or wait with commands; without other work, end the turn. Verify only material or doubtful claims; do not repeat the Worker's work. Respect user restrictions and BB permissions. After refusal or failure, do not automatically retry, use another spawn mechanism, or escalate the model.",
  research:{profileId:'RESEARCH' as const,enabled:true,
    managerInstructions:'For bounded source, documentation or domain research, analysis across related files, or fact gathering before an architectural decision, prefer delegate_research when several source reads are needed. Discover relevant Skills through normal BB facilities. Pass profile RESEARCH, a self-contained task, precise scope and expectedOutput. Use returned findings to make the decision.',
    exclusions:'Do not delegate one small known fragment, a simple verification of an already known fact, a direct file read immediately before editing, or work whose delegation overhead is comparable to the research. Do not delegate when the user prohibits Worker/model launches. Use delegate_agent to discover other enabled roles.',
    expectedOutput:'Compact findings; exact file/source references; relevant APIs, signatures and parameters; explicit uncertainties and points requiring verification. The Worker returns the tool contract JSON arrays findings, references and uncertainties; put technical details in those arrays.'}
});
export function composeManagerInstructions(p:ManagerPolicies):string{
  return `Delegation Router - Common Manager Policy\n${p.commonManagerInstructions}\n\nRESEARCH Manager Policy\nWhen to delegate:\n${p.research.managerInstructions}\nExclusions:\n${p.research.exclusions}\nExpected output:\n${p.research.expectedOutput}`;
}
const text=z.string().trim().min(1).max(2000);
export const managerPoliciesSchema=z.object({
  commonManagerInstructions:text,
  research:z.object({profileId:z.literal('RESEARCH'),enabled:z.boolean(),managerInstructions:text,exclusions:text,expectedOutput:text}).strict()
}).strict().refine(p=>composeManagerInstructions(p).length<=4000,{message:'Combined Manager policies must fit 4000 characters (BB instruction limit: 4096).'});
/** Replaces only the untouched text of an earlier release; any user edit is returned unchanged. */
export function upgradeManagerPolicies(p:ManagerPolicies):ManagerPolicies{
  if(![RC5_COMMON_INSTRUCTIONS,RC6_COMMON_INSTRUCTIONS].includes(p.commonManagerInstructions))return p;
  const next=managerPoliciesSchema.safeParse({...p,commonManagerInstructions:defaultManagerPolicies().commonManagerInstructions});
  return next.success?next.data:p;
}
export type ManagerPolicies={commonManagerInstructions:string;research:{profileId:'RESEARCH';enabled:boolean;managerInstructions:string;exclusions:string;expectedOutput:string}};
