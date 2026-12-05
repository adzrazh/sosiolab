// Stage public diagnostic code only. Does not run sudo or read production credentials.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..'),sha256=b=>createHash('sha256').update(b).digest('hex');
const ssh=['-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni'];
function run(cmd,args,input){const r=spawnSync(cmd,args,{cwd:root,input,encoding:'utf8',timeout:45000,windowsHide:true});if(r.status!==0)throw Error('staging_unconfirmed');return r.stdout;}
const script='scripts/audit-scheduled-publishing-native.mjs',file=resolve(root,script),sha=sha256(await readFile(file)),stage='/home/moni/sosiolab-schedule-audit-20261108-'+sha.slice(0,12),admin='/opt/sosiolab/admin/schedule-audit-'+sha.slice(0,12);
const inspection=String.raw`import hashlib,json,pathlib,stat
p=pathlib.Path('/opt/sosiolab/current').resolve();assert str(p)=='/opt/sosiolab/releases/20261030-workspace019'
f=p/'release-proof.json';s=f.lstat();assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
data=f.read_bytes();proof=json.loads(data);assert all(hashlib.sha256((p/n).read_bytes()).hexdigest()==h for n,h in proof.items())
stage=pathlib.Path(${JSON.stringify(stage)});stage.mkdir(mode=0o700,exist_ok=True);assert stage.resolve()==stage and stage.stat().st_uid==1001 and stat.S_IMODE(stage.stat().st_mode)==0o700
print(json.dumps({'current':str(p),'proof_sha256':hashlib.sha256(data).hexdigest()}))
`;
const before=JSON.parse(run('ssh',[...ssh,'python3 -'],inspection));
run('scp',['-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15',file,'moni@botmoni:'+stage+'/audit.mjs']);
const code=String.raw`import hashlib,json,os,pathlib,pwd,stat,subprocess
assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and os.isatty(0)
os.umask(0o077)
stage=pathlib.Path(${JSON.stringify(stage)});admin=pathlib.Path(${JSON.stringify(admin)});expected=${JSON.stringify(sha)}
assert stage.resolve()==stage and stage.stat().st_uid==pwd.getpwnam('moni').pw_uid and stat.S_IMODE(stage.stat().st_mode)==0o700
p=stage/'audit.mjs';s=p.lstat();assert stat.S_ISREG(s.st_mode) and not p.is_symlink() and s.st_size<20000
data=p.read_bytes();assert hashlib.sha256(data).hexdigest()==expected
assert admin.parent.resolve()==admin.parent and admin.parent.stat().st_uid==0 and not admin.parent.stat().st_mode&0o022
admin.mkdir(mode=0o755,exist_ok=True);assert admin.resolve()==admin and admin.stat().st_uid==0 and stat.S_IMODE(admin.stat().st_mode) in [0o700,0o755]
target=admin/'audit.mjs'
if target.exists():assert target.resolve()==target and stat.S_ISREG(target.lstat().st_mode) and target.stat().st_uid==0 and stat.S_IMODE(target.stat().st_mode)==0o644 and hashlib.sha256(target.read_bytes()).hexdigest()==expected
else:
 fd=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o644)
 with os.fdopen(fd,'wb') as f:f.write(data);os.fchmod(f.fileno(),0o644)
current=pathlib.Path('/opt/sosiolab/current').resolve();assert str(current)==${JSON.stringify(before.current)}
def proof():
 p=current/'release-proof.json';assert p.stat().st_uid==0 and hashlib.sha256(p.read_bytes()).hexdigest()==${JSON.stringify(before.proof_sha256)}
 v=json.loads(p.read_bytes());assert all(hashlib.sha256((current/n).read_bytes()).hexdigest()==h for n,h in v.items())
proof()
report=admin/'report.json';assert not report.exists() and not report.is_symlink()
failure=admin/'failure.json';assert not failure.exists() and not failure.is_symlink()
# The exact known partial installation is the only recovery accepted above.
# mkdir respects umask077; service-user traversal requires an explicit final mode.
repaired_private_directory=stat.S_IMODE(admin.stat().st_mode)==0o700
admin.chmod(0o755);assert stat.S_IMODE(admin.stat().st_mode)==0o755
def save(path,value):
 fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o640)
 with os.fdopen(fd,'w') as f:json.dump(value,f);os.fchmod(f.fileno(),0o640);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid)
try:r=subprocess.run(['/usr/sbin/runuser','-u','sosiolab','--','/opt/sosiolab/runtime/bin/node','--env-file=/etc/sosiolab/sosiolab.env',str(target)],cwd=current,capture_output=True,timeout=90)
except subprocess.TimeoutExpired:
 save(failure,{'completed':False,'phase':'node_timeout','code':'timeout','audit_sha256':expected})
 raise SystemExit('Audit mencapai batas waktu; kategori aman tersimpan untuk agen.')
except OSError:
 save(failure,{'completed':False,'phase':'node_start','code':'unconfirmed','audit_sha256':expected})
 raise SystemExit('Proses audit belum dapat dimulai; kategori aman tersimpan untuk agen.')
if r.returncode!=0 or len(r.stdout)>524288:
 codes=['ERR_MODULE_NOT_FOUND','MODULE_NOT_FOUND','EACCES','EPERM'];code=next((x for x in codes if x.encode() in r.stderr),'unconfirmed')
 save(failure,{'completed':False,'phase':'node_start','code':code,'exit_status':r.returncode,'audit_sha256':expected})
 raise SystemExit('Audit belum selesai; kategori galat aman tersimpan untuk agen. Tidak ada nilai privat dicetak.')
try:v=json.loads(r.stdout)
except ValueError:
 save(failure,{'completed':False,'phase':'json_result','code':'unconfirmed','audit_sha256':expected})
 raise SystemExit('Hasil audit belum lengkap; kategori aman tersimpan untuk agen.')
assert v['provider_requests']==0
if v['read_only'] is not True or v['schema']!='019_threads_media.sql':
 save(failure,{'completed':False,'phase':'audit','errors':v.get('errors',[]),'startup_checks':v.get('startup_checks',{}),'schema':v.get('schema'),'audit_sha256':expected})
 raise SystemExit('Audit belum lengkap; tahap dan kode aman tersimpan untuk agen.')
proof();v['current']=str(current);v['audit_sha256']=expected;v['source_verified']=True;v['repaired_private_directory']=repaired_private_directory
v['units']={}
for unit in ['sosiolab-web','sosiolab-threads-worker','sosiolab-instagram-routine-worker','sosiolab-postgres','nginx','pm2-moni']:
 out=subprocess.run(['systemctl','show','-p','MainPID','-p','ActiveState','-p','NRestarts',unit],capture_output=True,text=True,check=True).stdout
 v['units'][unit]=dict(line.split('=',1) for line in out.splitlines())
save(report,v)
print('Audit BotMoni tersimpan. Laporan aman tersedia untuk agen; tidak ada posting, izin, jeda atau jadwal diubah.')
`;
const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
await writeFile(resolve(root,'.local/scheduled-publishing-audit-owner.json'),JSON.stringify({stage,admin,script,sha256:sha,report:admin+'/report.json',failure:admin+'/failure.json',...before,command:'sudo -- /usr/bin/python3 -c '+quote(code)},null,2));
const check=JSON.parse(run('ssh',[...ssh,'python3 -'],`import hashlib,json,pathlib\np=pathlib.Path(${JSON.stringify(stage+'/audit.mjs')});assert p.resolve()==p\nprint(json.dumps({'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}))\n`));if(check.sha256!==sha)throw Error('staged_hash');
console.log(JSON.stringify({staged:true,read_only:true,sudo_executed:false,stage,sha256:sha}));
