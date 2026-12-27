import {projectConfigSchema,emptyProjectConfig as currentProjectConfig} from './configuration.js';
import {defaultManagerPolicies} from './manager-policies.js';
import {ManagerPolicySettings,ResearchConsent,RunDiagnostics} from './app.js';
// @vitest-environment jsdom
import { it, expect, afterEach,vi } from 'vitest';
import { fireEvent, waitFor, cleanup,render } from '@testing-library/react';
import { createElement } from 'react';
import { legacyProjectConfig as emptyProjectConfig,legacyGlobalConfig as emptyGlobalConfig } from './legacy-configuration.js';
import {useSettings} from '@get-bb/plugin-sdk/app';
import {WorkerSettings,ProjectWorkerSettings} from './app.js';
import { loadPluginApp, renderSlot } from '@get-bb/plugin-sdk/testing/app';
afterEach(cleanup);
async function expectSaved(slot:ReturnType<typeof renderSlot>,name:string){
  const button=await slot.findByRole('button',{name});
  await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(true));
}
async function loadEditorApp(){
  const app=await loadPluginApp(()=>import('./app.js'));app.settingsSections[0]!.component=()=>createElement(WorkerSettings);
  function EditorForTest(){const {values}=useSettings();const id=values?.testProjectId;return createElement(ProjectWorkerSettings,{key:typeof id==='string'?id:'global',projectId:typeof id==='string'?id:undefined,advanced:true});}
  return {...app,settingsSections:[{...app.settingsSections[0]!,component:EditorForTest}]};
}

it('opens ordinary global settings when no project override is selected, without legacy controls',async()=>{
  const app=await loadEditorApp();
  const slot=renderSlot(app.settingsSections[0]!,{},{rpc:{'global.get':()=>emptyGlobalConfig()}});
  await slot.findByRole('button',{name:'Save global defaults'});
  expect(slot.queryByText(/Legacy/)).toBeNull();expect(slot.queryByLabelText('Worker environment ID')).toBeNull();
  expect(slot.inspection.rpcCalls.map(x=>x.method)).toEqual(['global.get']);slot.lifecycle.unmount();
});

it('switches native picker configuration by the selected BB project without leaking another project model',async()=>{
  const app=await loadEditorApp();
  const configs=new Map(['project-a','project-b'].map((projectId,i)=>[projectId,{...emptyProjectConfig(projectId),selection:{providerId:`provider-${i}`,model:`model-${i}`,reasoningLevel:'low'}}]));
  const settings={testProjectId:'project-a'};
  const slot=renderSlot(app.settingsSections[0]!,{}, {settings,rpc:{
    'project.get':({projectId}:any)=>({config:configs.get(projectId),inherited:false,globalSelection:projectConfigSchema.parse(configs.get(projectId)).profiles.RESEARCH.selection,fallbackEnabled:true,limitations:[]}),
    'project.save':(input:any)=>{configs.set(input.projectId,input);return {saved:true,modelValidated:true};},
  }});
  await slot.findByText('Project: project-a');
  expect(slot.getByTestId('bb-provider-model-picker').getAttribute('data-routing-kind')).toBe('primary');
  fireEvent.change(slot.getByLabelText('Model'),{target:{value:'changed-a'}});
  fireEvent.click(slot.getByText('Apply execution selection'));
  fireEvent.click(slot.getByText('Save project configuration'));
  await expectSaved(slot,'Save project configuration');
  settings.testProjectId='project-b';slot.lifecycle.rerender(createElement(app.settingsSections[0]!.component,{}));
  await slot.findByText('Project: project-b');
  expect(slot.getByLabelText('Model').getAttribute('value')).toBe('model-1');
  expect(slot.getByTestId('bb-provider-model-picker').getAttribute('data-routing-kind')).toBe('primary');
  settings.testProjectId='project-a';slot.lifecycle.rerender(createElement(app.settingsSections[0]!.component,{}));
  await slot.findByText('Project: project-a');expect(slot.getByLabelText('Model').getAttribute('value')).toBe('changed-a');
  slot.lifecycle.unmount();
});


async function projectSlot(options:{config?:ReturnType<typeof emptyProjectConfig>;rpc?:Record<string,any>}={}){
  const app=await loadEditorApp();
  const config=options.config??{...emptyProjectConfig('project-a')};
  const slot=renderSlot(app.settingsSections[0]!,{}, {settings:{testProjectId:'project-a',enabled:false},rpc:{
    'project.get':()=>({config,inherited:false,globalSelection:config.selection,fallbackEnabled:true,limitations:[]}),
    'project.modelSeed':()=>({providerId:'native-provider',model:'native-default',reasoningLevel:'low'}),
    'project.save':()=>({saved:true,modelValidated:false}),
    ...options.rpc,
  }});
  await slot.findByText('Project: project-a');
  return slot;
}

