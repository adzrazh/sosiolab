// Candidate only: a full runtime payload, never a live installer.
import {readFile,writeFile,mkdir,readdir,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve,join,dirname} from 'node:path';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..'),sha=b=>createHash('sha256').update(b).digest('hex');
const inventory=JSON.parse(await readFile(join(root,'.local/production-20261030-inventory.json'),'utf8'));
if(inventory.schema!=='017_facebook_connections.sql'||Object.keys(inventory.base_hashes).length!==182||Date.now()-Date.parse(inventory.checked_at)>6*3600000)throw Error('fresh_f6a_baseline_required');
const tracked=spawnSync('git',['ls-files','-z','apps','packages','scripts','deploy','package.json','package-lock.json','tsconfig.json'],{cwd:root,encoding:'utf8',windowsHide:true});
if(tracked.status!==0)throw Error('tracked_source_required');
const names=tracked.stdout.split('\0').filter(Boolean);
async function walk(path){for(const entry of await readdir(join(root,path),{withFileTypes:true})){const name=path+'/'+entry.name;if(entry.isSymbolicLink())throw Error('symlink_forbidden');if(entry.isDirectory())await walk(name);else names.push(name);}}
await walk('dist/client');
const out=join(root,'.local/production-20261030-candidate'),hashes={};await mkdir(out,{recursive:true});
for(const name of names){
 if(!/^(?:(?:apps|packages|scripts|deploy|dist\/client)\/[A-Za-z0-9_./-]+|package(?:-lock)?\.json|tsconfig\.json)$/.test(name)||name.split('/').includes('..')||/\.(pem|key|log|age|dump)$/.test(name))throw Error('path_forbidden');
 const st=await lstat(join(root,name));if(!st.isFile()||st.isSymbolicLink()||st.size>5*1024*1024)throw Error('source_forbidden');
 const data=await readFile(join(root,name));hashes[name]=sha(data);await mkdir(dirname(join(out,name)),{recursive:true});await writeFile(join(out,name),data);
}
for(const [name,hash] of Object.entries(inventory.base_hashes))if(name.startsWith('packages/database/migrations/')&&hashes[name]!==hash)throw Error('immutable_migration_changed');
const manifest={version:1,candidate:true,installable:false,source_commit:spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).stdout.trim(),base_schema:inventory.schema,schema:'019_threads_media.sql',restore_tables:55,base_release:inventory.base_release,base_hashes:inventory.base_hashes,new_hashes:hashes,required_gate:'owner_readonly_database_preflight_and_validated_installer',mcp_remote:false,facebook_publisher:false};
await writeFile(join(out,'production-manifest.json'),JSON.stringify(manifest,null,2));
const archive=join(root,'.local/production-20261030-candidate.tar.gz');
if(spawnSync('tar',['-czf',archive,'-C',out,'production-manifest.json',...names],{windowsHide:true}).status!==0)throw Error('pack_failed');
await writeFile(archive+'.sha256',sha(await readFile(archive))+'\n');
console.log(JSON.stringify({candidate:true,installable:false,files:names.length,sha256:sha(await readFile(archive)),schema:manifest.schema,restore_tables:55}));
