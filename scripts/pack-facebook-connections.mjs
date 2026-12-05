import {readFile,writeFile,mkdir,readdir,symlink,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Buffer} from 'node:buffer';
import process from 'node:process';
import console from 'node:console';
export const sha=data=>createHash('sha256').update(data).digest('hex');
const once=(source,a,b)=>{if(source.split(a).length!==2)throw new Error('facebook_projection_anchor');return source.replace(a,b);};
export function projectFacebookApp(source){
 if(source.includes('FacebookConnection')||source.includes('registerFacebookRoutes')||!source.includes('PublishingCalendarService'))throw new Error('ux6_base_required');
 source=once(source,"import {registerInstagramRoutes,type InstagramOAuthOptions} from './instagram-routes.js';","import {registerInstagramRoutes,type InstagramOAuthOptions} from './instagram-routes.js';\nimport {registerFacebookRoutes,type FacebookOAuthOptions} from './facebook-routes.js';");
 source=once(source,'  instagramOAuth?: InstagramOAuthOptions;','  instagramOAuth?: InstagramOAuthOptions;\n  facebookOAuth?: FacebookOAuthOptions;');
 source=once(source,"  if(options.instagramOAuth&&(!secureCookies||!options.providerVault))throw new Error('oauth_requires_secure_storage');","  if(options.instagramOAuth&&(!secureCookies||!options.providerVault))throw new Error('oauth_requires_secure_storage');\n  if(options.facebookOAuth&&(!secureCookies||!options.providerVault))throw new Error('oauth_requires_secure_storage');");
 source=once(source,'  await registerInstagramRoutes(app,{pool:options.pool,vault:options.providerVault,oauth:options.instagramOAuth,authenticate:authenticated,principal});','  await registerInstagramRoutes(app,{pool:options.pool,vault:options.providerVault,oauth:options.instagramOAuth,authenticate:authenticated,principal});\n  await registerFacebookRoutes(app,{pool:options.pool,vault:options.providerVault,oauth:options.facebookOAuth,authenticate:authenticated,principal});');
 return once(source,"'/app/accounts/instagram',","'/app/accounts/instagram', '/app/accounts/facebook',");
}
export function projectFacebookRuntime(source){
 if(source.includes('FacebookOAuth'))throw new Error('already_projected');
 source=once(source,"import type {InstagramOAuthOptions} from './instagram-routes.js';","import type {InstagramOAuthOptions} from './instagram-routes.js';\nimport {FacebookOAuthClient,facebookGateway} from '../../../packages/providers/facebook-oauth.js';\nimport type {FacebookOAuthOptions} from './facebook-routes.js';");
 source=once(source,'instagram?:{clientId:string;secretFile:string;redirectUri:string}}','instagram?:{clientId:string;secretFile:string;redirectUri:string};facebook?:{clientId:string;secretFile:string;redirectUri:string}}');
 source=once(source,' return r;',` if(env.SOSIOLAB_FACEBOOK_OAUTH_ENABLED!==undefined&&!['true','false'].includes(env.SOSIOLAB_FACEBOOK_OAUTH_ENABLED))throw fail();
 if(env.SOSIOLAB_FACEBOOK_OAUTH_ENABLED==='true'){
  const clientId=env.FACEBOOK_APP_ID,secretFile=env.FACEBOOK_APP_SECRET_FILE,redirectUri=\x60\x24{origin}/oauth/facebook/callback\x60;
  if(!production||url.protocol!=='https:'||['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!clientId||!/^[1-9][0-9]{0,31}$/.test(clientId)||!secretFile||!isAbsolute(secretFile)||env.FACEBOOK_REDIRECT_URI!==redirectUri)throw fail();
  r.facebook={clientId,secretFile,redirectUri};
 }
 return r;`);
 source=source.replaceAll('instagramOAuth?:InstagramOAuthOptions}','instagramOAuth?:InstagramOAuthOptions;facebookOAuth?:FacebookOAuthOptions}');
 source=once(source,'config.instagram&&!vault)throw fail();','config.instagram&&!vault||config.facebook&&!vault)throw fail();');
 source=once(source,' return services;'," if(config.facebook){const clientSecret=await privateTextFile(config.facebook.secretFile),client=new FacebookOAuthClient(fetch);services.facebookOAuth={client,clientId:config.facebook.clientId,redirectUri:config.facebook.redirectUri,gateway:facebookGateway(client,{...config.facebook,clientSecret})};}\n return services;");
 return source;
}
export const BACKEND=['apps/web/server/app.ts','apps/web/server/index.ts','apps/web/server/runtime-config.ts','apps/web/server/facebook-routes.ts','packages/domain/facebook-connections.ts','packages/providers/facebook-oauth.ts','packages/security/token-vault.ts','packages/database/migrations/016_instagram_routine.sql','packages/database/migrations/017_facebook_connections.sql','scripts/backup.ts','scripts/operations-schema.mjs','scripts/operations-schema.d.mts','deploy/backup-operations.sh'];
export const RETAIN=['packages/database/migrations/016_instagram_routine.sql','packages/database/migrations/017_facebook_connections.sql','scripts/backup.ts','scripts/operations-schema.mjs','scripts/operations-schema.d.mts','deploy/backup-operations.sh'];
export async function packFacebook(root){
 const inventory=JSON.parse(await readFile(join(root,'.local/facebook-inventory.json'),'utf8')),baseline=join(root,'.local/facebook-baseline'),out=join(root,'.local/facebook-package');
 if(inventory.base_release!=='/opt/sosiolab/releases/20261024-threads-operations'||inventory.schema!=='015_instagram_worker.sql'||Date.now()-Date.parse(inventory.checked_at)>6*3600000||Object.keys(inventory.base_hashes).length<157)throw new Error('fresh_baseline_required');
 for(const [name,hash] of Object.entries(inventory.base_hashes))if(sha(await readFile(join(baseline,name)))!==hash)throw new Error('baseline_hash_mismatch');
 const payload=new Map(),get=name=>readFile(join(baseline,name),'utf8');
 payload.set('apps/web/server/app.ts',Buffer.from(projectFacebookApp(await get('apps/web/server/app.ts'))));
 payload.set('apps/web/server/runtime-config.ts',Buffer.from(projectFacebookRuntime(await get('apps/web/server/runtime-config.ts'))));
 payload.set('apps/web/server/index.ts',Buffer.from(once(await get('apps/web/server/index.ts'),'instagramOAuth:services.instagramOAuth,','instagramOAuth:services.instagramOAuth,facebookOAuth:services.facebookOAuth,')));
 for(const name of BACKEND)if(!payload.has(name))payload.set(name,await readFile(join(root,name)));
 for(const name of await readdir(join(root,'apps/web/client')))if(/\.(tsx?|css)$/.test(name)){const key='apps/web/client/'+name,data=await readFile(join(root,key));if(sha(data)!==inventory.base_hashes[key])payload.set(key,data);}
 payload.set('dist/client/index.html',await readFile(join(root,'dist/client/index.html')));
 const assets=(await readdir(join(root,'dist/client/assets'))).filter(n=>/^(index|Calendar)-[A-Za-z0-9_-]+\.(js|css)$/.test(n));if(assets.length!==3)throw new Error('current_build_required');
 for(const n of assets)payload.set('dist/client/assets/'+n,await readFile(join(root,'dist/client/assets',n)));
 const manifest={version:1,base_release:inventory.base_release,base_schema:'015_instagram_worker.sql',schema:'017_facebook_connections.sql',restore_tables:52,base_hashes:{...inventory.base_hashes},new_hashes:{},retain_after_migration:RETAIN};
 await mkdir(out,{recursive:true});
 for(const [name,data] of payload){const path=join(out,name);await mkdir(dirname(path),{recursive:true});await writeFile(path,data);manifest.new_hashes[name]=sha(data);if(!(name in manifest.base_hashes))manifest.base_hashes[name]=null;}
 await writeFile(join(out,'facebook-manifest.json'),JSON.stringify(manifest,null,2));
 const archive=join(root,'.local/facebook-connections-20261027.tar.gz');if(spawnSync('tar',['-czf',archive,'-C',out,'facebook-manifest.json',...payload.keys()],{windowsHide:true}).status!==0)throw new Error('archive_failed');
 // Disposable local copy for real PostgreSQL/HTTP/browser checks, using the effective production code.
 const effective=join(root,'.local/facebook-effective'),before=join(root,'.local/facebook-before');for(const dir of [before,effective])await mkdir(dir,{recursive:true});
 for(const name of Object.keys(inventory.base_hashes))for(const dir of [before,effective]){const path=join(dir,name);await mkdir(dirname(path),{recursive:true});await writeFile(path,await readFile(join(baseline,name)));}
 for(const [name,data] of payload){const path=join(effective,name);await mkdir(dirname(path),{recursive:true});await writeFile(path,data);}
 for(const name of ['scheduler-fixture.ts','live-pilot-fixture.ts','facebook-fixture.ts','e2e-server.ts','e2e-teardown.ts','e2e-fixtures.ts']){await mkdir(join(effective,'tests'),{recursive:true});await writeFile(join(effective,'tests',name),await readFile(join(root,'tests',name)));if(['scheduler-fixture.ts','live-pilot-fixture.ts'].includes(name)){await mkdir(join(before,'tests'),{recursive:true});await writeFile(join(before,'tests',name),await readFile(join(root,'tests',name)));}}
 await mkdir(join(effective,'tests/e2e'),{recursive:true});for(const name of await readdir(join(root,'tests/e2e')))if(name.endsWith('.spec.ts'))await writeFile(join(effective,'tests/e2e',name),await readFile(join(root,'tests/e2e',name)));
 const typeconfig=JSON.parse(await readFile(join(root,'tsconfig.json'),'utf8'));typeconfig.include=['apps/**/*.ts','apps/**/*.tsx','packages/**/*.ts','scripts/backup.ts'];
 await writeFile(join(effective,'tsconfig.json'),JSON.stringify(typeconfig,null,2));await writeFile(join(effective,'playwright.config.ts'),await readFile(join(root,'playwright.config.ts')));
 for(const dir of [before,effective]){const modules=join(dir,'node_modules');try{const s=await lstat(modules);if(!s.isSymbolicLink())throw new Error('effective_modules_invalid');}catch(e){if(e.code!=='ENOENT')throw e;await symlink(join(root,'node_modules'),modules,process.platform==='win32'?'junction':'dir');}}
 console.log(JSON.stringify({payload_files:payload.size,protected_files:Object.keys(manifest.base_hashes).length,schema:manifest.schema,restore_tables:52,archive_sha256:sha(await readFile(archive)),production_writes:0}));return manifest;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))await packFacebook(resolve(import.meta.dirname,'..'));
