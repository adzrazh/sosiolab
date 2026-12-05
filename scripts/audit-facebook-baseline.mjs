// Read-only public source/host inventory. No environment, credential or database reads.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {resolve,join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..');
const code=String.raw`import base64,datetime,hashlib,json,pathlib,stat,subprocess
root=pathlib.Path('/opt/sosiolab/releases/20261024-threads-operations')
assert root.resolve()==root and pathlib.Path('/opt/sosiolab/current').resolve()==root
allowed={'.ts','.tsx','.mjs','.mts','.css','.sql','.sh','.py','.service','.timer','.js','.html'}
files={}
for directory in ['apps','packages','scripts','deploy','dist/client']:
 base=root/directory
 for p in sorted(base.rglob('*')):
  assert not p.is_symlink()
  if p.is_dir():continue
  if p.suffix not in allowed:continue
  info=p.stat();assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and not info.st_mode&0o022 and info.st_size<5*1024*1024
  name=p.relative_to(root).as_posix();data=p.read_bytes();files[name]={'sha256':hashlib.sha256(data).hexdigest(),'data':base64.b64encode(data).decode()}
for name in ['package.json','package-lock.json']:
 p=root/name;info=p.lstat();assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and not info.st_mode&0o022
 data=p.read_bytes();files[name]={'sha256':hashlib.sha256(data).hexdigest(),'data':base64.b64encode(data).decode()}
report=pathlib.Path('/home/moni/sosiolab-stage-20261023-142739/ui-workspace-report.json')
assert report.is_file() and not report.is_symlink() and report.stat().st_uid==0 and stat.S_IMODE(report.stat().st_mode)==0o640
r=json.loads(report.read_text());assert r['installed'] and r['schema']=='015_instagram_worker.sql'
pids={}
for unit in ['sosiolab-web','sosiolab-threads-worker','sosiolab-instagram-worker','sosiolab-postgres','nginx','pm2-moni']:
 assert subprocess.run(['systemctl','is-active','--quiet',unit]).returncode==0
 pid=subprocess.check_output(['systemctl','show','-p','MainPID','--value',unit],text=True).strip();assert pid.isdigit() and int(pid)>0
 fields=(pathlib.Path('/proc')/pid/'stat').read_text().split(') ',1)[1].split();pids[unit]={'pid':pid,'starttime':fields[19]}
units={}
for name in ['sosiolab-web.service','sosiolab-postgres.service','sosiolab-threads-worker.service','sosiolab-instagram-worker.service']+[f'sosiolab-{kind}.{ext}' for kind in ['threads-maintenance','operations-check','operations-backup'] for ext in ['service','timer']]:
 p=pathlib.Path('/etc/systemd/system')/name;info=p.lstat();assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and not info.st_mode&0o022;units[name]=hashlib.sha256(p.read_bytes()).hexdigest()
backup=pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json');b=json.loads(backup.read_text())
assert b['schema']=='015_instagram_worker.sql' and b['restore_tables']==46 and b['main_mfa_after_restore']=='valid'
print(json.dumps({'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'base_release':str(root),'files':files,'units':units,'pids':pids,'schema':b['schema'],'restore_tables':b['restore_tables'],'backup_generation':b['generation'],'ui_report_sha256':hashlib.sha256(report.read_bytes()).hexdigest(),'ui_archive_sha256':r['archive_sha256']}))`;
const result=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni','python3 -'],{input:code,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:20*1024*1024});
if(result.status!==0)throw new Error('facebook_public_baseline_unconfirmed');
const actual=JSON.parse(result.stdout),prior=JSON.parse(await readFile(join(root,'.local/ui-workspace-effective-verified.json'),'utf8'));
const archive=join(root,'.local/ui-workspace-20261027.tar.gz');
if(createHash('sha256').update(await readFile(archive)).digest('hex')!==actual.ui_archive_sha256)throw new Error('verified_ux6_archive_mismatch');
const extracted=spawnSync('tar',['-xOf',archive,'ui-workspace-manifest.json'],{encoding:'utf8',windowsHide:true});if(extracted.status!==0)throw new Error('verified_ux6_manifest_unavailable');
const manifest=JSON.parse(extracted.stdout),expected=Object.fromEntries(Object.entries({...manifest.base_hashes,...manifest.new_hashes}).filter(([,hash])=>hash!==null));
if(!prior.verified||!Number.isInteger(prior.effective_hashes)||prior.effective_hashes<150||Object.keys(expected).length!==prior.effective_hashes||Object.entries(expected).some(([name,hash])=>actual.files[name]?.sha256!==hash))throw new Error('actual_source_differs_from_verified_ux6');
const hashes={},directory=join(root,'.local/facebook-baseline');await mkdir(directory,{recursive:true});
for(const [name,item] of Object.entries(actual.files)){
 if(!/^(?:(?:apps|packages|scripts|deploy|dist\/client)\/[A-Za-z0-9_./-]+|package(?:-lock)?\.json)$/.test(name)||name.split('/').includes('..'))throw new Error('source_path_invalid');
 const bytes=Buffer.from(item.data,'base64');if(createHash('sha256').update(bytes).digest('hex')!==item.sha256)throw new Error('source_hash_mismatch');
 const path=join(directory,name);await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);hashes[name]=item.sha256;
}
delete actual.files;const inventory={...actual,base_hashes:hashes};await writeFile(join(root,'.local/facebook-inventory.json'),JSON.stringify(inventory,null,2));
console.log(JSON.stringify({source_files:Object.keys(hashes).length,verified_ux6_files:Object.keys(expected).length,schema:actual.schema,restore_tables:actual.restore_tables,pids:actual.pids,read_only:true,secret_reads:0,database_requests:0}));
