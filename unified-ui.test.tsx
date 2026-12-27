// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,fireEvent,waitFor} from '@testing-library/react';
import {loadPluginApp,renderSlot} from '@get-bb/plugin-sdk/testing/app';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {catalogueFixture} from './catalogue-fixture.js';
import {rpcContract} from './server.js';
import {UnifiedLibrary} from './unified-library.js';
import {CatalogueError} from './profile-repository.js';
import {RESEARCH_ID,CODING_ID,vendorProfiles} from './vendor-profiles.js';
import type {VendorProfile} from './unified-contracts.js';

const backends:Awaited<ReturnType<typeof catalogueFixture>>[]=[];
afterEach(async()=>{cleanup();for(const backend of backends.splice(0))await backend.harness.lifecycle.dispose();});
async function fixture(options:{vendors?:readonly VendorProfile[];modify?:(backend:Awaited<ReturnType<typeof catalogueFixture>>)=>Promise<void>}={}){
  const backend=await catalogueFixture();backends.push(backend);
  backend.harness.sdk.stub('projects.list',async()=>[{id:'project',name:'Demo project'}] as any);
  await options.modify?.(backend);
  const library=new UnifiedLibrary(backend.db,null,new Map(),options.vendors??vendorProfiles);
  const rpc:Record<string,(input:any)=>unknown>=Object.fromEntries(Object.keys(rpcContract).map(method=>[method,(input:any)=>backend.harness.behavior.callRpc(method,input)]));
  if(options.vendors){
    rpc['profiles.vendors']=()=>library.availableVendors();
    rpc['profiles.vendorPreview']=input=>library.vendorPreview(input.profileId);
    rpc['profiles.vendorApply']=async input=>{try{return await library.applyVendor(input.profileId,input.expectedRevision,input.token,input.fields,async()=>{});}catch(error){if(error instanceof CatalogueError)throw new Error(`${error.code}: ${error.message}`);throw error;}};
    rpc['profiles.updateAll']=input=>library.updateAll(input.updates,async()=>{});
  }
  const app=await loadPluginApp(()=>import('./app.js'));
  const ui=renderSlot(app.navPanels.find(value=>value.id==='profiles')!,{subPath:''},{rpc,context:{projectId:null,threadId:null}});
  await waitFor(()=>expect(ui.queryByText('Loading profiles...')).toBeNull());
  return {ui,backend,library,rpc};
}
async function capture(name:string){
  const root=process.env.ROUTER_PROFILE_PREVIEW;if(!root)return;mkdirSync(root,{recursive:true});
  await waitFor(()=>expect(document.body.textContent).not.toContain('Searching...'));
  const html=document.body.cloneNode(true) as HTMLElement;
  document.querySelectorAll('input,textarea,select').forEach((element,index)=>{
    const source=element as HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement,target=html.querySelectorAll('input,textarea,select')[index]!;
    if(source.tagName==='TEXTAREA')target.textContent=source.value;
    else if(source.tagName==='SELECT')Array.from(target.children).forEach(option=>option.toggleAttribute('selected',(option as HTMLOptionElement).value===source.value));
    else{target.setAttribute('value',source.value);target.toggleAttribute('checked',(source as HTMLInputElement).checked);}
  });
  const css=readFileSync(join(process.cwd(),'dist','app.css'),'utf8');
  writeFileSync(join(root,`${name}.html`),`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unified profiles offline fixture</title><style>@layer theme,base,components,utilities;${css}</style><style>:root{--radius:.5rem;--background:#fff;--foreground:#18181b;--muted:#f4f4f5;--muted-foreground:#52525b;--border:#e4e4e7;--input:#d4d4d8;--ring:#71717a;--destructive:#b91c1c;--state-hover:#f4f4f5;font-family:system-ui,sans-serif;background:var(--background);color:var(--foreground)}@layer base{*{box-sizing:border-box;margin:0;padding:0;border:0 solid}button,input,textarea,select{font:inherit;color:inherit}button{background:transparent}}</style></head><body data-bb-plugin="delegation-router">${html.innerHTML}</body></html>`);
}
const updatedManifest=()=>vendorProfiles.map(vendor=>vendor.profile.profileId===CODING_ID?{version:4,whatsNew:['Revised coding guidance.'],profile:{...vendor.profile,description:'Supplier v3 description',workerInstructions:'Supplier v3 rules'}}:vendor);
function menuAction(ui:Pick<ReturnType<typeof renderSlot>,'getByRole'>,action:string,name:string){fireEvent.click(ui.getByRole('button',{name:`Actions ${name}`}));fireEvent.click(ui.getByRole('menuitem',{name:`${action} ${name}`}));}
async function localCoding(backend:Awaited<ReturnType<typeof catalogueFixture>>){const record=await backend.harness.behavior.callRpc('profiles.get',{profileId:CODING_ID}) as any;await backend.harness.behavior.callRpc('profiles.update',{profileId:CODING_ID,expectedRevision:record.revision,profile:{...record.profile,name:'My coder',workerInstructions:'My saved rules'},settings:record.settings});}

