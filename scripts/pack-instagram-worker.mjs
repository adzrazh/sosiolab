// Read-only current F5D inventory; creates a local, fixed-scope IG worker package (publisher stays off).
import {readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join,resolve,dirname} from 'node:path';
import {Buffer} from 'node:buffer';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..'),base='/opt/sosiolab/releases/20261024-threads-operations';
const sources=["apps/web/client/Editorial.tsx", "apps/web/client/InstagramConnections.tsx", "apps/web/client/InstagramImageReview.tsx", "apps/web/client/InstagramPublishing.tsx", "apps/web/client/Panel.tsx", "apps/web/client/editorial.css", "apps/web/client/threads-publishing.css", "apps/web/server/app.ts", "apps/web/server/f2-routes.ts", "apps/web/server/index.ts", "apps/web/server/instagram-media-routes.ts", "apps/web/server/instagram-publishing-routes.ts", "apps/web/server/runtime-config.ts", "apps/worker/instagram-index.ts", "apps/worker/instagram.ts", "apps/worker/threads-maintenance-index.ts", "apps/worker/threads-maintenance.ts", "deploy/backup-operations.sh", "deploy/sosiolab-instagram-worker.service", "package.json", "packages/database/migrations/013_instagram_images.sql", "packages/database/migrations/014_instagram_media_fetch.sql", "packages/database/migrations/015_instagram_worker.sql", "packages/domain/connection-access.ts", "packages/domain/editorial-types.ts", "packages/domain/editorial.ts", "packages/domain/instagram-connections.ts", "packages/domain/instagram-images.ts", "packages/domain/instagram-media-fetch.ts", "packages/domain/instagram-media.ts", "packages/domain/instagram-readiness.ts", "packages/domain/scheduler-types.ts", "packages/domain/scheduler.ts", "packages/providers/instagram-image.ts", "packages/providers/instagram-publishing.ts", "packages/providers/operation-notification.ts", "scripts/backup.ts", "scripts/instagram-readiness.ts", "scripts/operations-schema.d.mts", "scripts/operations-schema.mjs"];
const assets=(await readdir(join(root,'dist/client/assets'))).filter(n=>/^index-[A-Za-z0-9_-]+\.(js|css)$/.test(n)).map(n=>'dist/client/assets/'+n);
if(assets.length!==2||!assets.some(n=>n.endsWith('.js'))||!assets.some(n=>n.endsWith('.css')))throw new Error('build_required');
const files=[...sources,'dist/client/index.html',...assets];
const python=[
 'import hashlib,json,pathlib,sys',
 'root=pathlib.Path('+JSON.stringify(base)+')',
 'assert str(root.resolve())==str(root) and not root.is_symlink()',
 'names=set(json.load(sys.stdin))|{"package.json","package-lock.json"}',
 'for folder in ["apps","packages","scripts","deploy"]:',
 ' for p in (root/folder).rglob("*"):',
 '  if p.is_file() and p.suffix in [".ts",".tsx",".mjs",".sql",".sh",".css",".service",".timer",".py"]:',
 '   assert not p.is_symlink() and p.resolve().is_relative_to(root)',
 '   names.add(str(p.relative_to(root)))',
 'result={}',
 'for name in sorted(names):',
 ' p=root/name;assert not p.is_symlink()',
 ' result[name]=hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else None',
 'print(json.dumps(result))'
].join('\n');
const encoded=Buffer.from(python).toString('base64');
const result=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni','python3 -c "import base64;exec(base64.b64decode(\''+encoded+'\'))"'],{input:JSON.stringify(files),encoding:'utf8',windowsHide:true,timeout:60000});
if(result.status!==0)throw new Error('base_inventory_failed');
const baseline=JSON.parse(result.stdout);
const migrations=Object.entries(baseline).filter(([n,v])=>v!==null&&n.startsWith('packages/database/migrations/'));
if(migrations.length!==12||!migrations.some(([n])=>n.endsWith('/012_instagram_connections.sql')))throw new Error('base_schema_mismatch');
for(const [name,value] of migrations)if(createHash('sha256').update(await readFile(join(root,name))).digest('hex')!==value)throw new Error('immutable_migration_mismatch');
if(baseline['package-lock.json']!==createHash('sha256').update(await readFile(join(root,'package-lock.json'))).digest('hex'))throw new Error('dependencies_changed');
const introduced=sources.filter(n=>baseline[n]===null);
await writeFile(join(root,'.local/instagram-worker-new-paths.json'),JSON.stringify(introduced,null,2));
const out=join(root,'.local/instagram-worker-package');
const manifest={base_release:base,base_hashes:baseline,new_hashes:{}};
await mkdir(out,{recursive:true});
for(const name of files){
 const bytes=await readFile(join(root,name)),dest=join(out,name);
 await mkdir(dirname(dest),{recursive:true});await writeFile(dest,bytes);
 manifest.new_hashes[name]=createHash('sha256').update(bytes).digest('hex');
}
await writeFile(join(out,'instagram-worker-manifest.json'),JSON.stringify(manifest,null,2));
const archive=join(root,'.local/instagram-worker-20261025.tar.gz');
if(spawnSync('tar',['-czf',archive,'-C',out,'instagram-worker-manifest.json',...files],{stdio:'ignore',windowsHide:true}).status!==0)throw new Error('archive_failed');
const hashes={files:files.length,protected_files:Object.keys(baseline).length};
for(const [key,name] of Object.entries({archive_sha256:'.local/instagram-worker-20261025.tar.gz',installer_sha256:'deploy/apply-instagram-worker.sh',helper_sha256:'deploy/instagram-worker-files.py'}))hashes[key]=createHash('sha256').update(await readFile(join(root,name))).digest('hex');
await writeFile(join(root,'.local/instagram-worker-hashes.json'),JSON.stringify(hashes,null,2));
console.log(JSON.stringify({...hashes,introduced}));
