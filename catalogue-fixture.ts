import {createFakePluginHost,makeThreadResponse} from '@get-bb/plugin-sdk/testing';
import {registerPlugin} from './server.js';
export const selected={providerId:'test-provider',model:'test-model',reasoningLevel:'low'};
export const profile=(id='REVIEW')=>({schemaVersion:1 as const,profileId:id,name:id,description:'Review bounded source',workerInstructions:'Review this task; do not delegate.',expectedOutput:'Concise review',selection:{...selected}});
export const snapshot=(id='REVIEW',contract='text-v1')=>JSON.stringify({snapshotVersion:4,result_contract:contract,scope:{managerId:'manager',projectId:'project',profile:id},managerId:'manager',projectId:'project',environmentId:'env',profileId:id,profile:profile(id),selection:selected,consentMode:'PREAUTHORIZED',revision:1});
export async function catalogueFixture(){
  let output='A useful text result';let spawnError=false;let ready=true;
  const h=createFakePluginHost({pluginId:'delegation-router',sdk:{
    projects:{get:async({projectId}:any)=>{if(projectId==='gone')throw new Error('missing');return {id:projectId};}},
    environments:{get:async({environmentId}:any)=>({id:environmentId,projectId:'project',status:'ready',hostId:'host',path:'C:/fixture'})},
    providers:{list:async()=>[{id:selected.providerId,available:true}],models:async()=>({modelLoadError:ready?null:'offline',providers:[{id:selected.providerId,available:true}],models:[{model:selected.model,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}],supportedServiceTiers:[{id:'fast'}]}]})},
    threads:{get:async({threadId}:any)=>makeThreadResponse({id:threadId,projectId:'project',parentThreadId:threadId.startsWith('worker')?'manager':null,environmentId:'env',providerId:selected.providerId,status:'idle',updatedAt:1}),
      spawn:async()=>{if(spawnError)throw new Error('uncertain');return makeThreadResponse({id:'worker'});},wait:async()=>({matched:true}),output:async()=>({output}),interactions:{list:async()=>[]},
      events:{list:async({types}:any)=>types[0]==='turn/completed'?[{type:'turn/completed',scope:{kind:'turn',turnId:'turn'},seq:2,data:{status:'completed'}}]:types[0]==='client/turn/requested'?[{type:'client/turn/requested',seq:1,data:{execution:selected}}]:[]},
    },
  } as any});
  const plugin=await registerPlugin(h.bb);await h.harness.behavior.setSettings({enabled:true});
  const ctx={threadId:'manager',projectId:'project',signal:new AbortController().signal};
  return {...h,plugin,ctx,db:h.bb.storage.database(),setOutput:(v:string)=>{output=v;},setSpawnError:()=>{spawnError=true;},setReady:(v:boolean)=>{ready=v;},
    call:async(input:unknown)=>JSON.parse(await h.harness.behavior.callAgentTool('delegate_agent',input,ctx) as string)};
}