it('initializes native picker without project defaults and saves a model only after explicit confirmation',async()=>{
  const slot=await projectSlot();
  expect(slot.queryByTestId('bb-provider-model-picker')).toBeNull();
  fireEvent.click(slot.getByText('Choose model'));
  const picker=await slot.findByTestId('bb-provider-model-picker');
  expect(picker.getAttribute('data-routing-kind')).toBe('primary');
  expect((slot.getByRole('button',{name:'Save project configuration'}) as HTMLButtonElement).disabled).toBe(true);
  expect(slot.inspection.rpcCalls.some(x=>x.method==='project.save')).toBe(false);
  fireEvent.click(slot.getByText('Confirm Worker model'));
  fireEvent.click(slot.getByText('Save project configuration'));
  await waitFor(()=>expect(slot.inspection.rpcCalls.filter(x=>x.method==='project.save').at(-1)?.input).toMatchObject({profiles:{RESEARCH:{selection:{providerId:'native-provider',model:'native-default',reasoningLevel:'low'}}}}));
  slot.lifecycle.unmount();
});

it('can clear a project model to inherit the global role model without configuring an environment',async()=>{
  const selection={providerId:'old-provider',model:'old-model',reasoningLevel:'high'};
  const slot=await projectSlot({config:{...emptyProjectConfig('project-a'),selection}});
  fireEvent.click(slot.getByText('Use global RESEARCH model'));
  expect(slot.queryByTestId('bb-provider-model-picker')).toBeNull();expect(slot.queryByLabelText('Worker environment ID')).toBeNull();
  fireEvent.click(slot.getByText('Save project configuration'));await expectSaved(slot,'Save project configuration');
  expect(slot.inspection.rpcCalls.filter(x=>x.method==='project.save').at(-1)?.input).toMatchObject({profiles:{RESEARCH:{selection:null}}});slot.lifecycle.unmount();
});

it('shows a field-specific server error and does not claim model validation after failed save',async()=>{
  const selection={providerId:'p',model:'m',reasoningLevel:'low'};
  const slot=await projectSlot({config:{...emptyProjectConfig('project-a'),selection},rpc:{'project.save':()=>{throw new Error('Worker model: BB catalogue validation failed. Configuration was not saved.');}}});
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'2'}});
  fireEvent.click(slot.getByText('Save project configuration'));
  await slot.findByText('Worker model: BB catalogue validation failed. Configuration was not saved.');
  expect(slot.queryByText(/Saved model; BB catalogue validated/)).toBeNull();
  slot.lifecycle.unmount();
});

it('resets Save after acknowledgment and keeps it disabled when reopening unchanged settings',async()=>{
  const config={...emptyProjectConfig('project-a'),selection:{providerId:'p',model:'m',reasoningLevel:'low'}};
  const slot=await projectSlot({config,rpc:{'project.save':()=>({saved:true,modelValidated:true})}});
  expect((slot.getByRole('button',{name:'Save project configuration'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'2'}});
  fireEvent.click(slot.getByRole('button',{name:'Save project configuration'}));await expectSaved(slot,'Save project configuration');
  expect(slot.queryByText(/catalogue validated at save time/)).toBeNull();slot.lifecycle.unmount();
  const reopened=await projectSlot({config});
  expect((reopened.getByRole('button',{name:'Save project configuration'}) as HTMLButtonElement).disabled).toBe(true);reopened.lifecycle.unmount();
});

it('disables unavailable PROJECT_READ and explains the per-Manager concurrent limit',async()=>{
  const slot=await projectSlot();
  expect((slot.getByRole('option',{name:/PROJECT_READ/}) as HTMLOptionElement).disabled).toBe(true);
  expect(slot.getByText(/Active, reserved and unresolved Workers occupy slots/)).toBeTruthy();
  expect(slot.getByText(/Enable the master delegation switch above/)).toBeTruthy();
  slot.lifecycle.unmount();
});

it('shows native catalogue errors without saving or spawning',async()=>{
  const slot=await projectSlot({rpc:{'project.modelSeed':()=>{throw new Error('Worker model: BB returned an empty catalogue.');}}});
  fireEvent.click(slot.getByText('Choose model'));
  await slot.findByText('Worker model: BB returned an empty catalogue.');
  expect(slot.queryByTestId('bb-provider-model-picker')).toBeNull();
  expect(slot.inspection.rpcCalls.some(x=>x.method==='project.save')).toBe(false);
  slot.lifecycle.unmount();
});


it('removes a project override to return to global defaults',async()=>{
  const config={...emptyProjectConfig('project-a'),selection:{providerId:'p',model:'m',reasoningLevel:'low'}};
  let removed=false;
  const slot=await projectSlot({config,rpc:{
    'project.remove':()=>{removed=true;return {removed:true};},
    'project.get':()=>({config:removed?emptyProjectConfig('project-a'):config,inherited:removed,globalSelection:{providerId:'global-p',model:'global-m',reasoningLevel:'low'},fallbackEnabled:true,limitations:[]}),
  }});
  fireEvent.click(slot.getByText('Reset project settings'));
  expect(await slot.findByText(/Uses the common model until personal settings/)).toBeTruthy();
  expect(slot.getByText('global-m')).toBeTruthy();slot.lifecycle.unmount();
});


it('provides labelled BB-style switches, input descriptions and a separate primary save action',async()=>{
  const slot=await projectSlot();
  const toggle=slot.getByRole('switch',{name:'Enable delegation for this project'});
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(slot.getByLabelText('Allowed Manager threads')).toBeTruthy();
  const experiment=slot.getByLabelText('Max Concurrent Workers');expect(experiment.getAttribute('aria-describedby')).toBeTruthy();
  expect(slot.getByRole('button',{name:'Save project configuration'}).className).toContain('bg-foreground');
  expect(slot.getByText('Workspace and execution details').closest('details')?.open).toBe(false);
  slot.lifecycle.unmount();
});

it('announces save errors without losing field contents',async()=>{
  const slot=await projectSlot({rpc:{'project.save':()=>{throw new Error('Worker limit was rejected.');}}});
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'2'}});
  fireEvent.click(slot.getByRole('button',{name:'Save project configuration'}));
  const alert=await slot.findByRole('alert');expect(alert.textContent).toBe('Worker limit was rejected.');
  expect((slot.getByLabelText('Max Concurrent Workers') as HTMLInputElement).value).toBe('2');
  slot.lifecycle.unmount();
});

