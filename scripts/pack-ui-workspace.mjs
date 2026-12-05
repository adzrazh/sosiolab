// UI-only projection over the exact, freshly inventoried production schema015 release.
import {readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import console from 'node:console';
import process from 'node:process';
import {Buffer} from 'node:buffer';
export const sha=data=>createHash('sha256').update(data).digest('hex');
export function projectApp(source){
 const replace=(a,b)=>{if(!source.includes(a))throw new Error('production_app_anchor');source=source.replace(a,b);};
 if(/PublishingCalendarService|InstagramOperationsService|dashboard\/overview/.test(source))throw new Error('already_projected');
 replace("import {DashboardService} from '../../../packages/domain/dashboard.js';","import {DashboardService} from '../../../packages/domain/dashboard.js';\nimport {PublishingCalendarService} from '../../../packages/domain/publishing-calendar.js';\nimport {InstagramOperationsService} from '../../../packages/domain/instagram-operations.js';");
 replace('  const dashboard = new DashboardService(options.pool);','  const dashboard = new DashboardService(options.pool);\n  const publishingCalendar = new PublishingCalendarService(options.pool);');
 replace("  app.get<{Querystring:{brand_id?:string}}>('/api/v1/dashboard',",`  app.get<{Querystring:{brand_id?:string;days?:string}}>('/api/v1/dashboard/overview',async(request,reply)=>{
    const session=await authenticated(request,reply);if(!session)return;
    return {overview:await dashboard.overview(principal(session),request.query.brand_id,request.query.days===undefined?30:Number(request.query.days))};
  });
  app.get<{Querystring:{brand_id?:string;from?:string;to?:string;timezone?:string}}>('/api/v1/publishing-calendar',async(request,reply)=>{
    const session=await authenticated(request,reply);if(!session)return;
    const {brand_id,from,to,timezone}=request.query;
    if(typeof brand_id!=='string'||typeof from!=='string'||typeof to!=='string'||(timezone!==undefined&&typeof timezone!=='string'))throw new DomainError(422,'calendar_query_invalid','Pilih brand dan rentang kalender.');
    return {calendar:await publishingCalendar.read(principal(session),{brand_id,from,to,timezone})};
  });
  app.get<{Querystring:{brand_id?:string}}>('/api/v1/instagram-publishing/operations',async(request,reply)=>{
    const session=await authenticated(request,reply);if(!session)return;
    if(typeof request.query.brand_id!=='string')throw new DomainError(422,'brand_required','Pilih brand aktif.');
    return {operations:await new InstagramOperationsService(options.pool,{configured:Boolean(options.providerVault&&options.instagramOAuth),runtimeEnabled:Boolean(options.instagramPublishingEnabled),appId:options.instagramOAuth?.clientId}).read(principal(session),request.query.brand_id)};
  });
  app.get<{Querystring:{brand_id?:string}}>('/api/v1/dashboard',`);
 replace("const privateRoutes = ['/app', '/app/brands',","const privateRoutes = ['/app', '/app/overview', '/app/brands/manage', '/app/calendar/list', '/app/brands',");
 return source;
}
export async function pack(root){
 const inventory=JSON.parse(await readFile(join(root,'.local/ui-workspace-inventory.json'),'utf8'));
 if(inventory.base_release!=='/opt/sosiolab/releases/20261024-threads-operations'||Date.now()-Date.parse(inventory.checked_at)>6*3600000)throw new Error('fresh_actual_inventory_required');
 const baseline=join(root,'.local/ui-workspace-baseline'),out=join(root,'.local/ui-workspace-package');
 for(const [name,hash] of Object.entries(inventory.base_hashes))if(sha(await readFile(join(baseline,name)))!==hash)throw new Error('base_source_mismatch');
 if(Object.keys(inventory.base_hashes).filter(n=>n.startsWith('packages/database/migrations/')).length!==15)throw new Error('schema015_required');
 const payload=new Map();
 payload.set('apps/web/server/app.ts',Buffer.from(projectApp(await readFile(join(baseline,'apps/web/server/app.ts'),'utf8'))));
 for(const name of ['packages/domain/dashboard.ts','packages/domain/publishing-calendar.ts'])payload.set(name,await readFile(join(root,name)));
 const legacy=spawnSync('git',['show','31bf77a:packages/domain/instagram-operations.ts'],{cwd:root,encoding:'utf8',windowsHide:true});
 if(legacy.status!==0||!legacy.stdout.includes('routine_permission_available:false')||legacy.stdout.includes('instagram_operating_permits'))throw new Error('schema015_read_model_required');
 // DTO optional field keeps current client types compatible; capability remains literally false.
 const operations=legacy.stdout.replace('pilot_gate_ready:boolean;pilot_valid_until:string|null;needs_review:number}[];',"pilot_gate_ready:boolean;pilot_valid_until:string|null;needs_review:number;routine?:{operation_version:number;permit:{id:string;valid_until:string}|null;gate_ready:boolean}}[];");
 if(!operations.includes('routine?:'))throw new Error('dto_anchor');
 payload.set('packages/domain/instagram-operations.ts',Buffer.from(operations));
 for(const name of await readdir(join(root,'apps/web/client')))if(/\.(tsx?|css)$/.test(name)){
  const path='apps/web/client/'+name,data=await readFile(join(root,path));if(sha(data)!==inventory.base_hashes[path])payload.set(path,data);
 }
 payload.set('dist/client/index.html',await readFile(join(root,'dist/client/index.html')));
 const assets=(await readdir(join(root,'dist/client/assets'))).filter(n=>/^(index|Calendar)-[A-Za-z0-9_-]+\.(js|css)$/.test(n));
 if(assets.length!==3||assets.filter(n=>n.endsWith('.js')).length!==2)throw new Error('current_build_required');
 for(const name of assets)payload.set('dist/client/assets/'+name,await readFile(join(root,'dist/client/assets',name)));
 const manifest={version:1,base_release:inventory.base_release,source_commit:spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).stdout.trim(),schema:'015_instagram_worker.sql',base_hashes:{...inventory.base_hashes},new_hashes:{}};
 await mkdir(out,{recursive:true});
 for(const [name,data] of payload){await mkdir(dirname(join(out,name)),{recursive:true});await writeFile(join(out,name),data);manifest.new_hashes[name]=sha(data);if(!(name in manifest.base_hashes))manifest.base_hashes[name]=null;}
 await writeFile(join(out,'ui-workspace-manifest.json'),JSON.stringify(manifest,null,2));
 const archive=join(root,'.local/ui-workspace-20261027.tar.gz');
 if(spawnSync('tar',['-czf',archive,'-C',out,'ui-workspace-manifest.json',...payload.keys()],{windowsHide:true}).status!==0)throw new Error('archive_failed');
 const hashes={files:payload.size,protected_files:Object.keys(manifest.base_hashes).length};
 for(const [key,file] of Object.entries({archive_sha256:'.local/ui-workspace-20261027.tar.gz',installer_sha256:'deploy/apply-ui-workspace.sh',helper_sha256:'deploy/ui-workspace-files.py',guard_sha256:'deploy/ui-workspace-guard.mjs'}))hashes[key]=sha(await readFile(join(root,file)));
 await writeFile(join(root,'.local/ui-workspace-hashes.json'),JSON.stringify(hashes,null,2));console.log(JSON.stringify(hashes));return manifest;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))await pack(resolve(import.meta.dirname,'..'));
