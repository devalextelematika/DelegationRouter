import {describe,it,expect} from 'vitest';
import {createFakePluginHost,makePluginAgentConfigurationContext} from '@get-bb/plugin-sdk/testing';
import {registerAgentTool,profileSettingsSchema,profileImportSchema} from './profile-contracts.js';
import {validateModel} from './model-validation.js';

describe('S0 SDK static catalogue contract',()=>{
  it('M12 validates omitted/default and explicit tiers in enable and run contexts',async()=>{
    const h=createFakePluginHost({pluginId:'delegation-router',sdk:{providers:{models:async()=>({providers:[{id:'p',available:true}],models:[{model:'m',supportedReasoningEfforts:[{reasoningEffort:'low'}],supportedServiceTiers:[{id:'fast'}]}],modelLoadError:null})}} as any});
    for(const context of [{projectId:'p'},{environmentId:'e'}]){
      for(const tier of [undefined,'default','fast']){
        const selection={providerId:'p',model:'m',reasoningLevel:'low',...(tier?{serviceTier:tier}:{})};
        await validateModel(h.bb,context,selection);expect('serviceTier' in selection).toBe(tier!==undefined);
      }
      await expect(validateModel(h.bb,context,{providerId:'p',model:'m',reasoningLevel:'low',serviceTier:'invalid'})).rejects.toThrow('worker_selection_invalid');
    }
    expect(h.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);await h.harness.lifecycle.dispose();
  });
  it('validates root object conditional list/run before execute with no SDK effects',async()=>{
    const h=createFakePluginHost({pluginId:'delegation-router'});let calls=0;
    registerAgentTool(h.bb,async input=>{calls++;return JSON.stringify(input);});
    h.bb.agents.configure(()=>({tools:['delegate_agent'],skills:[]}));
    expect((await h.harness.behavior.resolveAgentConfiguration(makePluginAgentConfigurationContext())).tools.map(t=>t.name)).toContain('delegate_agent');
    for(const input of [{action:'list',task:'bad'},{action:'list',profileId:'X'},{action:'list',scope:''},{action:'list',expectedOutput:'x'},{action:'run'},{action:'run',profileId:'X',task:'x',expectedOutput:'x',cursor:'x'},{action:'list',extra:true},{action:'run',profileId:'X',task:'😀'.repeat(4001),expectedOutput:'x'}])await expect(h.harness.behavior.callAgentTool('delegate_agent',input)).rejects.toThrow();
    expect(calls).toBe(0);
    await h.harness.behavior.callAgentTool('delegate_agent',{action:'list'});
    await h.harness.behavior.callAgentTool('delegate_agent',{action:'run',profileId:'X',task:'x',expectedOutput:'x'});
    expect(calls).toBe(2);expect(h.harness.inspection.sdk.calls).toHaveLength(0);await h.harness.lifecycle.dispose();
  });
  it('enforces all maxItems zero, selected uniqueItems, strict import and UTF16',()=>{
    const base={enabled:false,projects:{mode:'all',ids:[]},consentMode:'PREAUTHORIZED'};
    expect(profileSettingsSchema.safeParse(base).success).toBe(true);
    for(const projects of [{mode:'all',ids:['p']},{mode:'selected',ids:['p','p']}])expect(profileSettingsSchema.safeParse({...base,projects}).success).toBe(false);
    const profile={schemaVersion:1,profileId:'X',name:'X',description:'X',workerInstructions:'X',expectedOutput:'X'};
    expect(profileImportSchema.parse(profile).selection).toBe(null);
    for(const selection of [{providerId:'p',model:'m',reasoningLevel:'low'},{providerId:'p',model:'m',reasoningLevel:'low',serviceTier:'default'}])expect(profileImportSchema.parse({...profile,selection}).selection).toEqual(selection);
    for(const patch of [{extra:true},{schemaVersion:2},{name:'😀'.repeat(41)}])expect(profileImportSchema.safeParse({...profile,...patch}).success).toBe(false);
  });
});
