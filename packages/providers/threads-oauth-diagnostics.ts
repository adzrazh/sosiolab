// Closed vocabulary shared by the gateway, domain and private operator UI.
const stages=['code_exchange','token_exchange','profile','debug_token','refresh','inspection'] as const;
const kinds=['invalid_input','authentication','permission','rate_limit','rejected','transient','transport','timeout','malformed_response','response_too_large','redirect','invalid','app_mismatch','user_mismatch','expired'] as const;
const fields=['access_token','user_id','expires_in','token_type','id','username','inspection','app_id','is_valid','expires_at','scopes'] as const;
const types=['missing','string','number','boolean','object','array','null'] as const;
export function oauthDiagnosticCode(value:unknown):string|null{
 if(typeof value!=='string'||value.length>180)return null;
 for(const stage of stages)for(const kind of kinds){
  const base=`oauth_${stage}_${kind}`;
  if(value===base)return value;
  for(const field of fields)for(const type of types)if(value===`${base}_${field}_${type}`)return value;
 }
 return null;
}
export class ThreadsOAuthFailure extends Error{
 readonly reason:string;
 constructor(stage:string,kind:string,field?:string,actualType?:string){
  super('threads_oauth_unconfirmed');
  this.name='ThreadsOAuthFailure';
  this.reason=oauthDiagnosticCode(`oauth_${stage}_${kind}${field&&actualType?`_${field}_${actualType}`:''}`)??'exchange_unconfirmed';
 }
}
export function oauthDiagnosticLabel(value:unknown):string|null{
 const code=oauthDiagnosticCode(value);if(!code)return null;
 const labels:Record<typeof stages[number],string>={code_exchange:'penukaran kode izin',token_exchange:'penukaran token akses',profile:'pemeriksaan profil',debug_token:'pemeriksaan izin token',refresh:'pembaruan akses',inspection:'pencocokan identitas aplikasi dan akun'};
 const stage=stages.find(s=>code.startsWith(`oauth_${s}_`))!;
 return `Login Threads belum terkonfirmasi pada tahap ${labels[stage]}. Kode diagnosis: ${code}.`;
}