it('renders global access controls and keeps all-root authorization explicit',async()=>{
  const app=await loadEditorApp();
  const slot=renderSlot(app.settingsSections[0]!,{},{rpc:{'global.get':()=>emptyGlobalConfig()}});
  const selector=await slot.findByLabelText('Allowed Manager threads');
  expect((selector as HTMLSelectElement).value).toBe('all');fireEvent.change(selector,{target:{value:'selected'}});expect((selector as HTMLSelectElement).value).toBe('selected');
  expect(slot.getByRole('button',{name:'Save global defaults'})).toBeTruthy();slot.lifecycle.unmount();
});

it('exports common fallback and individual project UI for offline inspection',async()=>{
  if(!process.env.ROUTER_UI_PREVIEW_DIR)return;
  const {mkdirSync,writeFileSync}=await import('node:fs');mkdirSync(process.env.ROUTER_UI_PREVIEW_DIR,{recursive:true});
  for(const [name,mode,projectIds] of [['normal-common','normal',[]],['normal-projects','normal',['p-alpha']],['advanced-common','advanced',['p-alpha']]] as const){
    const app=await loadPluginApp(()=>import('./app.js'));app.settingsSections[0]!.component=()=>createElement(WorkerSettings);
    const slot=renderSlot(app.settingsSections[0]!,{},{settings:{enabled:true},rpc:{
      'routing.get':()=>({mode,projectIds}),
      'global.get':()=>({...emptyGlobalConfig(),fallbackEnabled:false,selection:{providerId:'codex',model:'gpt-6-luna',reasoningLevel:'low'}}),
      'project.get':({projectId}:any)=>({config:emptyProjectConfig(projectId),inherited:true,globalSelection:null,fallbackEnabled:false,limitations:[]}),
      'projects.search':()=>[{id:'p-alpha',name:'Alpha project'}],
      'projects.settings':()=>[{id:'p-alpha',name:'Alpha project',configured:true,valid:true,fallbackEnabled:false,modelSource:'common',selection:null}],
      'threads.search':()=>[],
    }});
    await slot.findByRole('button',{name:'Save global defaults'});
    if(name==='normal-projects'){fireEvent.click(slot.getByRole('button',{name:'Router access (1)'}));await slot.findByRole('button',{name:'Configure Alpha project'});}
    for(const select of slot.container.querySelectorAll('select'))for(const option of select.options){if(option.selected)option.setAttribute('selected','');else option.removeAttribute('selected');}
    writeFileSync(`${process.env.ROUTER_UI_PREVIEW_DIR}/${name}-markup.html`,slot.container.innerHTML);slot.lifecycle.unmount();
  }
});

