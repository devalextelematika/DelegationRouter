// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,fireEvent,waitFor,within} from '@testing-library/react';
import {createElement} from 'react';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {loadPluginApp,renderSlot} from '@get-bb/plugin-sdk/testing/app';
import {ProfileCatalogueSettings} from './profile-settings.js';
import {profile} from './catalogue-fixture.js';
import {definitionSchema,freshMetadata,type UnifiedRecord as ProfileRecord} from './unified-contracts.js';
import {randomUUID} from 'node:crypto';

afterEach(cleanup);

function record(code:string,name:string):ProfileRecord{
  return {profile:definitionSchema.parse({...profile(code),schemaVersion:2,profileId:randomUUID(),code,name,selection:null}),settings:{enabled:false,projects:{mode:'selected',ids:[]},consentMode:'PREAUTHORIZED'},revision:1,metadata:freshMetadata()};
}

async function fixture(initial=[record('REVIEW','Source review'),record('DOCS','Documentation')],options:{updateError?:string;updateGate?:Promise<void>}={}){
  const records=new Map(initial.map(value=>[value.profile.code,value]));
  const find=(id:string)=>records.get(id)??[...records.values()].find(value=>value.profile.profileId===id);
  const app=await loadPluginApp(()=>import('./app.js'));
  const rpc={
    'profiles.list':()=>({items:[...records.values()].map(value=>({profileId:value.profile.profileId,code:value.profile.code,name:value.profile.name,revision:value.revision,enabled:value.settings.enabled,valid:true,diagnostic:null,origin:value.metadata.origin,selection:value.profile.selection,projectScope:{mode:value.settings.projects.mode,count:value.settings.projects.ids.length}})),nextCursor:null}),
    'profiles.get':({profileId}:any)=>structuredClone(find(profileId)),
    'profiles.vendors':()=>[],
    'profiles.status':()=>[...records.values()].map(value=>({profileId:value.profile.profileId,projects:0,reason:value.settings.enabled?'not_assigned':value.profile.selection?'profile_off':'model_not_configured'})),
    'profiles.readiness':()=>({modelReady:false,readinessCode:'model_not_configured',validationContext:'BB catalogue context',projectAccess:'not_evaluated',enabled:false}),
    'profiles.create':(input:any)=>{
      const value=record(input.code,input.name);value.profile={...input,profileId:value.profile.profileId};
      records.set(value.profile.code,value);return structuredClone(value);
    },
    'profiles.update':async(input:any)=>{
      if(options.updateGate)await options.updateGate;
      if(options.updateError)throw new Error(options.updateError);
      const current=find(input.profileId)!;
      if(current.revision!==input.expectedRevision)throw new Error('revision_conflict');
      const value={...current,profile:input.profile,settings:input.settings,revision:current.revision+1};
      records.set(current.profile.code,value);return {record:structuredClone(value),validationContext:null};
    },
    'profiles.import':({jsonText}:any)=>{
      const parsed=JSON.parse(jsonText),code=parsed.schemaVersion===1?parsed.profileId:parsed.code,value=record(code,parsed.name);value.profile=definitionSchema.parse({...parsed,schemaVersion:2,profileId:parsed.schemaVersion===1?value.profile.profileId:parsed.profileId,code});
      records.set(code,value);return structuredClone(value);
    },
    'profiles.export':({profileId}:any)=>find(profileId)!.profile,
    'projects.search':()=>[],
  };
  const panel=app.navPanels.find(value=>value.id==='profiles')!;
  const slot=renderSlot(panel,{subPath:''},{rpc,context:{projectId:null,threadId:null}});
  await waitFor(()=>expect(slot.queryByText('Loading profiles...')).toBeNull());
  return {slot,records,app,rpc};
}

/** The switches of the library table change only after the question beside them. */
function flip(slot:ReturnType<typeof renderSlot>,name:string){
  fireEvent.click(slot.getByRole('switch',{name}));
  fireEvent.click(within(slot.getByRole('dialog',{name:/Source review/})).getByRole('button',{name:/^(Enable|Disable|Connect|Disconnect)$/}));
}

