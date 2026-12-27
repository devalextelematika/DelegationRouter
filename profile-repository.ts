import {profileImportSchema,profileRecordSchema,profileSettingsSchema,type ProfileRecord} from './profile-contracts.js';
import type {Database} from './catalogue-storage.js';
export class CatalogueError extends Error {constructor(public code:string,message=code){super(message);}}
export class ProfileRepository{
  constructor(private db:Database){if(db.pragma('user_version',{simple:true})!==4)throw new Error('catalogue_storage_not_ready');db.prepare('SELECT profile_id,profile_json,revision FROM delegation_profiles LIMIT 0').all();}
  entries(){return (this.db.prepare('SELECT * FROM delegation_profiles ORDER BY profile_id').all() as {profile_id:string;profile_json:string;revision:number}[]).map(row=>{
    try{const record=profileRecordSchema.parse(JSON.parse(row.profile_json));if(record.profile.profileId!==row.profile_id || record.revision!==row.revision)throw new Error('mismatch');return {profileId:row.profile_id,revision:row.revision,valid:true as const,record};}
    catch{return {profileId:row.profile_id,revision:row.revision,valid:false as const,record:null};}
  });}
  get(id:string):ProfileRecord{const row=this.entries().find(r=>r.profileId===id);if(!row)throw new CatalogueError('profile_not_available');if(!row.valid)throw new CatalogueError('invalid_profile','Stored profile is invalid; its raw data was preserved.');return row.record;}
  parse(value:unknown){const parsed=profileImportSchema.safeParse(value);if(!parsed.success)throw new CatalogueError('invalid_profile',parsed.error.issues[0]?.message);return parsed.data;}
  create(value:unknown){const profile=this.parse(value);const record:ProfileRecord={profile,settings:{enabled:false,projects:{mode:'selected',ids:[]},consentMode:'PREAUTHORIZED'},revision:1};
    return this.db.transaction(()=>{if(this.db.prepare('SELECT 1 FROM delegation_profiles WHERE profile_id=?').get(profile.profileId))throw new CatalogueError('profile_id_conflict');this.db.prepare('INSERT INTO delegation_profiles VALUES (?,?,?)').run(profile.profileId,JSON.stringify(record),record.revision);return record;}).immediate();}
  import(jsonText:string){if(Buffer.byteLength(jsonText,'utf8')>65536)throw new CatalogueError('invalid_profile','Import exceeds 65536 UTF-8 bytes.');let value:unknown;try{value=JSON.parse(jsonText);}catch{throw new CatalogueError('invalid_profile','Import must be one JSON object.');}return this.create(value);}
  export(id:string){return this.get(id).profile;}
  async update(id:string,expectedRevision:number,profileValue:unknown,settingsValue:unknown,validate:(record:ProfileRecord)=>Promise<void>){
    const profile=this.parse(profileValue);const parsed=profileSettingsSchema.safeParse(settingsValue);if(!parsed.success)throw new CatalogueError('invalid_profile',parsed.error.issues[0]?.message);
    if(profile.profileId!==id)throw new CatalogueError('invalid_profile','Profile ID is immutable.');
    const current=this.get(id);if(current.revision!==expectedRevision)throw new CatalogueError('revision_conflict');
    const record:ProfileRecord={profile,settings:parsed.data,revision:expectedRevision+1};
    if(record.settings.enabled)await validate(record);
    return this.db.transaction(()=>{const change=this.db.prepare('UPDATE delegation_profiles SET profile_json=?,revision=? WHERE profile_id=? AND revision=?').run(JSON.stringify(record),record.revision,id,expectedRevision);if(change.changes!==1)throw new CatalogueError('revision_conflict');return record;}).immediate();
  }
}