async function rootSettings(initial={mode:'normal',projectIds:[] as string[]}){
  const app=await loadPluginApp(()=>import('./app.js'));app.settingsSections[0]!.component=()=>createElement(WorkerSettings);
  let routing={...initial};const configs=new Map<string,ReturnType<typeof emptyProjectConfig>>();
  const projects=[{id:'p-alpha',name:'Alpha project'},{id:'p-beta',name:'Beta project'}];
  const slot=renderSlot(app.settingsSections[0]!,{},{settings:{enabled:false},rpc:{
    'routing.get':()=>routing,
    'routing.save':(value:any)=>{routing=value;return value;},
    'projects.search':({query,ids}:any)=>projects.filter(p=>ids?ids.includes(p.id):p.name.toLowerCase().includes(query.toLowerCase())),
    'projects.settings':({ids}:any)=>projects.filter(p=>ids.includes(p.id)).map(p=>({...p,configured:configs.has(p.id),valid:true,modelSource:configs.get(p.id)?.selection?'project':'common',selection:configs.get(p.id)?.selection??null})),
    'project.draft':({projectId}:any)=>{const created=!configs.has(projectId);if(created)configs.set(projectId,emptyProjectConfig(projectId));return {created};},
    'project.modelSeed':({projectId}:any)=>({providerId:'native',model:`model-${projectId}`,reasoningLevel:'low'}),
    'global.get':()=>emptyGlobalConfig(),
    'global.save':()=>({saved:true,modelValidated:false}),
    'project.get':({projectId}:any)=>({config:configs.get(projectId)??emptyProjectConfig(projectId),inherited:!configs.has(projectId),globalSelection:null,fallbackEnabled:false,limitations:[]}),
    'project.save':(value:any)=>{configs.set(value.projectId,value);return {saved:true,modelValidated:!!value.selection};},
    'threads.search':({query,ids}:any)=>[{id:'thread-api',name:'API research planning',projectId:'p-alpha'}].filter(t=>ids?ids.includes(t.id):t.name.toLowerCase().includes(query.toLowerCase())),
  }});
  await slot.findByLabelText('Settings mode');return {slot,configs,routing:()=>routing};
}

it('Normal hides all Advanced controls and switching back restores the selected-thread rule',async()=>{
  const {slot}=await rootSettings();
  expect(slot.queryByRole('combobox',{name:'Allowed Manager threads'})).toBeNull();
  fireEvent.change(slot.getByLabelText('Settings mode'),{target:{value:'advanced'}});
  const access=await slot.findByRole('combobox',{name:'Allowed Manager threads'});
  fireEvent.change(access,{target:{value:'selected'}});
  expect(await slot.findByLabelText('Search threads by title')).toBeTruthy();
  fireEvent.change(slot.getByLabelText('Settings mode'),{target:{value:'normal'}});
  await waitFor(()=>expect(slot.queryByRole('combobox',{name:'Allowed Manager threads'})).toBeNull());
  fireEvent.change(slot.getByLabelText('Settings mode'),{target:{value:'advanced'}});
  expect((await slot.findByRole('combobox',{name:'Allowed Manager threads'}) as HTMLSelectElement).value).toBe('selected');
  slot.lifecycle.unmount();
});

