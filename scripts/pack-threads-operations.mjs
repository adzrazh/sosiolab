// Reproducible allowlisted overlay, bound to hashes of the actual installed base.
import {readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {Buffer} from 'node:buffer';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..'),out=join(root,'.local/threads-operations-package'),base='/opt/sosiolab/releases/20261024-threads-publishing-preparation',next='/opt/sosiolab/releases/20261024-threads-operations';
const files=[
 'package.json','apps/web/client/ThreadsPublishing.tsx','apps/web/client/ThreadsOperations.tsx','apps/web/server/threads-publishing-routes.ts',
 'apps/worker/threads-index.ts','apps/worker/threads-maintenance.ts','apps/worker/threads-maintenance-index.ts',
 'packages/domain/connections.ts','packages/domain/scheduler.ts','packages/domain/threads-operations.ts','packages/providers/operation-notification.ts',
 'packages/database/migrations/011_threads_operations.sql','scripts/backup.ts','scripts/backup-proof.mjs','scripts/operations-backup.ts','scripts/operations-receipt.ts','scripts/operation-notification-setup.ts','scripts/operations-clearance.ts',
 'deploy/backup-operations.sh','deploy/check-operations.sh',
 ...['threads-maintenance','operations-check','operations-backup'].flatMap(name=>['service','timer'].map(ext=>`deploy/sosiolab-${name}.${ext}`)),
 'dist/client/index.html',...(await readdir(join(root,'dist/client/assets'))).filter(n=>/^index-[A-Za-z0-9_-]+\.(js|css)$/.test(n)).map(n=>'dist/client/assets/'+n)
];
const migrations=(await readdir(join(root,'packages/database/migrations'))).filter(n=>/^00[1-9]_|^010_/.test(n)).map(n=>'packages/database/migrations/'+n);
const baseFiles=[...new Set([...files.filter(n=>!n.startsWith('dist/client/assets/')),...migrations,'package-lock.json','packages/providers/threads.ts','packages/providers/threads-oauth.ts','packages/providers/threads-credentials.ts','scripts/backup-proof.mjs'])];
const python=`import hashlib,json,pathlib,sys\nroot=pathlib.Path('${base}')\nassert str(root.resolve())=='${base}'\nr={}\nfor n in json.load(sys.stdin):\n p=root/n\n assert not p.is_symlink()\n r[n]=hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else None\nprint(json.dumps(r))\n`;
const encoded=Buffer.from(python).toString('base64');
const result=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni',`python3 -c "import base64;exec(base64.b64decode('${encoded}'))"`],{input:JSON.stringify(baseFiles),encoding:'utf8',windowsHide:true,timeout:60000});
if(result.status!==0)throw new Error('base_hash_audit_failed');
const manifest={base_release:base,new_release:next,base_hashes:JSON.parse(result.stdout),new_hashes:{}};
await mkdir(out,{recursive:true});
for(const name of files){const bytes=await readFile(join(root,name));manifest.new_hashes[name]=createHash('sha256').update(bytes).digest('hex');const target=join(out,name);await mkdir(resolve(target,'..'),{recursive:true});await writeFile(target,bytes);}
await writeFile(join(out,'threads-operations-manifest.json'),JSON.stringify(manifest,null,2));
const archive=join(root,'.local/threads-operations-20261024.tar.gz'),packed=spawnSync('tar',['-czf',archive,'-C',out,'threads-operations-manifest.json',...files],{stdio:'ignore',windowsHide:true});
if(packed.status!==0)throw new Error('archive_failed');
console.log(JSON.stringify({files:files.length,archive_sha256:createHash('sha256').update(await readFile(archive)).digest('hex'),installer_sha256:createHash('sha256').update(await readFile(join(root,'deploy/apply-threads-operations.sh'))).digest('hex')}));