// Optional static captures from the real rendered component for offline visual QA.
function capture(slot:ReturnType<typeof renderSlot>,name:string){
  const output=process.env.ROUTER_PROFILE_PREVIEW;
  if(!output)return;
  mkdirSync(output,{recursive:true});
  const clone=document.body.cloneNode(true) as HTMLElement;
  document.querySelectorAll('input,textarea,select').forEach((element,index)=>{
    const source=element as HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement;
    const target=clone.querySelectorAll('input,textarea,select')[index]!;
    if(source.tagName==='TEXTAREA')target.textContent=source.value;
    else if(source.tagName==='SELECT')Array.from(target.children).forEach(option=>option.toggleAttribute('selected',(option as HTMLOptionElement).value===source.value));
    else target.setAttribute('value',source.value);
  });
  const css=readFileSync(join(process.cwd(),'dist','app.css'),'utf8');
  writeFileSync(join(output,`${name}.html`),`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Delegation Router offline UI fixture</title><style>@layer theme,base,components,utilities;${css}</style><style>:root{--radius:.5rem;--background:#fff;--foreground:#18181b;--muted:#f4f4f5;--muted-foreground:#52525b;--border:#e4e4e7;--input:#d4d4d8;--ring:#71717a;--destructive:#b91c1c;--state-hover:#f4f4f5;font-family:system-ui,sans-serif;color:var(--foreground);background:var(--background)}@layer base{*{box-sizing:border-box;margin:0;padding:0;border:0 solid}body{margin:0}button,input,textarea,select{font:inherit;color:inherit}button{background:transparent}}</style></head><body data-bb-plugin="delegation-router">${clone.innerHTML}</body></html>`);
  expect(slot.inspection.rpcCalls.every(call=>call.method.startsWith('profiles.') || call.method==='projects.search')).toBe(true);
}

it('registers a standalone navigation page while preserving the Settings and consent registrations',async()=>{
  const f=await fixture();
  expect(f.app.navPanels).toMatchObject([{id:'profiles',path:'profiles',title:'Delegation Router',icon:'GitBranch'},{id:'activity',path:'activity',title:'Agent activity map',icon:'GitBranch',experimental_hideFromNavigation:true}]);
  expect(f.app.settingsSections).toHaveLength(1);
  expect(f.app.settingsSections[0]).toMatchObject({id:'worker-model',title:'Delegation Router'});
  await f.slot.findByRole('heading',{name:'Subagent profiles',level:1});
  expect(f.slot.queryByRole('button',{name:'Open built-in RESEARCH settings'})).toBeNull();
  expect(f.slot.inspection.rpcCalls.map(call=>call.method)).toEqual(['profiles.list','profiles.status','profiles.vendors']);
  capture(f.slot,'library');
});

it('places draft activation before Profile settings and saves it only on explicit editor save',async()=>{
  const {slot,records}=await fixture();fireEvent.click(slot.getByRole('button',{name:'Edit Source review'}));
  const toggle=await slot.findByRole('switch',{name:'Enable this profile'}),heading=slot.getByRole('heading',{name:'Profile settings'});
  expect(toggle.compareDocumentPosition(heading)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(toggle);expect(toggle.getAttribute('aria-checked')).toBe('true');expect(records.get('REVIEW')!.settings.enabled).toBe(false);
  fireEvent.click(slot.getByRole('button',{name:'Save profile'}));
  await waitFor(()=>expect(records.get('REVIEW')!.settings.enabled).toBe(true));
  await slot.findByRole('switch',{name:'Disable Source review'});
  capture(slot,'status-editor');
  expect(slot.queryByRole('button',{name:'Project overrides'})).toBeNull();
  fireEvent.click(slot.getByRole('button',{name:/^Where it works/}));
  expect(slot.getByRole('switch',{name:'All projects'})).toBeTruthy();
});

it('toggles saved Status in either direction without opening an editor or changing the base and scope',async()=>{
  const value=record('REVIEW','Source review');value.settings.projects={mode:'all',ids:[]};
  const original=structuredClone(value),{slot,records}=await fixture([value]);
  flip(slot,'Enable Source review');
  await slot.findByRole('switch',{name:'Disable Source review'});
  expect(records.get('REVIEW')!.profile).toEqual(original.profile);expect(records.get('REVIEW')!.settings).toEqual({...original.settings,enabled:true});
  expect(slot.queryByRole('region',{name:'Profile workspace'})).toBeNull();
  capture(slot,'status-library');
  flip(slot,'Disable Source review');await slot.findByRole('switch',{name:'Enable Source review'});
  expect(records.get('REVIEW')!.settings).toEqual(original.settings);
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='profiles.update').map(call=>call.input)).toMatchObject([{expectedRevision:1,settings:{enabled:true},editorContext:{}},{expectedRevision:2,settings:{enabled:false},editorContext:{}}]);
});

