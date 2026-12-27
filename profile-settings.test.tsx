// @vitest-environment jsdom
import {it,expect,afterEach} from 'vitest';
import {fireEvent,cleanup,waitFor} from '@testing-library/react';
import {createElement} from 'react';
import {loadPluginApp,renderSlot} from '@get-bb/plugin-sdk/testing/app';
import {ProfileCatalogueSettings} from './profile-settings.js';
import {profileImportSchema} from './profile-contracts.js';
import {definitionSchema,freshMetadata} from './unified-contracts.js';
import {profile} from './catalogue-fixture.js';
afterEach(cleanup);
const userId='80000000-0000-4000-8000-000000000010';
const portable=(value:any)=>value.schemaVersion===1?definitionSchema.parse({...profileImportSchema.parse(value),schemaVersion:2,profileId:userId,code:value.profileId}):definitionSchema.parse({...value,profileId:userId});
async function fixture(overrides:Record<string,any>={}){
  let record:any=null;const app=await loadPluginApp(()=>import('./app.js'));
  const slot=renderSlot({...app.settingsSections[0]!,component:()=>createElement(ProfileCatalogueSettings,{onResearch:()=>{},onProjects:()=>{}})},{},{rpc:{
    'profiles.list':()=>({items:record?[{profileId:record.profile.profileId,name:record.profile.name,enabled:record.settings.enabled,revision:record.revision,valid:true,diagnostic:null}]:[],nextCursor:null}),
    'profiles.get':()=>structuredClone(record),
    'profiles.create':(input:any)=>record={profile:portable(input),settings:{enabled:false,projects:{mode:'selected',ids:[]},consentMode:'PREAUTHORIZED'},revision:1,metadata:freshMetadata()},
    'profiles.import':({jsonText}:any)=>record={profile:portable(JSON.parse(jsonText)),settings:{enabled:false,projects:{mode:'selected',ids:[]},consentMode:'PREAUTHORIZED'},revision:1,metadata:freshMetadata()},
    'profiles.update':(input:any)=>{if(input.expectedRevision!==record.revision)throw new Error('revision_conflict');record={...record,profile:input.profile,settings:input.settings,revision:record.revision+1};return {record,validationContext:record.settings.enabled?'BB catalogue context; each run validates its Manager environment.':null};},
    'profiles.vendors':()=>[],
    'profiles.export':()=>record.profile,'profiles.modelSeed':()=>({providerId:'p',model:'m',reasoningLevel:'low'}),
    'profiles.readiness':()=>({modelReady:!!record?.profile.selection,readinessCode:record?.profile.selection?null:'model_not_configured',validationContext:'BB catalogue context',projectAccess:'not_evaluated',enabled:record?.settings.enabled??false}),
    'projects.search':()=>[],...overrides,
  }});
  await waitFor(()=>expect(slot.queryByText('Loading profiles...')).toBeNull());
  return {slot,getRecord:()=>record,setRecord:(value:any)=>{record=value;}};
}
it('S4 creates OFF, edits one native Picker model, scope, limit and consent, explicitly enables and disables',async()=>{
  const f=await fixture(),s=f.slot;fireEvent.click(s.getByText('Create profile'));
  for(const [label,value] of [['Profile code','REVIEW'],['Profile name','Source review'],['Description','Bounded review'],['Worker instructions','Review only this task'],['Profile expected output','Concise text']])fireEvent.change(s.getByLabelText(label),{target:{value}});
  fireEvent.click(s.getByText('Create disabled profile'));await s.findByText(/Created OFF/);expect(f.getRecord().settings.enabled).toBe(false);expect(f.getRecord().profile.selection).toBe(null);
  fireEvent.click(s.getByText('Fill in the default model'));await s.findByTestId('bb-provider-model-picker');
  fireEvent.change(s.getByLabelText('Execution mode'),{target:{value:'0'}});
  fireEvent.click(s.getByRole('button',{name:/^Where it works/}));fireEvent.click(s.getByRole('switch',{name:'All projects'}));fireEvent.click(s.getByRole('button',{name:'Main'}));fireEvent.change(s.getByLabelText('Profile concurrent Workers per root Manager'),{target:{value:'2'}});fireEvent.change(s.getByLabelText('Profile Worker approval'),{target:{value:'EXPLICIT_REQUIRED'}});
  fireEvent.click(s.getByLabelText('Enable this profile'));fireEvent.click(s.getByText('Save profile'));await s.findByText('BB catalogue context; each run validates its Manager environment.');
  expect(f.getRecord()).toMatchObject({settings:{enabled:true,projects:{mode:'all',ids:[]},consentMode:'EXPLICIT_REQUIRED'},profile:{maxConcurrentWorkers:2,waitSeconds:0,selection:{model:'m'}}});
  fireEvent.click(s.getByLabelText('Enable this profile'));fireEvent.click(s.getByText('Save profile'));await waitFor(()=>expect(f.getRecord().settings.enabled).toBe(false));expect(f.getRecord().settings.enabled).toBe(false);expect(f.getRecord().settings.consentMode).toBe('EXPLICIT_REQUIRED');s.lifecycle.unmount();
});
it('S4 imports OFF, exports description only and preserves a stale editor on revision conflict',async()=>{
  const f=await fixture(),s=f.slot;fireEvent.click(s.getByText('Import profile'));fireEvent.change(s.getByLabelText('Profile text'),{target:{value:JSON.stringify(profile())}});fireEvent.click(s.getByText('Import as disabled profile'));await s.findByText(/Imported OFF/);
  expect(f.getRecord().settings.enabled).toBe(false);fireEvent.click(s.getByRole('button',{name:'Actions REVIEW'}));fireEvent.click(s.getByRole('menuitem',{name:'Export profile REVIEW'}));await s.findByLabelText('Exported profile');
  const exported=JSON.parse((s.getByLabelText('Exported profile') as HTMLTextAreaElement).value);expect(exported).not.toHaveProperty('settings');expect(exported).not.toHaveProperty('revision');
  fireEvent.click(s.getByRole('button',{name:'Edit REVIEW'}));await s.findByLabelText('Profile name');const old=f.getRecord();f.setRecord({...old,revision:old.revision+1});fireEvent.change(s.getByLabelText('Profile name'),{target:{value:'Stale name'}});fireEvent.click(s.getByText('Save profile'));await s.findByText('This profile was changed in another editor. Your unsaved changes are still here.');expect(f.getRecord().profile.name).toBe('REVIEW');expect((s.getByLabelText('Profile name') as HTMLInputElement).value).toBe('Stale name');s.lifecycle.unmount();
});
it('S4 shows invalid records and import ID collision without clearing draft JSON or local settings',async()=>{
  const f=await fixture({'profiles.import':()=>{throw new Error('profile_id_conflict');}}),s=f.slot;
  fireEvent.click(s.getByText('Import profile'));const json=JSON.stringify(profile());fireEvent.change(s.getByLabelText('Profile text'),{target:{value:json}});fireEvent.click(s.getByText('Import as disabled profile'));await s.findByText(/profile_id_conflict/);expect((s.getByLabelText('Profile text') as HTMLTextAreaElement).value).toBe(json);expect(f.getRecord()).toBe(null);
  s.lifecycle.unmount();
});
it('S4 invalid records remain visible with disabled edit/export controls',async()=>{
  const f=await fixture({'profiles.list':()=>({items:[{profileId:'BROKEN',name:'Broken role',revision:1,enabled:false,valid:false,diagnostic:'Stored profile is invalid; raw data preserved.'}],nextCursor:null})}),s=f.slot;
  await s.findByText('Broken role');expect((s.getByRole('button',{name:'Edit Broken role'}) as HTMLButtonElement).disabled).toBe(true);expect((s.getByRole('button',{name:'Actions Broken role'}) as HTMLButtonElement).disabled).toBe(true);expect(s.queryByRole('menu')).toBeNull();await s.findByText('Stored profile is invalid; raw data preserved.');s.lifecycle.unmount();
});
