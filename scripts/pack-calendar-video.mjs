import {readFile,writeFile,readdir,mkdir,mkdtemp} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve,join,relative} from 'node:path';
import {Buffer} from 'node:buffer';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..'),base='/opt/sosiolab/releases/20261108-scheduled020';
const expectedProof='040b782f1d5c28bb286bb00c2df542b1ed38f0be249f3c2817b1d7619f625a17';
const sources=['apps/web/client/Editorial.tsx','apps/web/client/PostComposer.tsx','packages/domain/publishing-calendar.ts','apps/web/server/app.ts'];
const ssh=['-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','botmoni'];
const hash=data=>createHash('sha256').update(data).digest('hex');
function run(cmd,args,input){const r=spawnSync(cmd,args,{cwd:root,input,encoding:'utf8',windowsHide:true,timeout:180000});if(r.error||r.status!==0)throw Error('pack_command_failed');return r.stdout;}
const baseline=JSON.parse(run('ssh',[...ssh,'python3 -'],`import hashlib,json,pathlib,stat\np=pathlib.Path('${base}');assert pathlib.Path('/opt/sosiolab/current').resolve()==p\nr=(p/'release-proof.json').read_bytes();assert hashlib.sha256(r).hexdigest()=='${expectedProof}'\nv=json.loads(r);assert all(hashlib.sha256((p/n).read_bytes()).hexdigest()==h for n,h in v.items())\nprint(json.dumps({'files':v,'source':{n:hashlib.sha256((p/n).read_bytes().replace(b'\\r\\n',b'\\n')).hexdigest() for n in ${JSON.stringify(sources)}}}))\n`));
const previous=JSON.parse(await readFile(resolve(root,'.local/scheduled-release-manifest.json'),'utf8'));
for(const n of sources){if(n==='apps/web/server/app.ts'){if(baseline.files[n]!==previous.files[n])throw Error('baseline_runtime_diff');}else if(hash(Buffer.from(run('git',['show','HEAD:'+n]).replaceAll('\r\n','\n')))!==baseline.source[n])throw Error('baseline_source_diff');}
const directory=await mkdtemp(resolve(root,'.local/calendar-video-candidate-')),files={};
async function add(n){const data=await readFile(resolve(root,n)),p=join(directory,'payload',...n.split('/'));await mkdir(resolve(p,'..'),{recursive:true});await writeFile(p,data);files[n]=hash(data);}
for(const n of sources)await add(n);
async function walk(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory())await walk(p);else if(e.isFile())await add(relative(root,p).replaceAll('\\','/'));else throw Error('dist_symlink');}}
await walk(resolve(root,'dist/client'));
const paths={'calendar-video-release.py':'deploy/calendar-video-release.py','scheduled-release-base.py':'deploy/scheduled-release.py','scheduled-release-guard.mjs':'deploy/scheduled-release-guard.mjs','release-public-check.mjs':'deploy/release-public-check.mjs','video-ui-public-check.mjs':'deploy/video-ui-public-check.mjs'},helpers={};
for(const [n,p] of Object.entries(paths))helpers[n]={path:p,sha256:hash(await readFile(resolve(root,p)))};
const manifest={kind:'calendar-video-web-v1',base,base_proof_sha256:expectedProof,base_files:baseline.files,files,installer:Object.fromEntries(Object.entries(helpers).map(([n,v])=>[n,v.sha256]))};
await writeFile(join(directory,'manifest.json'),JSON.stringify(manifest,null,2));
const archive=resolve(root,'.local/calendar-video-20261108.tar.gz');run('tar',['-czf',archive,'-C',directory,'manifest.json',...Object.keys(files).sort().map(n=>'payload/'+n)]);
const archiveHash=hash(await readFile(archive)),stage='/home/moni/sosiolab-calendar-video-20261108-'+archiveHash.slice(0,12),admin='/opt/sosiolab/admin/calendar-video-'+archiveHash.slice(0,12);
run('ssh',[...ssh,'python3 -'],`import pathlib,stat\np=pathlib.Path('${stage}');p.mkdir(mode=0o700,exist_ok=True);assert p.resolve()==p and p.stat().st_uid==1001 and stat.S_IMODE(p.stat().st_mode)==0o700\n`);
for(const [n,item] of Object.entries(helpers))run('scp',['-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',resolve(root,item.path),'moni@botmoni:'+stage+'/'+n]);
run('scp',['-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',archive,'moni@botmoni:'+stage+'/candidate.tar.gz']);
const expected=Object.fromEntries(Object.entries(helpers).map(([n,v])=>[n,v.sha256]));
const code=`import hashlib,os,pathlib,pwd,stat,sys
assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and os.isatty(0)
os.umask(0o077)
stage=pathlib.Path('${stage}');admin=pathlib.Path('${admin}');expected=${JSON.stringify(expected)}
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
p=stage/'candidate.tar.gz';assert p.resolve()==p and p.stat().st_size<10*1024*1024 and hashlib.sha256(p.read_bytes()).hexdigest()=='${archiveHash}'
assert len(sys.argv)==1
os.execv('/usr/bin/python3',['python3',str(admin/'calendar-video-release.py'),str(admin),str(stage),'${archiveHash}'])
`;
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
await writeFile(resolve(root,'.local/calendar-video-owner.json'),JSON.stringify({archive:'.local/calendar-video-20261108.tar.gz',archive_sha256:archiveHash,stage,admin,files:helpers,command:'sudo -- /usr/bin/python3 -c '+quote(code),candidate_directory:directory},null,2));
await writeFile(resolve(root,'.local/calendar-video-manifest.json'),JSON.stringify(manifest,null,2));
console.log(JSON.stringify({staged:true,archive_sha256:archiveHash,payload_files:Object.keys(files).length,base_files:Object.keys(baseline.files).length,stage,admin,sudo_executed:false}));