it('adds a project into its named personal editor and preserves that editor across scope changes',async()=>{
  const {slot,routing,configs}=await rootSettings();
  fireEvent.click(slot.getByRole('button',{name:/^Router access \(/}));
  fireEvent.click(await slot.findByRole('button',{name:'Add project'}));
  fireEvent.click(await slot.findByRole('button',{name:'Add Alpha project'}));
  expect(await slot.findByText('Project settings - Alpha project')).toBeTruthy();
  expect(configs.get('p-alpha')?.enabled).toBe(false);
  expect(slot.queryByRole('region',{name:'Common fallback configuration'})).toBeNull();
  expect(routing().projectIds).toEqual(['p-alpha']);
  fireEvent.click(slot.getByRole('button',{name:'Common fallback'}));
  await waitFor(()=>expect(slot.queryByRole('region',{name:'Project configuration'})).toBeNull());
  expect(routing().projectIds).toEqual(['p-alpha']);
  expect(slot.getByRole('region',{name:'Common fallback configuration'})).toBeTruthy();
  fireEvent.click(slot.getByRole('button',{name:'Router access (1)'}));fireEvent.click(await slot.findByRole('button',{name:'Configure Alpha project'}));
  expect(await slot.findByRole('region',{name:'Project configuration'})).toBeTruthy();
  slot.lifecycle.unmount();
});

it('finds a Manager by thread title and retains its selection without manual ID entry',async()=>{
  const {slot}=await rootSettings({mode:'advanced',projectIds:[]});
  fireEvent.change(await slot.findByLabelText('Allowed Manager threads'),{target:{value:'selected'}});
  fireEvent.change(await slot.findByLabelText('Search threads by title'),{target:{value:'API research'}});
  fireEvent.click(await slot.findByRole('button',{name:'Add API research planning'}));
  expect(await slot.findByRole('button',{name:'Remove API research planning'})).toBeTruthy();
  fireEvent.click(slot.getByRole('button',{name:'Save global defaults'}));
  await expectSaved(slot,'Save global defaults');
  expect(slot.inspection.rpcCalls.filter(c=>c.method==='global.save').at(-1)?.input).toMatchObject({allowedManagers:['thread-api'],allowAllRootManagers:false});
  slot.lifecycle.unmount();
});


it('configures two added projects independently and never edits the common fallback through their forms',async()=>{
  const {slot,configs}=await rootSettings({mode:'normal',projectIds:[]});
  fireEvent.click(slot.getByRole('button',{name:'Router access (0)'}));
  for(const [name,id] of [['Alpha project','p-alpha'],['Beta project','p-beta']]){
    fireEvent.click(await slot.findByRole('button',{name:'Add project'}));
    fireEvent.click(await slot.findByRole('button',{name:`Add ${name}`}));
    await slot.findByText(`Project settings - ${name}`);
    fireEvent.click(slot.getByRole('button',{name:'Choose model'}));
    fireEvent.click(await slot.findByRole('button',{name:'Confirm Worker model'}));
    fireEvent.click(slot.getByRole('button',{name:'Save project configuration'}));
    await expectSaved(slot,'Save project configuration');
    expect(projectConfigSchema.parse(configs.get(id)).profiles.RESEARCH.selection?.model).toBe(`model-${id}`);
    fireEvent.click(slot.getByRole('button',{name:'Back to projects'}));
    await slot.findByRole('button',{name:`Configure ${name}`});
  }
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='global.save')).toHaveLength(0);
  expect(slot.queryByRole('switch')).toBeNull();
  fireEvent.click(slot.getByRole('button',{name:'Common fallback'}));
  expect(await slot.findByRole('region',{name:'Common fallback configuration'})).toBeTruthy();
  expect(slot.queryByRole('region',{name:'Project configuration'})).toBeNull();
  slot.lifecycle.unmount();
});


it('uses the Save button alone to show actual unsaved differences and disables it after reverting',async()=>{
  const app=await loadEditorApp();
  const slot=renderSlot(app.settingsSections[0]!,{},{settings:{enabled:true},rpc:{'global.get':()=>emptyGlobalConfig(),'global.save':()=>({saved:true,modelValidated:false})}});
  await slot.findByRole('button',{name:'Save global defaults'});
  const save=slot.getByRole('button',{name:'Save global defaults'}) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(slot.queryByText(/unsaved/i)).toBeNull();expect(slot.queryByText('Delegation on')).toBeNull();
  expect(slot.getByRole('switch',{name:'Use common fallback for other projects'})).toBeTruthy();
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'2'}});
  expect(save.disabled).toBe(false);expect(slot.queryByText(/unsaved/i)).toBeNull();
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'1'}});
  expect(save.disabled).toBe(true);
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'2'}});
  fireEvent.click(save);await expectSaved(slot,'Save global defaults');
  expect(save.disabled).toBe(true);
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='global.save').at(-1)?.input).not.toHaveProperty('enabled');
  slot.lifecycle.unmount();
});

it('does not make a saved model dirty when reloading the catalogue or applying the same native selection',async()=>{
  const selection={providerId:'native',model:'saved-model',reasoningLevel:'low'};
  const app=await loadEditorApp();
  const slot=renderSlot(app.settingsSections[0]!,{},{rpc:{'global.get':()=>({...emptyGlobalConfig(),selection}),'global.modelSeed':()=>({providerId:'other',model:'suggested-model',reasoningLevel:'high'})}});
  await slot.findByRole('button',{name:'Save global defaults'});const save=slot.getByRole('button',{name:'Save global defaults'}) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(slot.getByRole('button',{name:'Reload catalogue'}));
  await waitFor(()=>expect((slot.getByRole('button',{name:'Reload catalogue'}) as HTMLButtonElement).disabled).toBe(false));
  expect((slot.getByLabelText('Model') as HTMLInputElement).value).toBe('saved-model');expect(save.disabled).toBe(true);
  fireEvent.click(slot.getByText('Apply execution selection'));expect(save.disabled).toBe(true);
  fireEvent.change(slot.getByLabelText('Model'),{target:{value:'changed-model'}});fireEvent.click(slot.getByText('Apply execution selection'));
  expect(save.disabled).toBe(false);
  fireEvent.change(slot.getByLabelText('Model'),{target:{value:'saved-model'}});fireEvent.click(slot.getByText('Apply execution selection'));
  expect(save.disabled).toBe(true);slot.lifecycle.unmount();
});

