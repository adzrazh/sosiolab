// Freeze a narrow overlay against the actual verified019 release; never deploy full main.
import {readFile,writeFile,mkdir,readdir,mkdtemp} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve,join,relative} from 'node:path';
import {Buffer} from 'node:buffer';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..'),hash=b=>createHash('sha256').update(b).digest('hex');
const BASE='/opt/sosiolab/releases/20261030-workspace019',NEW='/opt/sosiolab/releases/20261108-scheduled020',RB='/opt/sosiolab/releases/20261108-rollback019-compat020';
function run(cmd,args,input){const r=spawnSync(cmd,args,{cwd:root,input,encoding:input===undefined?undefined:'utf8',windowsHide:true,timeout:60000});if(r.status!==0)throw Error('pack_command_failed');return r.stdout;}
const runtime=JSON.parse(run('python',['-c',"import ast,json; m=ast.parse(open('deploy/scheduled-release.py').read()); print(json.dumps(sorted(ast.literal_eval(next(n.value for n in m.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='RUNTIME' for t in n.targets))))))"]).toString());
const compatibility=['package.json','package-lock.json','tsconfig.json'];
const inspect=String.raw`import hashlib,json,pathlib,stat
root=pathlib.Path(${JSON.stringify(BASE)});assert pathlib.Path('/opt/sosiolab/current').resolve()==root
p=root/'release-proof.json';s=p.lstat();assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
raw=p.read_bytes();proof=json.loads(raw);assert all(hashlib.sha256((root/n).read_bytes()).hexdigest()==h for n,h in proof.items())
names=json.loads(${JSON.stringify(JSON.stringify([...runtime,...compatibility]))})
norm={n:hashlib.sha256((root/n).read_bytes().replace(b'\r\n',b'\n')).hexdigest() for n in names if n in proof}
print(json.dumps({'base_proof_sha256':hashlib.sha256(raw).hexdigest(),'base_files':proof,'normalized':norm}))
`;
const ssh=['-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni'];
const baseline=JSON.parse(run('ssh',[...ssh,'python3 -'],inspect));
for(const n of compatibility)if(hash(Buffer.from((await readFile(resolve(root,n),'utf8')).replaceAll('\r\n','\n')))!==baseline.normalized[n])throw Error('baseline_dependency_diff:'+n);
for(const n of runtime)if(n in baseline.base_files&&!n.startsWith('deploy/')){
 const old=run('git',['show','HEAD:'+n]);
 if(hash(Buffer.from(old.toString('utf8').replaceAll('\r\n','\n')))!==baseline.normalized[n])throw Error('baseline_source_diff:'+n);
}
const directory=await mkdtemp(resolve(root,'.local/scheduled-candidate-')),payload=join(directory,'payload'),files={};
async function add(name,data){const p=join(payload,...name.split('/'));await mkdir(resolve(p,'..'),{recursive:true});await writeFile(p,data);files[name]=hash(data);}
for(const n of runtime){
 let data=await readFile(resolve(root,n));
 if(n==='deploy/backup-operations.sh'||n==='deploy/check-operations.sh'){
  const needle='[[ "$(readlink -f /opt/sosiolab/current)" == /opt/sosiolab/releases/20261024-threads-operations ]]';
  let s=data.toString('utf8').replaceAll('\r\n','\n');if(s.split(needle).length!==2)throw Error('script_projection_required');
  s=s.replace(needle,`case "$(readlink -f /opt/sosiolab/current)" in ${BASE}|${NEW}|${RB}) ;; *) exit 1;; esac`).replaceAll('runuser -u','/usr/sbin/runuser -u');data=Buffer.from(s);
 }
 await add(n,data);
}
async function walk(dir){for(const item of await readdir(dir,{withFileTypes:true})){const p=join(dir,item.name);if(item.isDirectory())await walk(p);else if(item.isFile())await add(relative(root,p).replaceAll('\\','/'),await readFile(p));else throw Error('dist_symlink');}}
await walk(resolve(root,'dist/client'));
const audit=JSON.parse(await readFile(resolve(root,'.local/production-scheduled-audit-20261108.json'),'utf8'));
if(!audit.completed||!audit.read_only||!audit.source_verified||audit.audit_sha256!=='5858a6dc5c204b1aa5a2fc7f17401c9dd3cf9f1e56b30ee09a2fe930da69085e')throw Error('verified_audit_required');
const helpers={};
for(const [name,path] of Object.entries({'scheduled-release.py':'deploy/scheduled-release.py','scheduled-release-guard.mjs':'deploy/scheduled-release-guard.mjs','release-public-check.mjs':'deploy/release-public-check.mjs'}))helpers[name]={path,sha256:hash(await readFile(resolve(root,path)))};
const manifest={version:1,base:BASE,base_proof_sha256:baseline.base_proof_sha256,base_files:baseline.base_files,files,policy_scope:{workspace_id:audit.workspace_id,brand_id:audit.brand_id},installer:Object.fromEntries(Object.entries(helpers).map(([n,v])=>[n,v.sha256]))};
await writeFile(join(directory,'manifest.json'),JSON.stringify(manifest,null,2));
const archive=resolve(root,'.local/scheduled-20261108.tar.gz');run('tar',['-czf',archive,'-C',directory,'manifest.json',...Object.keys(files).sort().map(n=>'payload/'+n)]);
const archiveHash=hash(await readFile(archive)),stage='/home/moni/sosiolab-scheduled-release-20261108-'+archiveHash.slice(0,12),admin='/opt/sosiolab/admin/scheduled-release-'+archiveHash.slice(0,12);
run('ssh',[...ssh,'python3 -'],`import pathlib,stat\np=pathlib.Path(${JSON.stringify(stage)});p.mkdir(mode=0o700,exist_ok=True);assert p.resolve()==p and p.stat().st_uid==1001 and stat.S_IMODE(p.stat().st_mode)==0o700\n`);
for(const [name,item] of Object.entries(helpers)){
 run('scp',['-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',resolve(root,item.path),'moni@botmoni:'+stage+'/'+name]);
}
run('scp',['-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',archive,'moni@botmoni:'+stage+'/candidate.tar.gz']);
const expected=Object.fromEntries(Object.entries(helpers).map(([n,v])=>[n,v.sha256]));
const code=String.raw`import hashlib,os,pathlib,pwd,stat,sys
assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and os.isatty(0)
os.umask(0o077)
stage=pathlib.Path(${JSON.stringify(stage)});admin=pathlib.Path(${JSON.stringify(admin)});expected=${JSON.stringify(expected)}
assert stage.resolve()==stage and stage.stat().st_uid==pwd.getpwnam('moni').pw_uid and stat.S_IMODE(stage.stat().st_mode)==0o700
assert admin.parent.resolve()==admin.parent and admin.parent.stat().st_uid==0 and not admin.parent.stat().st_mode&0o022
admin.mkdir(mode=0o755,exist_ok=True);assert admin.resolve()==admin and admin.stat().st_uid==0 and not admin.stat().st_mode&0o022;admin.chmod(0o755)
for name,h in expected.items():
 p=stage/name;s=p.lstat();assert stat.S_ISREG(s.st_mode) and not p.is_symlink() and s.st_size<100000
 data=p.read_bytes();assert hashlib.sha256(data).hexdigest()==h
 out=admin/name
 if out.exists():assert out.resolve()==out and out.stat().st_uid==0 and stat.S_IMODE(out.stat().st_mode)==0o644 and hashlib.sha256(out.read_bytes()).hexdigest()==h
 else:
  fd=os.open(out,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o644)
  with os.fdopen(fd,'wb') as f:f.write(data);os.fchmod(f.fileno(),0o644)
p=stage/'candidate.tar.gz';assert p.resolve()==p and p.stat().st_size<20*1024*1024 and hashlib.sha256(p.read_bytes()).hexdigest()==${JSON.stringify(archiveHash)}
phase=sys.argv[1];assert phase in ['prepare','migrate','activate']
os.execv('/usr/bin/python3',['python3',str(admin/'scheduled-release.py'),phase,str(admin),str(stage),${JSON.stringify(archiveHash)}])
`;
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
await writeFile(resolve(root,'.local/scheduled-release-owner.json'),JSON.stringify({archive:'.local/scheduled-20261108.tar.gz',archive_sha256:archiveHash,stage,admin,files:helpers,command:'sudo -- /usr/bin/python3 -c '+quote(code),baseline_proof_sha256:baseline.base_proof_sha256,candidate_directory:directory},null,2));
await writeFile(resolve(root,'.local/scheduled-release-manifest.json'),JSON.stringify(manifest,null,2));
console.log(JSON.stringify({staged:true,archive_sha256:archiveHash,payload_files:Object.keys(files).length,base_files:Object.keys(baseline.base_files).length,stage,admin,sudo_executed:false}));
