import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..'),sha=b=>createHash('sha256').update(b).digest('hex');
const files={};for(const n of ['deploy/production-preflight.mjs','deploy/production-snapshot.mjs'])files[n.split('/').at(-1)]=sha(await readFile(resolve(root,n)));
const inventory=JSON.parse(await readFile(resolve(root,'.local/production-20261030-inventory.json'),'utf8'));
const spec={files,base_hashes:inventory.base_hashes,release:inventory.base_release};
const stage='/home/moni/sosiolab-production-preflight-20261030-'+sha(JSON.stringify(spec)).slice(0,12);
// The root bootstrap is fixed code and validates every byte before it is executed as the service user.
const python=`import hashlib,json,os,pathlib,pwd,stat,subprocess,tempfile
assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni'
spec=json.loads(${JSON.stringify(JSON.stringify(spec))})
stage=pathlib.Path(${JSON.stringify(stage)});assert stage.resolve()==stage and not stage.is_symlink() and stage.stat().st_uid==pwd.getpwnam('moni').pw_uid
release=pathlib.Path(spec['release']);assert pathlib.Path('/opt/sosiolab/current').resolve()==release
for name,h in spec['base_hashes'].items():
 p=release/name;assert p.resolve()==p and stat.S_ISREG(p.stat().st_mode) and p.stat().st_uid==0 and not p.stat().st_mode&0o022 and hashlib.sha256(p.read_bytes()).hexdigest()==h
report=stage/'preflight-report.json';assert not report.exists() and not report.is_symlink()
with tempfile.TemporaryDirectory(prefix='sosiolab-production-preflight-') as tmp:
 out=pathlib.Path(tmp);out.chmod(0o755)
 for name,h in spec['files'].items():
  p=stage/name;assert p.resolve()==p and stat.S_ISREG(p.stat().st_mode) and p.stat().st_size<65536
  data=p.read_bytes();assert hashlib.sha256(data).hexdigest()==h
  q=out/name;q.write_bytes(data);q.chmod(0o644)
 r=subprocess.run(['runuser','-u','sosiolab','--','/opt/sosiolab/runtime/bin/node','--env-file=/etc/sosiolab/sosiolab.env','--import','tsx',str(out/'production-preflight.mjs')],cwd=release,capture_output=True,text=True,timeout=60)
 assert r.returncode==0,'readonly_database_preflight_unconfirmed'
 value=json.loads(r.stdout);assert value['read_only'] and value['mutations']==0 and value['migrations']==17
 fd=os.open(report,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o640)
 with os.fdopen(fd,'w') as stream:
  json.dump(value,stream);os.fchmod(stream.fileno(),0o640);os.fchown(stream.fileno(),0,pwd.getpwnam('moni').pw_gid)
print('Audit produksi selesai. Belum ada pemasangan atau restart. Beri tahu agen untuk membaca laporan.')
`;
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
const command='sudo -p '+quote('Sudo VPS (input langsung): ')+' /usr/bin/python3 -c '+quote(python);
const config={stage,files,command};
await mkdir(resolve(root,'.local'),{recursive:true});await writeFile(resolve(root,'.local/production-preflight-owner.json'),JSON.stringify(config,null,2));
const ssh=['-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','botmoni'];
let r=spawnSync('ssh',[...ssh,'umask 077; mkdir '+quote(stage)],{encoding:'utf8',windowsHide:true,timeout:30000});
if(r.status!==0)throw Error('new_stage_required');
for(const name of Object.keys(files)){
 r=spawnSync('scp',['-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',resolve(root,'deploy',name),'moni@botmoni:'+stage+'/'+name],{stdio:'ignore',windowsHide:true,timeout:30000});if(r.status!==0)throw Error('stage_failed');
}
const verify=`import hashlib,json,pathlib;root=pathlib.Path(${JSON.stringify(stage)});expected=json.loads(${JSON.stringify(JSON.stringify(files))});assert all(hashlib.sha256((root/n).read_bytes()).hexdigest()==h for n,h in expected.items());print('Staged audit hashes verified; no installer invoked.')`;
r=spawnSync('ssh',[...ssh,'python3 -c '+quote(verify)],{encoding:'utf8',windowsHide:true,timeout:30000});if(r.status!==0)throw Error('stage_hash_mismatch');console.log(r.stdout.trim());