it('keeps Save enabled after a rejected global save and clears a configured fallback only on save',async()=>{
  const app=await loadEditorApp();
  const slot=renderSlot(app.settingsSections[0]!,{},{rpc:{'global.get':()=>({...emptyGlobalConfig(),selection:{providerId:'native',model:'m',reasoningLevel:'low'}}),'global.save':()=>{throw new Error('Save failed.');}}});
  await slot.findByRole('button',{name:'Save global defaults'});
  fireEvent.click(slot.getByRole('button',{name:'Clear common fallback'}));
  const save=slot.getByRole('button',{name:'Save global defaults'}) as HTMLButtonElement;expect(save.disabled).toBe(false);
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='global.save')).toHaveLength(0);
  fireEvent.click(save);await slot.findByRole('alert');expect(save.disabled).toBe(false);
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='global.save').at(-1)?.input).toMatchObject({profiles:{RESEARCH:{selection:null}}});slot.lifecycle.unmount();
});


it('does not render successful load/save/activation logs but still renders validation errors',async()=>{
  const app=await loadEditorApp();
  const slot=renderSlot(app.settingsSections[0]!,{},{settings:{enabled:true},rpc:{'global.get':()=>emptyGlobalConfig(),'global.save':()=>({saved:true,modelValidated:false})}});
  await slot.findByRole('button',{name:'Save global defaults'});
  expect(slot.queryByRole('status')).toBeNull();expect(slot.queryByText(/defaults loaded|mode saved|activated|deactivated|catalogue validation:/i)).toBeNull();
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'2'}});fireEvent.click(slot.getByRole('button',{name:'Save global defaults'}));await expectSaved(slot,'Save global defaults');
  expect(slot.queryByRole('status')).toBeNull();expect(slot.queryByText(/defaults saved|defaults loaded/i)).toBeNull();
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'0'}});fireEvent.click(slot.getByRole('button',{name:'Save global defaults'}));
  expect(await slot.findByRole('alert')).toBeTruthy();slot.lifecycle.unmount();
});

it('renders routing-load errors as alerts without an empty success footer',async()=>{
  const app=await loadPluginApp(()=>import('./app.js'));app.settingsSections[0]!.component=()=>createElement(WorkerSettings);
  const slot=renderSlot(app.settingsSections[0]!,{},{rpc:{'routing.get':()=>{throw new Error('Cannot read routing configuration.');}}});
  expect((await slot.findByRole('alert')).textContent).toBe('Cannot read routing configuration.');
  expect(slot.queryByText(/mode saved/i)).toBeNull();slot.lifecycle.unmount();
});

it('renders mode save errors while retaining the current controls',async()=>{
  const app=await loadPluginApp(()=>import('./app.js'));app.settingsSections[0]!.component=()=>createElement(WorkerSettings);
  const slot=renderSlot(app.settingsSections[0]!,{},{rpc:{'routing.get':()=>({mode:'normal',projectIds:[]}),'global.get':()=>emptyGlobalConfig(),'routing.save':()=>{throw new Error('Cannot save settings mode.');}}});
  fireEvent.change(await slot.findByLabelText('Settings mode'),{target:{value:'advanced'}});
  expect((await slot.findByRole('alert')).textContent).toBe('Cannot save settings mode.');
  expect((slot.getByLabelText('Settings mode') as HTMLSelectElement).value).toBe('normal');
  expect(slot.queryByText(/mode saved/i)).toBeNull();slot.lifecycle.unmount();
});


it('shows a separate fallback switch, preserves its model when disabled and saves only actual changes',async()=>{
  const app=await loadEditorApp();const selection={providerId:'codex',model:'gpt-6-luna',reasoningLevel:'low'};
  const slot=renderSlot(app.settingsSections[0]!,{},{rpc:{'global.get':()=>({...emptyGlobalConfig(),selection}),'global.save':()=>({saved:true,modelValidated:true})}});
  const toggle=await slot.findByRole('switch',{name:'Use common fallback for other projects'});
  const save=slot.getByRole('button',{name:'Save global defaults'}) as HTMLButtonElement;
  expect(toggle.getAttribute('aria-checked')).toBe('false');expect(save.disabled).toBe(true);
  fireEvent.click(toggle);expect(save.disabled).toBe(false);fireEvent.click(save);await expectSaved(slot,'Save global defaults');
  expect(slot.inspection.rpcCalls.filter(c=>c.method==='global.save').at(-1)?.input).toMatchObject({fallbackEnabled:true,profiles:{RESEARCH:{selection}}});
  fireEvent.click(toggle);fireEvent.click(slot.getByRole('button',{name:'Save global defaults'}));await expectSaved(slot,'Save global defaults');
  expect(slot.inspection.rpcCalls.filter(c=>c.method==='global.save').at(-1)?.input).toMatchObject({fallbackEnabled:false,profiles:{RESEARCH:{selection}}});
  expect((slot.getByLabelText('Model') as HTMLInputElement).value).toBe('gpt-6-luna');slot.lifecycle.unmount();
});