it('keeps all router tabs in one keyboard-accessible scroll area bounded by the BB panel',async()=>{
  const {ui,rpc}=await fixture();
  const panel=ui.getByRole('main');
  expect(panel.tabIndex).toBe(0);
  for(const token of ['h-full','min-h-0','overflow-y-auto'])expect(panel.classList.contains(token)).toBe(true);
  expect(panel.contains(ui.getByRole('button',{name:'Edit Failure Investigator'}))).toBe(true);
  await capture('scroll-profiles');
  fireEvent.click(ui.getByRole('button',{name:'Projects'}));
  expect(panel.contains(await ui.findByRole('button',{name:'Configure Coder'}))).toBe(true);
  await capture('scroll-projects');
  rpc['runs.page']=()=>Array.from({length:20},(_,i)=>({
    id:String(i),name:'Run '+i,managerId:'manager',state:'finished',resultState:'completed',
    created:'2026-12-01T00:00:00Z',updated:'2026-12-01T00:00:10Z',
  }));
  fireEvent.click(ui.getByRole('button',{name:'Runs'}));
  expect(panel.contains(await ui.findByText('Run 19'))).toBe(true);
  await capture('scroll-runs');
  fireEvent.click(ui.getByRole('button',{name:'Settings'}));
  expect(panel.contains(await ui.findByRole('switch',{name:'Thread restrictions'}))).toBe(true);
  expect(panel.contains(await ui.findByText('Common Manager policy'))).toBe(true);
  expect(ui.queryByText('Individually configured projects')).toBeNull();
  await capture('scroll-settings');
});