it('protects a dirty editor from Status changes and updates its saved activation after explicit discard',async()=>{
  const {slot,records}=await fixture();fireEvent.click(slot.getByRole('button',{name:'Edit Source review'}));await slot.findByLabelText('Profile name');
  fireEvent.change(slot.getByLabelText('Profile name'),{target:{value:'Unsaved name'}});
  flip(slot,'Enable Source review');expect(slot.getByText('Keep your unsaved changes?')).toBeTruthy();
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='profiles.update')).toHaveLength(0);
  fireEvent.click(slot.getByRole('button',{name:'Continue editing'}));expect((slot.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Unsaved name');
  flip(slot,'Enable Source review');fireEvent.click(slot.getByRole('button',{name:'Discard changes'}));
  await waitFor(()=>expect(records.get('REVIEW')!.settings.enabled).toBe(true));
  await waitFor(()=>expect((slot.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Source review'));
  expect(slot.getByRole('switch',{name:'Enable this profile'}).getAttribute('aria-checked')).toBe('true');
});

it('refuses a stale Status click without submitting a newer record over the clicked revision',async()=>{
  const {slot,records}=await fixture();records.get('REVIEW')!.revision=2;
  flip(slot,'Enable Source review');
  await slot.findByText('This profile was changed in another editor. Your unsaved changes are still here.');
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='profiles.update')).toHaveLength(0);expect(records.get('REVIEW')!.settings.enabled).toBe(false);
});

it('keeps Status unchanged on activation refusal and blocks repeated mutations while the request is pending',async()=>{
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  const {slot,records}=await fixture(undefined,{updateError:'model_not_configured',updateGate:gate});
  const toggle=slot.getByRole('switch',{name:'Enable Source review'});flip(slot,'Enable Source review');
  await waitFor(()=>expect((toggle as HTMLButtonElement).disabled).toBe(true));expect(toggle.getAttribute('aria-checked')).toBe('false');
  release();await slot.findByText('model_not_configured');
  await waitFor(()=>expect((toggle as HTMLButtonElement).disabled).toBe(false));expect(records.get('REVIEW')!.settings.enabled).toBe(false);
  capture(slot,'status-refusal');
});

it('filters the library by name and ID without clearing the editor',async()=>{
  const {slot}=await fixture();
  fireEvent.click(slot.getByRole('button',{name:'Edit Source review'}));
  await slot.findByLabelText('Profile name');
  fireEvent.change(slot.getByLabelText('Find a profile'),{target:{value:'docs'}});
  expect(slot.queryByRole('button',{name:'Edit Source review'})).toBeNull();
  expect(slot.getByRole('button',{name:'Edit Documentation'})).toBeTruthy();
  expect((slot.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Source review');
  fireEvent.change(slot.getByLabelText('Find a profile'),{target:{value:'missing'}});
  expect(slot.getByText('No profiles match your search or filter.')).toBeTruthy();
});

it('register table shows saved base values without opening records and exposes actions from a compact menu',async()=>{
  const initial=[record('RESEARCH','Research'),record('CODING','Coding'),record('EVIDENCE','Evidence'),record('REVIEW','Source review'),record('DOCS','Documentation'),record('MY_RESEARCH','My Research')];
  for(const value of initial.slice(0,3))value.metadata.origin='vendor';
  initial[0]!.profile.selection={providerId:'test-provider',model:'Saved model',reasoningLevel:'low'};initial[0]!.settings.enabled=true;initial[0]!.settings.projects={mode:'all',ids:[]};
  initial[3]!.profile.selection={providerId:'test-provider',model:'Review model',reasoningLevel:'high'};initial[3]!.settings.projects={mode:'selected',ids:['one','two']};
  const {slot}=await fixture(initial),table=slot.getByRole('table',{name:'Profile library'});
  expect(within(table).getAllByRole('row')).toHaveLength(7);expect(within(table).getByText('Saved model')).toBeTruthy();expect(within(table).getByText('All projects')).toBeTruthy();expect(within(table).getAllByRole('switch',{name:/All projects for/}).length).toBeGreaterThan(0);
  expect(slot.inspection.rpcCalls.map(call=>call.method)).toEqual(['profiles.list','profiles.status','profiles.vendors']);expect(slot.queryByRole('region',{name:'Profile workspace'})).toBeNull();capture(slot,'register-library');
  fireEvent.click(slot.getByRole('button',{name:'Edit Coding'}));await slot.findByRole('region',{name:'Profile workspace'});await waitFor(()=>expect(slot.queryByText('Searching...')).toBeNull());capture(slot,'register-editor');
  fireEvent.click(slot.getByRole('button',{name:'Close profile workspace'}));fireEvent.click(slot.getByRole('button',{name:'Actions Coding'}));await slot.findByRole('menu',{name:'Actions for Coding'});capture(slot,'register-menu');
  fireEvent.keyDown(slot.getByRole('menuitem',{name:'Edit Coding'}),{key:'Escape'});expect(slot.queryByRole('menu')).toBeNull();expect(slot.queryByRole('region',{name:'Profile workspace'})).toBeNull();
});

it('register action menu supports arrow keys and Escape restores focus without closing the editor',async()=>{
  const {slot}=await fixture();fireEvent.click(slot.getByRole('button',{name:'Edit Source review'}));await slot.findByLabelText('Profile name');
  const trigger=slot.getByRole('button',{name:'Actions Documentation'});await waitFor(()=>expect((trigger as HTMLButtonElement).disabled).toBe(false));fireEvent.click(trigger);const edit=slot.getByRole('menuitem',{name:'Edit Documentation'});expect(document.activeElement).toBe(edit);
  fireEvent.keyDown(edit,{key:'ArrowDown'});expect(document.activeElement).toBe(slot.getByRole('menuitem',{name:'Statistics Documentation'}));
  fireEvent.keyDown(document.activeElement!,{key:'ArrowDown'});expect(document.activeElement).toBe(slot.getByRole('menuitem',{name:'Clone Documentation'}));
  fireEvent.keyDown(document.activeElement!,{key:'End'});expect(document.activeElement).toBe(slot.getByRole('menuitem',{name:'Delete Documentation'}));
  fireEvent.keyDown(document.activeElement!,{key:'Escape'});expect(slot.queryByRole('menu')).toBeNull();expect(document.activeElement).toBe(trigger);expect(slot.getByRole('region',{name:'Profile workspace'})).toBeTruthy();
  fireEvent.click(trigger);expect(slot.getByRole('menu')).toBeTruthy();fireEvent(window,new Event('resize'));expect(slot.queryByRole('menu')).toBeNull();
});

it('register drawer Escape protects the draft, focuses the choice and returns to the row after explicit discard',async()=>{
  const {slot,records}=await fixture();const trigger=slot.getByRole('button',{name:'Edit Source review'});fireEvent.click(trigger);const workspace=await slot.findByRole('region',{name:'Profile workspace'});expect(document.activeElement).toBe(workspace);
  fireEvent.change(slot.getByLabelText('Profile name'),{target:{value:'Unsaved register edit'}});fireEvent.keyDown(window,{key:'Escape'});
  expect(slot.getByText('Keep your unsaved changes?')).toBeTruthy();expect(document.activeElement).toBe(slot.getByRole('button',{name:'Continue editing'}));capture(slot,'register-dirty-guard');
  fireEvent.click(slot.getByRole('button',{name:'Continue editing'}));expect((slot.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Unsaved register edit');
  fireEvent.click(slot.getByRole('button',{name:'Close profile workspace'}));fireEvent.click(slot.getByRole('button',{name:'Discard changes'}));
  expect(slot.queryByRole('region',{name:'Profile workspace'})).toBeNull();expect(document.activeElement).toBe(trigger);expect(records.get('REVIEW')!.profile.name).toBe('Source review');
});

it('protects unsaved changes on switch and close, and removes the unload guard after saving',async()=>{
  const {slot,records}=await fixture();
  fireEvent.click(slot.getByRole('button',{name:'Edit Source review'}));
  await slot.findByLabelText('Profile name');
  fireEvent.change(slot.getByLabelText('Profile name'),{target:{value:'Edited role'}});
  const dirtyUnload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(dirtyUnload);expect(dirtyUnload.defaultPrevented).toBe(true);
  fireEvent.click(slot.getByRole('button',{name:'Edit Documentation'}));
  expect(slot.getByText('Keep your unsaved changes?')).toBeTruthy();
  fireEvent.click(slot.getByRole('button',{name:'Continue editing'}));
  expect((slot.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Edited role');
  fireEvent.click(slot.getByRole('button',{name:'Save profile'}));
  await waitFor(()=>expect(records.get('REVIEW')!.profile.name).toBe('Edited role'));
  await waitFor(()=>expect((slot.getByRole('button',{name:'Save profile'}) as HTMLButtonElement).disabled).toBe(true));
  const savedUnload=new Event('beforeunload',{cancelable:true});window.dispatchEvent(savedUnload);expect(savedUnload.defaultPrevented).toBe(false);
  fireEvent.change(slot.getByLabelText('Profile name'),{target:{value:'Unsaved again'}});
  fireEvent.click(slot.getByRole('button',{name:'Close profile workspace'}));
  fireEvent.click(slot.getByRole('button',{name:'Discard changes'}));
  expect(slot.queryByLabelText('Profile name')).toBeNull();
  expect(records.get('REVIEW')!.profile.name).toBe('Edited role');
});

it('creates and imports disabled profiles through the same catalogue API',async()=>{
  const {slot,records}=await fixture([]);
  fireEvent.click(slot.getByRole('button',{name:'Create profile'}));
  for(const [label,value] of [['Profile code','WRITER'],['Profile name','Documentation writer'],['Description','Write concise documentation'],['Worker instructions','Use the provided source only'],['Profile expected output','A short Markdown document']])fireEvent.change(slot.getByLabelText(label),{target:{value}});
  capture(slot,'new-profile');
  fireEvent.click(slot.getByRole('button',{name:'Create disabled profile'}));
  await slot.findByText(/Created OFF/);
  expect(records.get('WRITER')!.settings.enabled).toBe(false);
  fireEvent.click(slot.getByRole('button',{name:'Import profile'}));
  fireEvent.change(slot.getByLabelText('Profile text'),{target:{value:JSON.stringify(profile('IMPORTED'))}});
  fireEvent.click(slot.getByRole('button',{name:'Import as disabled profile'}));
  await slot.findByText(/Imported OFF/);
  expect(records.get('IMPORTED')!.settings.enabled).toBe(false);
  expect(records.get('IMPORTED')!.settings.projects).toEqual({mode:'selected',ids:[]});
});

it('retains a stale page draft when Settings saved a newer revision',async()=>{
  const f=await fixture(),page=f.slot;
  fireEvent.click(page.getByRole('button',{name:'Edit Source review'}));await page.findByLabelText('Profile name');
  const settings=renderSlot({...f.app.settingsSections[0]!,component:()=>createElement(ProfileCatalogueSettings,{onResearch:()=>{},onProjects:()=>{}})},{},{rpc:f.rpc});
  const editor=within(settings.container);
  await editor.findByRole('button',{name:'Edit Source review'});
  fireEvent.click(editor.getByRole('button',{name:'Edit Source review'}));await editor.findByLabelText('Profile name');
  fireEvent.change(editor.getByLabelText('Profile name'),{target:{value:'Saved in Settings'}});
  fireEvent.click(editor.getByRole('button',{name:'Save profile'}));
  await waitFor(()=>expect(f.records.get('REVIEW')!.revision).toBe(2));
  settings.lifecycle.unmount();
  fireEvent.change(page.getByLabelText('Profile name'),{target:{value:'Stale page edit'}});
  fireEvent.click(page.getByRole('button',{name:'Save profile'}));
  await page.findByText('This profile was changed in another editor. Your unsaved changes are still here.');
  expect(f.records.get('REVIEW')!.profile.name).toBe('Saved in Settings');
  expect((page.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Stale page edit');
  await waitFor(()=>expect(page.queryByText('Searching...')).toBeNull());
  capture(page,'revision-conflict');
  fireEvent.click(page.getByRole('button',{name:'Edit Source review'}));
  expect(page.getByText('Keep your unsaved changes?')).toBeTruthy();
  fireEvent.click(page.getByRole('button',{name:'Discard changes'}));
  await waitFor(()=>expect((page.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Saved in Settings'));
  expect(page.queryByText('This profile was changed in another editor. Your unsaved changes are still here.')).toBeNull();
});

it('toggles All projects in the registry independently of profile activation',async()=>{
  const value=record('REVIEW','Source review'),{slot,records}=await fixture([value]);
  const toggle=()=>slot.getByRole('switch',{name:'All projects for Source review'});
  flip(slot,'All projects for Source review');
  await waitFor(()=>expect(toggle().getAttribute('aria-checked')).toBe('true'));
  expect(records.get('REVIEW')!.settings.enabled).toBe(value.settings.enabled);
  flip(slot,'All projects for Source review');
  await waitFor(()=>expect(toggle().getAttribute('aria-checked')).toBe('false'));
});

it('opens in English whatever language BB uses, and switches to Russian and back on the Settings tab only',async()=>{
  const {app,rpc}=await fixture();cleanup();
  const panel=app.navPanels[0]!,saved:unknown[]=[];let refuse=false;
  const calls={...rpc,'runs.page':()=>[],'router.set':(input:unknown)=>{if(refuse)throw new Error('offline');saved.push(input);return true;},'routing.get':()=>({mode:'normal',projectIds:[]})};
  const open=(settings:Record<string,string|boolean>)=>renderSlot(panel,{subPath:''},{rpc:calls,settings:{enabled:true,...settings}});
  document.documentElement.lang='ru';
  try{
    // 'auto' was the default before rc.14.
    for(const settings of [{},{language:'auto'},{language:'en'}] as Record<string,string>[]){
      const slot=open(settings);await slot.findByRole('heading',{name:'Subagent profiles',level:1});
      expect(slot.queryByRole('group',{name:'Language'})).toBeNull();fireEvent.click(slot.getByRole('button',{name:'Settings'}));
      const group=within(slot.getByRole('group',{name:'Language'}));
      expect(group.getAllByRole('button').map(button=>[button.textContent,button.getAttribute('aria-pressed')])).toEqual([['English','true'],['Русский','false']]);
      fireEvent.click(group.getByRole('button',{name:'English'}));cleanup();
    }
    expect(saved).toEqual([]);
    const english=open({language:'en'});fireEvent.click(await english.findByRole('button',{name:'Settings'}));fireEvent.click(await english.findByRole('button',{name:'Русский'}));
    await waitFor(()=>expect(saved).toEqual([{language:'ru'}]));
    refuse=true;fireEvent.click(english.getByRole('button',{name:'Русский'}));await english.findByText(/offline/);refuse=false;cleanup();
  }finally{document.documentElement.lang='';}
  const slot=open({language:'ru'});
  await slot.findByRole('heading',{name:'Профили субагентов',level:1});await slot.findByText('Source review');
  for(const tab of ['Проекты','Запуски','Профили','Настройки']){fireEvent.click(await slot.findByRole('button',{name:tab}));expect(!!slot.queryByRole('group',{name:'Язык'})).toBe(tab==='Настройки');}
  fireEvent.click(slot.getByRole('button',{name:'English'}));await waitFor(()=>expect(saved).toEqual([{language:'ru'},{language:'en'}]));
  const settings=renderSlot(app.settingsSections[0]!,{},{settings:{enabled:false,language:'ru'}});
  await settings.findByRole('button',{name:'Открыть Delegation Router'});
});

it('keeps Research settings out of the active access and policy editors in both languages',async()=>{
 const {app,rpc}=await fixture();cleanup();
 const {defaultManagerPolicies}=await import('./manager-policies.js');
 for(const language of ['ru','en']){
  const ru=language==='ru';
  const slot=renderSlot(app.navPanels[0]!,{subPath:''},{settings:{enabled:true,language},rpc:{...rpc,
   'routing.get':()=>({mode:'advanced',projectIds:[]}),
   'access.get':()=>({all:true,ids:[],token:'test'}),
   'policies.get':()=>defaultManagerPolicies(),
  }});
  fireEvent.click(await slot.findByRole('button',{name:ru?'Настройки':'Settings'}));
  await slot.findByRole('button',{name:ru?'Сохранить права доступа':'Save access'});
  expect(slot.queryByText(/Common fallback|Общие резервные настройки/)).toBeNull();
  await slot.findByLabelText(ru?'Общие инструкции оркестратору':'Common Manager policy');
  expect(slot.queryByText(/Enable Research policy|Включить правила исследования/)).toBeNull();
  cleanup();
 }
});

it('saves the activity map switch on the Settings tab apart from delegation',async()=>{
  const {app,rpc}=await fixture();cleanup();
  const {defaultManagerPolicies}=await import('./manager-policies.js');
  let answer:()=>Promise<boolean>=async()=>true;
  const open=async(settings?:Record<string,string|boolean>)=>{
    const slot=renderSlot(app.navPanels[0]!,{subPath:''},{settings,rpc:{...rpc,'router.set':()=>answer(),'routing.get':()=>({mode:'advanced',projectIds:[]}),'access.get':()=>({all:true,ids:[],token:'test'}),'policies.get':()=>defaultManagerPolicies()}});
    fireEvent.click(await slot.findByRole('button',{name:'Settings'}));
    return {slot,toggle:await slot.findByRole('switch',{name:'Agent activity map'}) as HTMLButtonElement};
  };
  const loading=await open();
  expect(loading.toggle.disabled).toBe(true);cleanup();
  const off=await open({enabled:true,language:'en',activityMap:false});
  expect(off.toggle.getAttribute('aria-checked')).toBe('false');cleanup();

  const {slot,toggle}=await open({enabled:false,language:'en'});
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(slot.getByText('Shows who works and what was done. It does not affect Workers or token use.').id).toBe(toggle.getAttribute('aria-describedby'));
  let fail!:(error:Error)=>void;answer=()=>new Promise((_,reject)=>{fail=reject;});
  fireEvent.click(toggle);
  await waitFor(()=>expect(toggle.disabled).toBe(true));
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='router.set').map(call=>call.input)).toEqual([{activityMap:false}]);
  await waitFor(()=>expect(fail).toBeTypeOf('function'));fail(new Error('save refused'));
  expect((await slot.findByRole('alert')).textContent).toContain('save refused');
  expect(toggle.disabled).toBe(false);
});

const run=(patch:Record<string,unknown>={})=>({id:'task-1',managerId:'manager-1',managerTitle:'Order form',workerId:'worker-1',name:'Review',created:'2026-01-01 10:00:00',updated:'2026-01-01 14:30:00',finished:Date.UTC(2026,0,1,13,47,5),state:'finished',resultState:'valid',diagnostic:null,issued:false,result:null,...patch});
async function openRuns(rows:unknown[],rpc:Record<string,(input:any)=>unknown>={},options:{language?:string;props?:Record<string,string>;clipboard?:boolean}={}){
  const f=await fixture();cleanup();
  const slot=renderSlot(f.app.navPanels[0]!,{subPath:'runs',...options.props},{settings:{enabled:true,language:options.language??'en'},rpc:{...f.rpc,'runs.page':()=>rows,...rpc}});
  await slot.findByRole('table',{name:options.language==='ru'?'Запуски':'Runs'});
  const actions=(name:string)=>{fireEvent.click(slot.getByRole('button',{name:new RegExp('^(Actions|Действия) '+name)}));return slot.getAllByRole('menuitem').map(item=>item.textContent);};
  return {slot,actions};
}
it('shows each run as one table row with a plain state, the chat name and a readable duration',async()=>{
  const rows=[
    run(),run({id:'2',name:'Coder',issued:true}),run({id:'3',name:'Tester',resultState:'pending'}),
    run({id:'4',name:'Researcher',workerId:null,finished:null,state:'not_started',resultState:'error',diagnostic:'Confirmed pre-dispatch refusal: profile_capacity_reached',managerTitle:null}),
    run({id:'5',name:'Verifier',finished:null,state:'unknown',resultState:'pending',diagnostic:'provider said: quota'}),
  ];
  const {slot}=await openRuns(rows);
  const cells=()=>slot.getAllByRole('row').slice(1).map(row=>[...row.querySelectorAll('td')].filter((_,index)=>[0,1,2,4].includes(index)).map(cell=>cell.textContent));
  expect(cells()).toEqual([
    ['Review','Result ready','Order form','3 h 47 min'],['Coder','Result delivered','Order form','3 h 47 min'],
    ['Tester','Finished, result not read','Order form','3 h 47 min'],
    ['Researcher','Not startedNo free Worker slots.','Chat not found','–'],['Verifier','State needs a checkprovider said: quota','Order form','–'],
  ]);
  expect(slot.container.textContent).not.toMatch(/manager-1|worker-1|task-1/);cleanup();
  const russian=await openRuns(rows,{},{language:'ru'});
  expect(russian.slot.getByText('Нет свободных мест.')).toBeTruthy();expect(russian.slot.getAllByText('3 ч 47 мин')).toHaveLength(3);
});
it('opens the chats of a run beside the page and offers only the actions that apply',async()=>{
  const {slot,actions}=await openRuns([run(),run({id:'2',name:'Coder',state:'running',resultState:'pending'}),run({id:'3',name:'Tester',workerId:null,state:'not_started',resultState:'error'})]);
  expect(actions('Tester')).toEqual(['Open Manager beside','Copy identifier']);fireEvent.keyDown(document.activeElement!,{key:'Escape'});
  expect(actions('Coder')).toEqual(['Open Worker beside','Open Manager beside','Reconcile state','Copy identifier']);fireEvent.keyDown(document.activeElement!,{key:'Escape'});
  expect(actions('Review')).toEqual(['Show result','Open Worker beside','Open Manager beside','Copy identifier']);
  fireEvent.click(slot.getByRole('menuitem',{name:'Open Worker beside'}));
  actions('Review');fireEvent.click(slot.getByRole('menuitem',{name:'Open Manager beside'}));
  expect(slot.inspection.navigateCalls).toEqual([{method:'toThread',threadId:'worker-1',options:{split:true}},{method:'toThread',threadId:'manager-1',options:{split:true}}]);
});
it('shows the result under its run without leaving the page and names a failed read',async()=>{
  let answer=JSON.stringify({status:'completed',output:'All checks passed.',error:null});const read:string[]=[];
  const {slot,actions}=await openRuns([run({resultState:'pending'})],{'runs.reconcile':({id}:any)=>{read.push(id);return answer;}});
  actions('Review');fireEvent.click(slot.getByRole('menuitem',{name:'Show result'}));
  expect((await slot.findByRole('region',{name:'Result: Review'})).textContent).toContain('All checks passed.');
  expect(read).toEqual(['task-1']);expect(slot.inspection.navigateCalls).toEqual([]);
  await waitFor(()=>expect((slot.getByRole('button',{name:/^Actions Review/}) as HTMLButtonElement).disabled).toBe(false));
  expect(actions('Review')[0]).toBe('Hide result');fireEvent.click(slot.getByRole('menuitem',{name:'Hide result'}));
  expect(slot.queryByRole('region',{name:'Result: Review'})).toBeNull();
  answer=JSON.stringify({status:'error',output:null,error:{code:'worker_unverified',message:'worker_active'}});
  actions('Review');fireEvent.click(slot.getByRole('menuitem',{name:'Show result'}));
  expect((await slot.findByRole('alert')).textContent).toBe('Review: The Worker is still working.');
});
it('keeps the place in the run list in the address and returns to it',async()=>{
  const asked:unknown[]=[],rows=Array.from({length:21},(_,i)=>run({id:String(i),name:'Run '+i}));
  const {slot}=await openRuns([],{'runs.page':input=>{asked.push(input);return rows;}},{props:{experimental_search:'?from=20&attention=1'}});
  expect(asked).toEqual([{offset:20,attention:true}]);expect(slot.queryByText('Run 20')).toBeNull();
  fireEvent.click(slot.getByRole('button',{name:'Next'}));await waitFor(()=>expect(asked.at(-1)).toEqual({offset:40,attention:true}));
  fireEvent.click(slot.getByRole('checkbox',{name:'Needs attention'}));await waitFor(()=>expect(asked.at(-1)).toEqual({offset:0,attention:false}));
  fireEvent.click(slot.getByRole('button',{name:'Profiles'}));await slot.findByRole('table',{name:'Profile library'});
  fireEvent.click(slot.getByRole('button',{name:'Runs'}));
  const at=(search:string)=>({method:'toPluginPanel',path:'profiles',options:{subPath:'runs',replace:true,experimental_search:search}});
  expect(slot.inspection.navigateCalls).toEqual([at('from=40&attention=1'),at(''),{method:'toPluginPanel',path:'profiles',options:{replace:true}},at('')]);
});
it('has a Russian text for every run state and reason',async()=>{
  const {runReasons,runState}=await import('./run-text.js');const {useTranslate}=await import('./language.js');
  const states=['reserved','starting','running','unknown','not_started','legacy_unresolved','finished'].flatMap(state=>['pending','valid','error'].flatMap(resultState=>[true,false].map(issued=>runState({state,resultState,issued}).text)));
  const texts=[...new Set([...states,...Object.values(runReasons)])];
  const Probe=()=>{const t=useTranslate();return createElement('ul',null,texts.map(text=>createElement('li',{key:text},t(text))));};
  const shown=[...renderSlot({component:Probe} as any,{},{settings:{language:'ru'}}).container.querySelectorAll('li')].map(item=>item.textContent!);
  expect(shown.filter(text=>!/[А-Яа-я]/.test(text))).toEqual([]);
});
it('says under the state that the fallback model worked and why',async()=>{
  const rows=[run(),run({id:'2',name:'Coder',model:'claude-sonnet-5-6',fallback:{model:'gpt-6.2-sol',reason:'limit'}})];
  const {slot}=await openRuns(rows);
  expect(slot.getAllByText(/^Fallback model/)).toHaveLength(1);expect(slot.getByText('Fallback model claude-sonnet-5-6: gpt-6.2-sol has used up its limit')).toBeTruthy();cleanup();
  const russian=await openRuns(rows,{},{language:'ru'});
  expect(russian.slot.getByText('Запасная модель claude-sonnet-5-6: у gpt-6.2-sol кончился лимит')).toBeTruthy();
});
it('names the fallback model quietly under the model, only where there is one',async()=>{
  const base={providerId:'codex',model:'gpt-6.2-sol',reasoningLevel:'high'},spare={providerId:'claude-code',model:'claude-sonnet-5-6',reasoningLevel:'low'};
  const items=[{code:'A',name:'With spare',selection:base,fallback:spare},{code:'B',name:'Without spare',selection:base}]
    .map(item=>({...item,profileId:randomUUID(),revision:1,enabled:true,valid:true,diagnostic:null,origin:'user',projectScope:{mode:'all',count:0}}));
  const app=await loadPluginApp(()=>import('./app.js'));
  const slot=renderSlot(app.navPanels.find(value=>value.id==='profiles')!,{subPath:''},{rpc:{'profiles.list':()=>({items,nextCursor:null}),'profiles.status':()=>[],'profiles.vendors':()=>[]} as any,context:{projectId:null,threadId:null}});
  const line=await slot.findByText('Fallback: claude-sonnet-5-6');
  expect(slot.getByRole('columnheader',{name:'Model'})).toBeTruthy();
  expect(slot.getAllByText(/^Fallback:/)).toHaveLength(1);
  expect(line.title).toBe('Fallback model: claude-code · claude-sonnet-5-6 · low');
  expect(line.closest('td')!.firstElementChild!.textContent).toBe('gpt-6.2-sol');
});

it('asks beside the switch before Status or All projects changes, and Cancel, Escape and an outside click change nothing',async()=>{
  const {slot,records}=await fixture(),before=structuredClone(records.get('REVIEW'));
  const status=slot.getByRole('switch',{name:'Enable Source review'}),scope=slot.getByRole('switch',{name:'All projects for Source review'});
  fireEvent.click(status);
  const question=slot.getByRole('dialog',{name:'Turn on Source review?'});
  expect(document.activeElement).toBe(within(question).getByRole('button',{name:'Enable'}));
  fireEvent.click(within(question).getByRole('button',{name:'Cancel'}));
  expect(slot.queryByRole('dialog')).toBeNull();expect(document.activeElement).toBe(status);
  fireEvent.click(scope);fireEvent.keyDown(slot.getByRole('dialog',{name:'Connect Source review to all projects?'}),{key:'Escape'});
  expect(slot.queryByRole('dialog')).toBeNull();expect(document.activeElement).toBe(scope);
  fireEvent.click(scope);fireEvent.pointerDown(document.body);await waitFor(()=>expect(slot.queryByRole('dialog')).toBeNull());
  // A double click opens the question and closes it.
  fireEvent.click(status);fireEvent.click(status);expect(slot.queryByRole('dialog')).toBeNull();
  expect(slot.inspection.rpcCalls.filter(call=>call.method==='profiles.update')).toHaveLength(0);expect(records.get('REVIEW')).toEqual(before);
});