it('always offers personal project configuration independently of the common fallback and removes scope controls',async()=>{
  const {slot}=await rootSettings();
  expect(slot.queryByLabelText('Project scope')).toBeNull();
  expect(slot.getByRole('button',{name:'Router access (0)'})).toBeTruthy();
  fireEvent.click(slot.getByRole('button',{name:'Router access (0)'}));fireEvent.click(await slot.findByRole('button',{name:'Add project'}));
  fireEvent.click(await slot.findByRole('button',{name:'Add Alpha project'}));
  expect(await slot.findByText('Project settings - Alpha project')).toBeTruthy();
  expect(slot.getByText('Common fallback is off. Choose a personal Research model for this project.')).toBeTruthy();slot.lifecycle.unmount();
});

async function policySlot(fail=false){
  const app=await loadPluginApp(()=>import('./app.js'));app.settingsSections[0]!.component=()=>createElement(WorkerSettings);let stored=defaultManagerPolicies();
  const slot=renderSlot({...app.settingsSections[0]!,component:ManagerPolicySettings},{},{rpc:{
    'policies.get':()=>stored,'policies.defaults':()=>defaultManagerPolicies(),
    'policies.save':(value:unknown)=>{if(fail)throw new Error('Policy save failed');stored=value as typeof stored;return {saved:true};}
  }});await slot.findByLabelText('Common Manager policy');return slot;
}
it('edits and saves policies, disables unchanged Save and retains error-only feedback',async()=>{
  const slot=await policySlot();const save=slot.getByRole('button',{name:'Save Manager policies'}) as HTMLButtonElement;
  expect(save.disabled).toBe(true);const field=slot.getByLabelText('When to delegate');
  fireEvent.change(field,{target:{value:'Custom research'}});expect(save.disabled).toBe(false);
  fireEvent.change(field,{target:{value:defaultManagerPolicies().research.managerInstructions}});expect(save.disabled).toBe(true);
  fireEvent.change(field,{target:{value:'Custom research'}});fireEvent.click(save);await waitFor(()=>expect(save.disabled).toBe(true));
  expect(slot.inspection.rpcCalls.filter(c=>c.method==='policies.save').at(-1)?.input).toMatchObject({research:{managerInstructions:'Custom research'}});
  expect(slot.queryByRole('status')).toBeNull();fireEvent.click(slot.getByText('Restore default policies'));
  await waitFor(()=>expect((field as HTMLTextAreaElement).value).toBe(defaultManagerPolicies().research.managerInstructions));expect(save.disabled).toBe(false);slot.lifecycle.unmount();
});
it('policy save failure remains visible and preserves draft for correction',async()=>{
  const slot=await policySlot(true);fireEvent.change(slot.getByLabelText('Expected research output'),{target:{value:'My required output'}});
  fireEvent.click(slot.getByText('Save Manager policies'));await slot.findByRole('alert');expect(slot.getByRole('alert').textContent).toBe('Policy save failed');
  expect((slot.getByLabelText('Expected research output') as HTMLTextAreaElement).value).toBe('My required output');slot.lifecycle.unmount();
});

it('renders a bounded task consent form and submits only the explicit Allow once decision',async()=>{
  const submit=vi.fn(async()=>{});
  const app=await loadPluginApp(()=>import('./app.js'));
  const ui=renderSlot({...app.settingsSections[0]!,component:()=>createElement(ResearchConsent,{interaction:{id:'consent',threadId:'manager',title:'Allow?',createdAt:1,expiresAt:null,payload:{task:'<script>fixture</script>',provider:'test-provider',model:'test-model',expectedOutput:'Facts'}},submit,cancel:async()=>{}})},{});
  expect(ui.container.querySelector('script')).toBeNull();expect(ui.getByText('<script>fixture</script>')).toBeTruthy();expect(submit).not.toHaveBeenCalled();
  fireEvent.click(ui.getByRole('button',{name:'Allow once'}));await waitFor(()=>expect(submit).toHaveBeenCalledWith(true));
});