it('says once in the editor that the model is missing and gives each dialog one title and one Close',async()=>{
  const {ui}=await fixture(),workspace=()=>ui.getByRole('region',{name:'Profile workspace'});
  fireEvent.click(ui.getByRole('button',{name:'Edit Coder'}));await ui.findByRole('button',{name:'Fill in the default model'});
  await waitFor(()=>expect(workspace().textContent!.match(/Model not|model_not_configured|Choose a model/g)).toEqual(['Model not']));
  fireEvent.click(ui.getByRole('button',{name:'Close profile workspace'}));fireEvent.click(ui.getByRole('button',{name:'Import profile'}));
  expect(ui.getAllByRole('button',{name:/^Close/})).toHaveLength(1);fireEvent.click(ui.getByRole('button',{name:'Close profile workspace'}));
  menuAction(ui,'Delete','Coder');
  expect(ui.getByRole('heading',{level:2}).textContent).toBe('Delete Coder?');expect(ui.getByRole('heading',{level:3,name:'Delete Coder?'}).className).toBe('sr-only');
});
it('fills in the BB default model only for a profile without one, says so and never replaces a chosen model',async()=>{
  const {ui,library,backend}=await fixture(),seeds=()=>ui.inspection.rpcCalls.filter(call=>call.method==='profiles.modelSeed').length;
  fireEvent.click(ui.getByRole('button',{name:'Edit Coder'}));fireEvent.click(await ui.findByRole('button',{name:'Fill in the default model'}));
  await ui.findByText(/^The BB default model is filled in/);expect(seeds()).toBe(1);
  expect(ui.getByRole('region',{name:'Profile workspace'}).textContent).not.toContain('Model not chosen');
  expect(ui.queryByRole('button',{name:'Fill in the default model'})).toBeNull();expect(library.get(CODING_ID).profile.selection).toBeNull();
  fireEvent.click(ui.getByRole('button',{name:'Save profile'}));await waitFor(()=>expect(library.get(CODING_ID).profile.selection).toMatchObject({model:'test-model'}));
  await waitFor(()=>expect(ui.queryByText(/^The BB default model is filled in/)).toBeNull());
  expect(ui.getByTestId('bb-provider-model-picker')).toBeTruthy();expect(ui.queryByRole('button',{name:'Fill in the default model'})).toBeNull();cleanup();

  // A project starts from the base model of the profile, not from the BB default.
  const record=library.get(CODING_ID),base={...record.profile.selection!,serviceTier:'fast'};
  await backend.harness.behavior.callRpc('profiles.update',{profileId:CODING_ID,expectedRevision:record.revision,profile:{...record.profile,selection:base},settings:record.settings});
  const app=await loadPluginApp(()=>import('./app.js'));
  const page=renderSlot(app.navPanels.find(value=>value.id==='profiles')!,{subPath:''},{rpc:Object.fromEntries(Object.keys(rpcContract).map(method=>[method,(input:any)=>backend.harness.behavior.callRpc(method,input)]))});
  fireEvent.click(await page.findByRole('button',{name:'Projects'}));fireEvent.click(await page.findByRole('button',{name:'Configure Coder'}));
  expect(page.queryByRole('button',{name:'Use base model'})).toBeNull();
  fireEvent.click(await page.findByRole('button',{name:'Set another model for the project'}));await page.findByText(/^The base model of the profile is filled in/);
  expect(page.inspection.rpcCalls.filter(call=>call.method==='profiles.modelSeed')).toHaveLength(0);
  fireEvent.click(page.getByRole('button',{name:'Save project settings'}));await page.findByText(/Project settings saved/);
  expect(library.overrides(CODING_ID)[0]!.patch.selection).toEqual(base);expect(page.queryByText(/^The base model of the profile is filled in/)).toBeNull();
});
it('names the first obstacle of each profile in the list and opens the place that removes it',async()=>{
  const {ui,backend}=await fixture();
  const choose=ui.getByRole('button',{name:'Choose model: Coder'});
  expect(ui.queryByText(/Available in projects/)).toBeNull();
  fireEvent.click(choose);
  // The model comes first in the editor and receives the focus.
  await waitFor(()=>expect(document.activeElement).toBe(ui.getByRole('button',{name:'Fill in the default model'})));
  const order=['Worker model','Launch','Name and purpose'].map(name=>ui.getByRole('heading',{name}));
  expect(order[0]!.compareDocumentPosition(order[1]!)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(order[1]!.compareDocumentPosition(order[2]!)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(document.activeElement!);
  await ui.findByText('Unsaved changes');
  fireEvent.click(ui.getByRole('switch',{name:'Enable this profile'}));
  fireEvent.click(ui.getByRole('button',{name:'Save profile'}));
  await waitFor(()=>expect(ui.queryByText('Unsaved changes')).toBeNull());
  // Shown both in the list and in the open editor.
  await waitFor(()=>expect(ui.getAllByRole('button',{name:'Choose projects: Coder'})).toHaveLength(2));
  fireEvent.click(ui.getByRole('switch',{name:'All projects for Coder'}));fireEvent.click(ui.getByRole('button',{name:'Connect'}));
  await waitFor(()=>expect(ui.getAllByText('Available in projects: 1').length).toBe(2));
  const view=await backend.harness.behavior.callRpc('projects.profiles',{projectId:'project'}) as any;
  await backend.harness.behavior.callRpc('projects.saveProfiles',{projectId:'project',token:view.token,policy:{...view.policy,enabled:false},rows:view.rows.map((row:any)=>({id:row.profile.profileId,patch:row.patch}))});
  fireEvent.click(ui.getByRole('button',{name:'Refresh profiles'}));
  fireEvent.click((await ui.findAllByRole('button',{name:'Open projects: Coder'}))[0]!);
  await ui.findByRole('switch',{name:'Project Router'});
});
it('connects projects inside the profile, saves them with the other edits and leads to the project page',async()=>{
  const {ui,backend,library}=await fixture();
  backend.harness.sdk.stub('projects.list',async()=>[{id:'project',name:'Demo project'},{id:'other',name:'Other project'}] as any);
  await localCoding(backend);
  fireEvent.click(ui.getByRole('button',{name:'Refresh profiles'}));
  fireEvent.click(await ui.findByRole('button',{name:'Edit My coder'}));
  fireEvent.click(await ui.findByRole('button',{name:'Where it works (0)'}));
  const other=()=>ui.getByRole('switch',{name:'Connect to Other project'}).getAttribute('aria-checked');
  const demo=()=>ui.getByRole('switch',{name:'Connect to Demo project'}).getAttribute('aria-checked');
  fireEvent.click(ui.getByRole('switch',{name:'Connect to Other project'}));
  expect([demo(),other()]).toEqual(['false','true']);
  // The default reaches only projects without their own choice.
  fireEvent.click(ui.getByRole('switch',{name:'All projects'}));expect([demo(),other()]).toEqual(['true','true']);
  fireEvent.click(ui.getByRole('switch',{name:'Connect to Demo project'}));expect([demo(),other()]).toEqual(['false','true']);
  fireEvent.click(ui.getByRole('button',{name:'Instructions'}));
  fireEvent.change(ui.getByLabelText('Worker instructions'),{target:{value:'Saved together'}});
  expect(library.overrides(CODING_ID)).toEqual([]);
  fireEvent.click(ui.getByRole('button',{name:'Save profile'}));
  await waitFor(()=>expect(ui.queryByText('Unsaved changes')).toBeNull());
  expect(library.get(CODING_ID).profile.workerInstructions).toBe('Saved together');
  expect(library.overrides(CODING_ID).map(row=>[row.projectId,row.patch])).toEqual([['other',{assignment:'on'}],['project',{assignment:'off'}]]);
  // A project with Router off stays connected but is not counted as working.
  const view=library.projectView('other');await library.saveProjectView({projectId:'other',token:view.token,policy:{...view.policy,enabled:false},rows:view.rows.map(row=>({id:row.profile.profileId,patch:row.patch}))},async()=>{});
  const reopen=async()=>{fireEvent.click(ui.getByRole('button',{name:'Edit My coder'}));};
  fireEvent.click(ui.getByRole('button',{name:'Close profile workspace'}));await reopen();
  fireEvent.click(await ui.findByRole('button',{name:'Where it works (0)'}));await ui.findByText('Router is off in this project.');expect(other()).toBe('true');
  const off=library.projectView('other');await library.saveProjectView({projectId:'other',token:off.token,policy:{...off.policy,enabled:true},rows:off.rows.map(row=>({id:row.profile.profileId,patch:row.patch}))},async()=>{});
  fireEvent.click(ui.getByRole('button',{name:'Close profile workspace'}));await reopen();
  fireEvent.click(await ui.findByRole('button',{name:'Where it works (1)'}));
  fireEvent.click(await ui.findByRole('button',{name:'Follow the default in Demo project'}));
  fireEvent.click(ui.getByRole('button',{name:'Discard edits'}));expect(demo()).toBe('false');
  fireEvent.click(ui.getByRole('button',{name:'Set up in Other project'}));
  await ui.findByRole('heading',{name:'Other project'});
  expect((await ui.findByRole('button',{name:'Configure My coder'})).getAttribute('aria-expanded')).toBe('true');
});
it('sets the threads of a project on its page and saves them with the project',async()=>{
  const {ui,backend}=await fixture({modify:async b=>{
    await b.harness.behavior.callRpc('routing.save',{mode:'advanced',projectIds:[]});
    b.harness.sdk.stub('threads.list',async()=>[{id:'manager',title:'Main thread',parentThreadId:null,projectId:'project'}] as any);
  }});
  fireEvent.click(ui.getByRole('button',{name:'Projects'}));
  const rule=await ui.findByLabelText('Threads that may delegate') as HTMLSelectElement;
  expect(rule.selectedOptions[0]!.textContent).toBe('As in Settings: all root threads');
  fireEvent.change(rule,{target:{value:'selected'}});
  fireEvent.click(await ui.findByRole('button',{name:'Add Main thread'}));
  fireEvent.click(ui.getByRole('button',{name:'Save project settings'}));await ui.findByText('Project settings saved.');
  expect(await backend.harness.behavior.callRpc('projects.profiles',{projectId:'project'})).toMatchObject({access:{mode:'selected',ids:['manager']}});
});
it('discards editor edits in place and saves nothing',async()=>{
  const {ui,backend}=await fixture();
  fireEvent.click(ui.getByRole('button',{name:'Edit Coder'}));
  fireEvent.change(await ui.findByLabelText('Profile name'),{target:{value:'Temporary'}});
  fireEvent.click(ui.getByRole('button',{name:'Discard edits'}));
  expect((ui.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Coder');
  expect(ui.queryByText('Unsaved changes')).toBeNull();
  expect((await backend.harness.behavior.callRpc('profiles.get',{profileId:CODING_ID}) as any).revision).toBe(1);
});
it('warns above the list while delegation is off',async()=>{
  const {rpc}=await fixture();cleanup();
  const app=await loadPluginApp(()=>import('./app.js'));
  const warning=/^Delegation is OFF/;
  for(const enabled of [true,false]){
    const ui=renderSlot(app.navPanels.find(value=>value.id==='profiles')!,{subPath:''},{rpc,settings:{enabled},context:{projectId:null,threadId:null}});
    await ui.findByRole('button',{name:'Edit Coder'});
    expect(!!ui.queryByText(warning)).toBe(!enabled);cleanup();
  }
});

it('N5 shows all eleven supplier profiles, filters one library and preserves a GUID across rename',async()=>{
  const {ui,backend,library}=await fixture();
  expect(ui.queryByText('Add or restore standard profiles')).toBeNull();
  for(const name of ['Researcher','Coder','Verifier','Tester','Code Reviewer','Build Engineer','Regression Analyst','Technical Writer','QA Designer','Browser QA','Failure Investigator'])expect(ui.getByRole('button',{name:`Edit ${name}`})).toBeTruthy();
  expect(ui.getAllByText('Supplier')).toHaveLength(11);await capture('unified-library');
  fireEvent.change(ui.getByLabelText('Show profiles'),{target:{value:'user'}});expect(ui.queryByRole('button',{name:'Edit Researcher'})).toBeNull();expect(library.entries()).toHaveLength(11);
  fireEvent.change(ui.getByLabelText('Show profiles'),{target:{value:'all'}});
  fireEvent.click(ui.getByRole('button',{name:'Edit Researcher'}));await ui.findByLabelText('Profile name');
  expect((ui.getByLabelText('Profile ID') as HTMLInputElement).readOnly).toBe(true);expect((ui.getByLabelText('Profile ID') as HTMLInputElement).value).toBe(RESEARCH_ID);
  fireEvent.change(ui.getByLabelText('Profile name'),{target:{value:'Researcher renamed'}});fireEvent.click(ui.getByRole('button',{name:'Save profile'}));
  await waitFor(()=>expect(library.get(RESEARCH_ID).profile.name).toBe('Researcher renamed'));expect(library.get(RESEARCH_ID).profile.profileId).toBe(RESEARCH_ID);expect(backend.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
  const longName='N'.repeat(80),longCode='C'.repeat(64);
  fireEvent.change(ui.getByLabelText('Profile name'),{target:{value:longName}});fireEvent.change(ui.getByLabelText('Profile code'),{target:{value:longCode}});fireEvent.click(ui.getByRole('button',{name:'Save profile'}));await ui.findByRole('button',{name:`Actions ${longName}`});await capture('long-profile-editor');
  menuAction(ui,'Delete',longName);await ui.findByRole('button',{name:'Confirm delete'});await capture('long-profile-delete');
});
it('N5 clones a saved base into an independent OFF profile, deletes it, and explicitly restores a supplier preset',async()=>{
  const {ui,library,backend}=await fixture();menuAction(ui,'Clone','Coder');await ui.findByText(/Independent copy created OFF/);
  const copy=library.entries().find(entry=>entry.record?.metadata.origin==='user')!.record!;
  expect(copy.profile.profileId).not.toBe(CODING_ID);expect(copy.settings.enabled).toBe(false);expect(copy.settings.projects.ids).toEqual([]);expect(library.overrides(copy.profile.profileId)).toEqual([]);
  await capture('cloned-profile');
  fireEvent.change(ui.getByLabelText('Profile name'),{target:{value:'My coding variant'}});fireEvent.click(ui.getByRole('button',{name:'Save profile'}));await ui.findByRole('button',{name:'Actions My coding variant'});
  menuAction(ui,'Delete','My coding variant');await ui.findByRole('button',{name:'Confirm delete'});await capture('delete-confirmation');fireEvent.click(ui.getByRole('button',{name:'Confirm delete'}));await ui.findByText(/Profile deleted/);
  expect(()=>library.get(copy.profile.profileId)).toThrow(/deleted/);
  menuAction(ui,'Delete','Coder');fireEvent.click(ui.getByRole('button',{name:'Confirm delete'}));await waitFor(()=>expect(ui.queryByRole('button',{name:'Edit Coder'})).toBeNull());
  fireEvent.click(await ui.findByText('Add or restore standard profiles'));expect(ui.queryByText('Researcher · version 2')).toBeNull();const restore=await ui.findByRole('button',{name:'Restore standard Coder'});fireEvent.click(restore);
  await ui.findByText(/Standard profile added OFF/);await waitFor(()=>expect(ui.queryByText('Add or restore standard profiles')).toBeNull());expect(library.get(CODING_ID).settings.enabled).toBe(false);expect(backend.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});
it('N5 import collision offers explicit update or new-GUID copy without changing local activation',async()=>{
  const {ui,library}=await fixture();const source=library.get(CODING_ID),incoming={...source.profile,name:'Imported coding variant'};
  fireEvent.click(ui.getByRole('button',{name:'Import profile'}));fireEvent.change(ui.getByLabelText('Profile text'),{target:{value:JSON.stringify(incoming)}});fireEvent.click(ui.getByRole('button',{name:'Inspect import'}));
  await ui.findByRole('button',{name:'Update existing profile'});await capture('import-collision');
  fireEvent.click(ui.getByRole('button',{name:'Import as independent copy'}));await ui.findByText(/Imported OFF/);
  const copy=library.entries().find(entry=>entry.record?.metadata.origin==='user')!.record!;expect(copy.profile.profileId).not.toBe(CODING_ID);expect(library.get(CODING_ID)).toEqual(source);
  fireEvent.click(ui.getByRole('button',{name:'Import profile'}));fireEvent.change(ui.getByLabelText('Profile text'),{target:{value:JSON.stringify(incoming)}});fireEvent.click(ui.getByRole('button',{name:'Inspect import'}));await ui.findByRole('button',{name:'Update existing profile'});fireEvent.click(ui.getByRole('button',{name:'Update existing profile'}));await ui.findByText(/Imported definition updated/);
  expect(library.get(CODING_ID)).toMatchObject({profile:{profileId:CODING_ID,name:'Imported coding variant'},metadata:{origin:'vendor'},settings:{...source.settings,consentMode:'EXPLICIT_REQUIRED'}});
});
it('N5 supplier conflicts require an explicit choice and selected apply keeps user changes and activation',async()=>{
  const {ui,library,backend}=await fixture({vendors:updatedManifest(),modify:localCoding});
  fireEvent.click(await ui.findByRole('button',{name:'Update My coder'}));
  await ui.findByText('Revised coding guidance.');
  fireEvent.click(ui.getByRole('button',{name:'View changes'}));await ui.findByText('Compare changes · My coder');
  expect((ui.getByRole('button',{name:'Apply selected changes'}) as HTMLButtonElement).disabled).toBe(true);await capture('supplier-conflict');
  fireEvent.change(ui.getByLabelText('Resolve Worker instructions'),{target:{value:'local'}});expect((ui.getByRole('button',{name:'Apply selected changes'}) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(ui.getByRole('button',{name:'Apply selected changes'}));await ui.findByText(/Profile update accepted/);
  expect(library.get(CODING_ID)).toMatchObject({profile:{name:'My coder',description:'Supplier v3 description',workerInstructions:'My saved rules'},metadata:{vendorVersion:4},settings:{enabled:false}});expect(backend.harness.inspection.sdk.callsTo('threads.spawn')).toHaveLength(0);
});
it('Later does not write and a reopened one-click update keeps custom text',async()=>{
  const {ui,library}=await fixture({vendors:updatedManifest(),modify:localCoding}),before=library.get(CODING_ID);
  fireEvent.click(await ui.findByRole('button',{name:'Update My coder'}));
  fireEvent.click(await ui.findByRole('button',{name:'Later'}));
  expect(library.get(CODING_ID)).toEqual(before);
  fireEvent.click(await ui.findByRole('button',{name:'Update My coder'}));
  fireEvent.click(await ui.findByRole('button',{name:'Update profile'}));
  await ui.findByText(/Profile update accepted/);
  await waitFor(()=>expect(ui.queryByRole('button',{name:'Update My coder'})).toBeNull());
  expect(library.get(CODING_ID).profile).toEqual({...before.profile,description:'Supplier v3 description'});
});
it('Update all accepts multiple templates and retains edited instructions',async()=>{
  const vendors=updatedManifest().map(v=>v.profile.profileId===RESEARCH_ID?
    {...v,version:v.version+1,profile:{...v.profile,expectedOutput:'New guidance'}}:v);
  const {ui,library}=await fixture({vendors,modify:localCoding});
  fireEvent.click(await ui.findByRole('button',{name:'Update all'}));
  await ui.findByText(/Accepted 2 profile updates/);
  expect(library.get(CODING_ID).profile.workerInstructions).toBe('My saved rules');
  expect(library.get(RESEARCH_ID).profile.expectedOutput).toBe('New guidance');
  await waitFor(()=>expect(ui.queryByRole('button',{name:'Update all'})).toBeNull());
});
it('N5 stale supplier preview preserves choices, refuses overwrite and reloads the current saved record via Edit',async()=>{
  const {ui,library,backend}=await fixture({vendors:updatedManifest(),modify:localCoding});
  fireEvent.click(await ui.findByRole('button',{name:'Update My coder'}));
  await ui.findByText('Revised coding guidance.');
  fireEvent.click(ui.getByRole('button',{name:'View changes'}));await ui.findByText('Compare changes · My coder');
  fireEvent.change(ui.getByLabelText('Resolve Worker instructions'),{target:{value:'local'}});
  const record=library.get(CODING_ID);await backend.harness.behavior.callRpc('profiles.update',{profileId:CODING_ID,expectedRevision:record.revision,profile:{...record.profile,name:'Saved elsewhere'},settings:record.settings});
  fireEvent.click(ui.getByRole('button',{name:'Apply selected changes'}));await ui.findByText('This profile was changed in another editor. Your unsaved changes are still here.');
  expect(library.get(CODING_ID).metadata.vendorVersion).toBe(3);expect((ui.getByLabelText('Resolve Worker instructions') as HTMLSelectElement).value).toBe('local');
  fireEvent.click(ui.getByRole('button',{name:'Edit My coder'}));await waitFor(()=>expect((ui.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Saved elsewhere'));
});
it('N5 project override editor saves native selection, restores model inheritance and guards project drafts',async()=>{
  const {ui,library}=await fixture();fireEvent.click(ui.getByRole('button',{name:'Projects'}));fireEvent.click(await ui.findByRole('button',{name:'Configure Coder'}));await ui.findByLabelText('Project concurrent Workers');
  fireEvent.click(ui.getByRole('button',{name:'Fill in the default model'}));await ui.findByTestId('bb-provider-model-picker');
  fireEvent.change(ui.getByLabelText('Project concurrent Workers'),{target:{value:'2'}});fireEvent.change(ui.getByLabelText('Project Worker approval'),{target:{value:'EXPLICIT_REQUIRED'}});fireEvent.change(ui.getByLabelText('Worker instructions mode'),{target:{value:'replace'}});fireEvent.change(ui.getByLabelText('Project Worker instructions'),{target:{value:'Only this project task'}});
  fireEvent.click(ui.getByRole('button',{name:'Save project settings'}));await ui.findByText(/Project settings saved/);
  expect(library.overrides(CODING_ID)[0]).toMatchObject({projectId:'project',patch:{selection:{providerId:'test-provider',model:'test-model'},maxConcurrentWorkers:2,consentMode:'EXPLICIT_REQUIRED',workerInstructions:'Only this project task'}});
  fireEvent.click(ui.getByRole('button',{name:'Use base model'}));fireEvent.click(ui.getByRole('button',{name:'Save project settings'}));await waitFor(()=>expect(library.overrides(CODING_ID)[0]!.patch.selection).toBeUndefined());
  await ui.findByText(/Project settings saved/);await capture('project-overrides');
  fireEvent.change(ui.getByLabelText('Project concurrent Workers'),{target:{value:'3'}});fireEvent.click(ui.getByRole('button',{name:'Profiles'}));expect(ui.getByText('Keep your unsaved changes?')).toBeTruthy();fireEvent.click(ui.getByRole('button',{name:'Continue editing'}));expect((ui.getByLabelText('Project concurrent Workers') as HTMLInputElement).value).toBe('3');
  fireEvent.click(ui.getByRole('button',{name:'Profiles'}));fireEvent.click(ui.getByRole('button',{name:'Discard project changes'}));await ui.findByRole('button',{name:'Edit Coder'});expect(library.overrides(CODING_ID)[0]!.patch.maxConcurrentWorkers).toBe(2);
});
it('N5 stale project override retains edits and explicit reload obtains the latest project revision',async()=>{
  const {ui,library,backend}=await fixture();fireEvent.click(ui.getByRole('button',{name:'Projects'}));fireEvent.click(await ui.findByRole('button',{name:'Configure Coder'}));await ui.findByLabelText('Project concurrent Workers');
  fireEvent.change(ui.getByLabelText('Project concurrent Workers'),{target:{value:'2'}});fireEvent.click(ui.getByRole('button',{name:'Save project settings'}));await ui.findByText(/Project settings saved/);
  fireEvent.change(ui.getByLabelText('Project concurrent Workers'),{target:{value:'3'}});await backend.harness.behavior.callRpc('profiles.saveOverride',{profileId:CODING_ID,projectId:'project',expectedRevision:1,patch:{maxConcurrentWorkers:9}});
  fireEvent.click(ui.getByRole('button',{name:'Save project settings'}));await ui.findByText(/Keep a copy of any text you need, then choose Reload saved project/);expect((ui.getByLabelText('Project concurrent Workers') as HTMLInputElement).value).toBe('3');
  fireEvent.click(ui.getByRole('button',{name:'Reload saved project'}));fireEvent.click(ui.getByRole('button',{name:'Discard project changes'}));await waitFor(()=>expect((ui.getByRole('button',{name:'Configure Coder'})).getAttribute('aria-expanded')).toBe('false'));fireEvent.click(ui.getByRole('button',{name:'Configure Coder'}));await waitFor(()=>expect((ui.getByLabelText('Project concurrent Workers') as HTMLInputElement).value).toBe('9'));expect(library.overrides(CODING_ID)[0]!.revision).toBe(2);
});
it('assigns future profiles, searches projects, copies a draft, and retains individual exceptions',async()=>{
  const {ui,backend,library}=await fixture();
  backend.harness.sdk.stub('projects.list',async()=>[{id:'project',name:'Demo project'},{id:'other',name:'Source project'}] as any);
  const from=library.projectView('other');
  await library.saveProjectView({projectId:'other',token:from.token,policy:{...from.policy,mode:'all'},
    rows:from.rows.map(r=>({id:r.profile.profileId,patch:r.profile.profileId===CODING_ID?{workerAppend:'Extra',waitSeconds:72}:{}}))},async()=>{});
  fireEvent.click(ui.getByRole('button',{name:'Projects'}));
  await ui.findByRole('button',{name:'Configure Coder'});
  fireEvent.change(ui.getByLabelText('Search projects'),{target:{value:'Demo'}});
  expect(ui.queryByRole('button',{name:/Source project/})).toBeNull();
  fireEvent.click(ui.getByText('Copy configuration from another project'));
  fireEvent.change(ui.getByLabelText('Source project'),{target:{value:'other'}});
  fireEvent.click(ui.getByLabelText('Limits and approval'));
  fireEvent.click(ui.getByRole('button',{name:'Copy to draft'}));
  await ui.findByText('Unsaved changes');
  expect(library.projectPolicy('project').mode).toBe('inherit');
  const toggle=()=>ui.getByRole('switch',{name:'Assign Coder'});
  expect(toggle().getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle());
  fireEvent.click(ui.getByRole('button',{name:'Save project settings'}));
  await ui.findByText('Project settings saved.');
  expect(library.projectPolicy('project').mode).toBe('all');
  expect(library.overrides(CODING_ID).find(r=>r.projectId==='project')?.patch).toEqual({assignment:'off',workerAppend:'Extra'});
  fireEvent.click(ui.getByRole('button',{name:'Inherit Coder'}));
  expect(toggle().getAttribute('aria-checked')).toBe('true');
  fireEvent.click(ui.getByRole('button',{name:'Disable all'}));
  expect(toggle().getAttribute('aria-checked')).toBe('false');
  fireEvent.click(ui.getByRole('button',{name:'Enable all'}));
  expect(toggle().getAttribute('aria-checked')).toBe('true');
});

it.each([['Browser QA','Claude Sonnet 5.6 · Medium'],['Failure Investigator','GPT-6.2 Sol · High']])('shows a non-binding suggestion and Background for %s',async(name,model)=>{
 const {ui}=await fixture();
 fireEvent.click(ui.getByRole('button',{name:'Edit '+name}));
 await ui.findByText('Suggested model: '+model);
 expect((ui.getByLabelText('Execution mode') as HTMLSelectElement).value).toBe('0');
});
it('adds, checks, saves and removes an optional fallback model and tells when it works',async()=>{
  const spare={providerId:'spare-provider',model:'spare-model',reasoningLevel:'low'},reset=new Date(Date.now()+3600000);let used=100;
  const {ui,backend,library}=await fixture({modify:async f=>{
    const base={providerId:'test-provider',model:'test-model',reasoningLevel:'low'};
    f.harness.sdk.stub('providers.list',async()=>[base,spare].map(({providerId})=>({id:providerId,available:true})) as any);
    f.harness.sdk.stub('providers.models',async({providerId}:any)=>({modelLoadError:null,providers:[{id:providerId,available:true}],models:[{model:providerId===spare.providerId?'spare-model':'test-model',defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]}) as any);
    f.harness.sdk.stub('system.usageLimits',async({providerId}:any)=>({[providerId]:{status:'ok',accountEmail:null,planLabel:null,windows:[{label:'Weekly',usedPercent:providerId===spare.providerId?0:used,resetsAt:reset.toISOString()}]}}) as any);
    const record=await f.harness.behavior.callRpc('profiles.get',{profileId:CODING_ID}) as any;
    await f.harness.behavior.callRpc('profiles.update',{profileId:CODING_ID,expectedRevision:record.revision,profile:{...record.profile,selection:base},settings:{...record.settings,enabled:true,projects:{mode:'all',ids:[]}}});
  }});
  // Without a fallback model nothing changes, even at a used-up limit.
  expect(ui.queryByText(/fallback model works now/)).toBeNull();
  fireEvent.click(ui.getByRole('button',{name:'Edit Coder'}));
  await capture('fallback-empty');
  fireEvent.click(await ui.findByRole('button',{name:'Add a fallback model'}));
  await ui.findByText(/^A starting model is filled in/);expect(library.fallbackModel(CODING_ID)).toBeNull();expect(ui.getByText('Unsaved changes')).toBeTruthy();
  expect(ui.queryByText(/Both models belong to one provider/)).toBeNull();
  fireEvent.click(ui.getByRole('button',{name:'Discard edits'}));await ui.findByRole('button',{name:'Add a fallback model'});expect(ui.queryByText('Unsaved changes')).toBeNull();
  fireEvent.click(ui.getByRole('button',{name:'Add a fallback model'}));await ui.findByRole('button',{name:'Remove the fallback model'});
  fireEvent.click(ui.getByRole('button',{name:'Save profile'}));
  await waitFor(()=>expect(library.fallbackModel(CODING_ID)).toEqual(spare));
  const workspace=ui.getByRole('region',{name:'Profile workspace'});
  await waitFor(()=>expect(workspace.textContent).toMatch(/The fallback model works now: test-model has used up its limit\. Launches after .*\d\d:\d\d will use the base model again/));
  await waitFor(()=>expect(ui.getAllByText(/The fallback model works now/)).toHaveLength(2));
  await capture('fallback-active');
  used=5;fireEvent.click(await ui.findByRole('button',{name:'Remove the fallback model'}));fireEvent.click(ui.getByRole('button',{name:'Save profile'}));
  await waitFor(()=>expect(library.fallbackModel(CODING_ID)).toBeNull());await waitFor(()=>expect(ui.queryByText(/fallback model works now/)).toBeNull());
  await backend.harness.behavior.callRpc('router.set',{language:'en'});
});
