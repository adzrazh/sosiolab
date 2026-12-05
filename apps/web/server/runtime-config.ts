import {isAbsolute,resolve} from 'node:path';
import {lstat,readFile} from 'node:fs/promises';
import type {Pool} from 'pg';
import {loadProviderVault,type TokenVault} from '../../../packages/security/token-vault.js';
import {ThreadsClient} from '../../../packages/providers/threads.js';
import {threadsOAuthGateway} from '../../../packages/providers/threads-oauth.js';
import type {ThreadsOAuthOptions} from './threads-oauth-routes.js';
import {InstagramOAuthClient,instagramGateway} from '../../../packages/providers/instagram-oauth.js';
import type {InstagramOAuthOptions} from './instagram-routes.js';
import {FacebookOAuthClient,facebookGateway} from '../../../packages/providers/facebook-oauth.js';
import type {FacebookOAuthOptions} from './facebook-routes.js';
export interface PublicInformation {operator:string;email:string;origin:string;auditRetentionDays:number;backupRetentionDays:number}
export interface RuntimeConfig {production:boolean;port:number;origin:string;keyringFile?:string;storageRoot:string;stagingRoot:string;publicInformation?:PublicInformation;threadsPublishingEnabled?:boolean;instagramPublishingEnabled?:boolean;facebookPublishingEnabled?:boolean;automaticScheduling?:boolean;threads?:{clientId:string;secretFile:string;redirectUri:string};instagram?:{clientId:string;secretFile:string;redirectUri:string};facebook?:{clientId:string;secretFile:string;redirectUri:string}}
const fail=()=>new Error('runtime_configuration_incomplete');
export async function automaticSchedulingGate(pool:Pool,enabled?:boolean){
 if(enabled&&!(await pool.query("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE name='020_owner_scheduled_publishing.sql') AS ready")).rows[0].ready)throw new Error('automatic_scheduling_schema_required');
}
export async function facebookPublishingGate(pool:Pool,enabled?:boolean){
 if(enabled&&!(await pool.query("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE name='021_facebook_reels.sql') AS ready")).rows[0].ready)throw new Error('facebook_publishing_schema_required');
}
export function runtimeConfig(env:NodeJS.ProcessEnv=process.env):RuntimeConfig{
 const production=env.NODE_ENV==='production',port=Number(env.PORT??'4310');
 if(!Number.isInteger(port)||port<1024||port>65535)throw fail();
 const origin=env.APP_ORIGIN??`http://127.0.0.1:${port}`;
 let url:URL;try{url=new URL(origin);}catch{throw fail();}
 if(url.origin!==origin||url.username||url.password||!['http:','https:'].includes(url.protocol)||production&&url.protocol!=='https:')throw fail();
 const r:RuntimeConfig={production,port,origin,keyringFile:env.SOSIOLAB_PROVIDER_KEYRING_FILE,storageRoot:env.SOSIOLAB_MEDIA_ROOT??resolve('.local/media'),stagingRoot:env.SOSIOLAB_STAGING_ROOT??resolve('.local/staging')};
 if(production){
  const db=env.DATABASE_URL?new URL(env.DATABASE_URL):null;
  if(!db||!['127.0.0.1','[::1]'].includes(db.hostname)||db.pathname!=='/sosiolab'||decodeURIComponent(db.username)!=='sosiolab_app'||!db.password||db.search||db.hash||!['postgres:','postgresql:'].includes(db.protocol))throw fail();
  if(!r.keyringFile||![r.keyringFile,r.storageRoot,r.stagingRoot].every(isAbsolute)||r.storageRoot===r.stagingRoot)throw fail();
  const operator=env.PUBLIC_OPERATOR_NAME?.trim(),email=env.PUBLIC_CONTACT_EMAIL?.trim();
  const audit=Number(env.PUBLIC_AUDIT_RETENTION_DAYS),backup=Number(env.PUBLIC_BACKUP_RETENTION_DAYS);
  if(env.PUBLIC_POLICY_APPROVED!=='true'||!operator||operator.length>100||/^(contoh|mockup|replace)\b/i.test(operator)||/[<>\r\n]/.test(operator)||!email||email.length>254||!/^[-a-zA-Z0-9_.+]+@[-a-zA-Z0-9.]+\.[A-Za-z]{2,}$/.test(email)||/@(?:example\.(?:com|org|net)|[^@]*\.(?:invalid|test|example|local))$/i.test(email)||![audit,backup].every(n=>Number.isInteger(n)&&n>=1&&n<=3650))throw fail();
  r.publicInformation={operator,email,origin,auditRetentionDays:audit,backupRetentionDays:backup};
 }
 if(env.SOSIOLAB_THREADS_OAUTH_ENABLED!==undefined&&!['true','false'].includes(env.SOSIOLAB_THREADS_OAUTH_ENABLED))throw fail();
 if(env.SOSIOLAB_THREADS_OAUTH_ENABLED==='true'){
  const clientId=env.THREADS_APP_ID,secretFile=env.THREADS_APP_SECRET_FILE,redirectUri=`${origin}/oauth/threads/callback`;
  if(!production||url.protocol!=='https:'||['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!clientId||!/^\d{1,32}$/.test(clientId)||!secretFile||!isAbsolute(secretFile)||env.THREADS_REDIRECT_URI!==redirectUri)throw fail();
  r.threads={clientId,secretFile,redirectUri};
 }
 if(env.SOSIOLAB_THREADS_PUBLISHING_ENABLED!==undefined&&!['true','false'].includes(env.SOSIOLAB_THREADS_PUBLISHING_ENABLED))throw fail();
 if(env.SOSIOLAB_THREADS_PUBLISHING_ENABLED==='true'){
  if(!production||!r.threads)throw fail();r.threadsPublishingEnabled=true;
 }
 if(env.SOSIOLAB_INSTAGRAM_OAUTH_ENABLED!==undefined&&!['true','false'].includes(env.SOSIOLAB_INSTAGRAM_OAUTH_ENABLED))throw fail();
 if(env.SOSIOLAB_INSTAGRAM_OAUTH_ENABLED==='true'){
  const clientId=env.INSTAGRAM_APP_ID,secretFile=env.INSTAGRAM_APP_SECRET_FILE,redirectUri=`${origin}/oauth/instagram/callback`;
  if(!production||url.protocol!=='https:'||['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!clientId||!/^[1-9][0-9]{0,31}$/.test(clientId)||!secretFile||!isAbsolute(secretFile)||env.INSTAGRAM_REDIRECT_URI!==redirectUri)throw fail();
  r.instagram={clientId,secretFile,redirectUri};
 }
 if(env.SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED!==undefined&&!['true','false'].includes(env.SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED))throw fail();
 if(env.SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED==='true'){
  if(!production||!r.instagram||env.SOSIOLAB_INSTAGRAM_MEDIA_EDGE_VERIFIED!=='true')throw fail();r.instagramPublishingEnabled=true;
 }
 if(env.SOSIOLAB_FACEBOOK_OAUTH_ENABLED!==undefined&&!['true','false'].includes(env.SOSIOLAB_FACEBOOK_OAUTH_ENABLED))throw fail();
 if(env.SOSIOLAB_FACEBOOK_OAUTH_ENABLED==='true'){
  const clientId=env.FACEBOOK_APP_ID,secretFile=env.FACEBOOK_APP_SECRET_FILE,redirectUri=`${origin}/oauth/facebook/callback`;
  if(!production||url.protocol!=='https:'||['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!clientId||!/^[1-9][0-9]{0,31}$/.test(clientId)||!secretFile||!isAbsolute(secretFile)||env.FACEBOOK_REDIRECT_URI!==redirectUri)throw fail();
  r.facebook={clientId,secretFile,redirectUri};
 }
 if(env.SOSIOLAB_FACEBOOK_PUBLISHING_ENABLED!==undefined&&!['true','false'].includes(env.SOSIOLAB_FACEBOOK_PUBLISHING_ENABLED))throw fail();
 if(env.SOSIOLAB_FACEBOOK_PUBLISHING_ENABLED==='true'){
  if(!production||!r.facebook||env.SOSIOLAB_AUTOMATIC_SCHEDULING!=='true')throw fail();r.facebookPublishingEnabled=true;
 }
 if(env.SOSIOLAB_AUTOMATIC_SCHEDULING!==undefined&&!['true','false'].includes(env.SOSIOLAB_AUTOMATIC_SCHEDULING))throw fail();
 if(env.SOSIOLAB_AUTOMATIC_SCHEDULING==='true'){if(!r.threadsPublishingEnabled&&!r.instagramPublishingEnabled&&!r.facebookPublishingEnabled)throw fail();r.automaticScheduling=true;}
 return r;
}
export async function privateTextFile(path:string):Promise<string>{
 try{
  const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size<1||stat.size>8192||process.platform!=='win32'&&(stat.mode&0o077)!==0)throw fail();
  const secret=(await readFile(path,'utf8')).trim();if(!/^[\x21-\x7e]{1,8192}$/.test(secret))throw fail();return secret;
 }catch{throw fail();}
}
export async function runtimeServices(config:RuntimeConfig):Promise<{vault?:TokenVault;threadsOAuth?:ThreadsOAuthOptions;instagramOAuth?:InstagramOAuthOptions;facebookOAuth?:FacebookOAuthOptions}>{
 const vault=await loadProviderVault(config.keyringFile);
 if(config.production&&!vault||config.threads&&!vault||config.instagram&&!vault||config.facebook&&!vault)throw fail();
 const services:{vault?:TokenVault;threadsOAuth?:ThreadsOAuthOptions;instagramOAuth?:InstagramOAuthOptions;facebookOAuth?:FacebookOAuthOptions}={vault};
 if(config.threads){const clientSecret=await privateTextFile(config.threads.secretFile),client=new ThreadsClient(fetch);services.threadsOAuth={client,clientId:config.threads.clientId,redirectUri:config.threads.redirectUri,gateway:threadsOAuthGateway(client,{...config.threads,clientSecret})};}
 if(config.instagram){const clientSecret=await privateTextFile(config.instagram.secretFile),client=new InstagramOAuthClient(fetch);services.instagramOAuth={client,clientId:config.instagram.clientId,redirectUri:config.instagram.redirectUri,gateway:instagramGateway(client,{...config.instagram,clientSecret})};}
 if(config.facebook){const clientSecret=await privateTextFile(config.facebook.secretFile),client=new FacebookOAuthClient(fetch);services.facebookOAuth={client,clientId:config.facebook.clientId,redirectUri:config.facebook.redirectUri,gateway:facebookGateway(client,{...config.facebook,clientSecret})};}
 return services;
}
export async function productionAuthGate(pool:Pool,vault:TokenVault|undefined,allowLivePublishing=false):Promise<void>{
 if(!vault)throw fail();
 const owners=await pool.query("SELECT u.id,m.workspace_id,f.secret_ciphertext FROM users u JOIN memberships m ON m.user_id=u.id AND m.role='owner' LEFT JOIN owner_mfa f ON f.user_id=u.id AND f.workspace_id=m.workspace_id WHERE u.disabled_at IS NULL");
 if(!owners.rowCount)throw fail();
 for(const owner of owners.rows){
  if(!owner.secret_ciphertext||!/^[A-Z2-7]{32}$/.test(vault.open({workspaceId:owner.workspace_id,userId:owner.id,purpose:'owner_totp'},owner.secret_ciphertext)))throw fail();
 }
 const hasInvitations=Boolean((await pool.query("SELECT to_regclass('installation_administrators') AS name")).rows[0].name);
 if(hasInvitations){
  const admin=await pool.query('SELECT user_id,workspace_id FROM installation_administrators');
  if(admin.rowCount!==1||!owners.rows.some(o=>o.id===admin.rows[0].user_id&&o.workspace_id===admin.rows[0].workspace_id))throw fail();
 }else if(owners.rowCount!==1)throw fail();
 if(!allowLivePublishing&&(await pool.query('SELECT 1 FROM workspaces WHERE NOT publishing_paused UNION ALL SELECT 1 FROM brands WHERE NOT publishing_paused UNION ALL SELECT 1 FROM social_accounts WHERE NOT publishing_paused')).rowCount)throw fail();
}