it.each([['auto',/provider reviews/],['accept-edits',/asks you/]])('shows the project name, %s permissions and folded profile instructions before consent',async(permissionMode,text)=>{
  const app=await loadPluginApp(()=>import('./app.js'));
  const payload={task:'Task',projectId:'project-id',projectName:'My project',permissionMode,workerInstructions:'<b>Line 1</b>\nLine 2',profileOutput:'Report first'};
  const ui=renderSlot({...app.settingsSections[0]!,component:()=>createElement(ResearchConsent,{interaction:{id:'consent',threadId:'manager',title:'Allow?',createdAt:1,expiresAt:null,payload},submit:async()=>{},cancel:async()=>{}})},{});
  expect(ui.getByText(/My project/)).toBeTruthy();expect(ui.queryByText(/project-id/)).toBeNull();expect(ui.getByText(text)).toBeTruthy();
  const details=ui.getByText('Profile instructions').closest('details')!;
  expect(details.open).toBe(false);expect(details.textContent).toContain('<b>Line 1</b>\nLine 2');expect(details.textContent).toContain('Report first');expect(details.querySelector('b')).toBeNull();
});

it('saves a project profile override and restores field inheritance without serializing undefined values',async()=>{
  const config=currentProjectConfig('project-a'),app=await loadEditorApp();
  const slot=renderSlot(app.settingsSections[0]!,{},{settings:{testProjectId:'project-a'},rpc:{
    'project.get':()=>({config,inherited:false,globalSelection:null,fallbackEnabled:false,effectiveProfile:{...config.profiles.RESEARCH,maxConcurrentWorkers:3,workerInstructions:'Common instructions'},limitations:[]}),
    'project.save':()=>({saved:true,modelValidated:false}),
  }});
  await slot.findByText('Inherited effective limit: 3');expect(slot.queryByLabelText('Experiment ID')).toBeNull();
  fireEvent.change(slot.getByLabelText('Worker instructions'),{target:{value:'Project instructions'}});
  fireEvent.click(slot.getByRole('button',{name:'Inherit workerInstructions'}));
  fireEvent.change(slot.getByLabelText('Max Concurrent Workers'),{target:{value:'5'}});
  fireEvent.click(slot.getByRole('button',{name:'Save project configuration'}));await expectSaved(slot,'Save project configuration');
  const saved=slot.inspection.rpcCalls.filter(call=>call.method==='project.save').at(-1)?.input as any;
  expect(saved.profiles.RESEARCH.maxConcurrentWorkers).toBe(5);expect(saved.profiles.RESEARCH).not.toHaveProperty('workerInstructions');slot.lifecycle.unmount();
});

it('reconciles only a recorded operation ID and shows bounded cached output while delegation is off',async()=>{
  const app=await loadPluginApp(()=>import('./app.js'));app.settingsSections[0]!.component=()=>createElement(WorkerSettings);
  const slot=renderSlot({...app.settingsSections[0]!,component:RunDiagnostics},{},{settings:{enabled:false},rpc:{
    'runs.list':()=>[{id:'recorded-id',managerId:'manager-a',workerId:'worker-a',executionState:'unknown',resultState:'pending',result:'x'.repeat(13000),diagnostic:'Needs reconciliation'}],
    'runs.reconcile':()=>'{"status":"error"}',
  }});
  await slot.findByText('Needs reconciliation');expect(slot.container.querySelector('pre')!.textContent!.length).toBeLessThan(12100);
  fireEvent.click(slot.getByRole('button',{name:'Reconcile state'}));
  await waitFor(()=>expect(slot.inspection.rpcCalls.filter(call=>call.method==='runs.reconcile')).toEqual([{method:'runs.reconcile',input:{id:'recorded-id'}}]));
  slot.lifecycle.unmount();
});
it('names the fallback model, the base model and the reason in the permission request',async()=>{
  const app=await loadPluginApp(()=>import('./app.js'));
  const payload={task:'Work',profileName:'Coder',provider:'claude-code',model:'claude-sonnet-5-6',reasoning:'low',baseProvider:'codex',baseModel:'gpt-6.2-sol',fallbackReason:'credits'};
  const ui=renderSlot({...app.settingsSections[0]!,component:()=>createElement(ResearchConsent,{interaction:{id:'consent',threadId:'manager',title:'Allow?',createdAt:1,expiresAt:null,payload},submit:async()=>{},cancel:async()=>{}})} as any,{});
  const rows=Object.fromEntries([...ui.container.querySelectorAll('dt')].map(term=>[term.textContent,term.nextElementSibling!.textContent]));
  expect(rows).toMatchObject({'Fallback model':'claude-code / claude-sonnet-5-6','Base model':'codex / gpt-6.2-sol','Why the fallback model':'gpt-6.2-sol has run out of credits'});
  expect(rows).not.toHaveProperty('Model');
});
