// Stage inert public artifacts only after validation; never invokes an installer or sudo.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {basename} from 'node:path';
import console from 'node:console';
const paths={installer_sha256:'deploy/apply-facebook-connections.sh',archive_sha256:'.local/facebook-connections-20261027.tar.gz',helper_sha256:'deploy/facebook-files.py',guard_sha256:'deploy/facebook-guard.mjs',config_sha256:'deploy/facebook-oauth-files.py'};
const hashes=JSON.parse(await readFile('.local/facebook-hashes.json','utf8')),files={};
for(const [key,path] of Object.entries(paths)){const data=await readFile(path);if(createHash('sha256').update(data).digest('hex')!==hashes[key])throw new Error('validated_artifact_changed');files[basename(path)]={sha256:hashes[key],data:data.toString('base64')};}
const code=[
 "import base64,datetime,hashlib,json,os,pathlib,stat,tempfile",
 "stage=pathlib.Path('/home/moni/sosiolab-stage-20261023-142739')",
 "assert stage.resolve()==stage and stage.stat().st_uid==os.getuid() and not stage.stat().st_mode&0o022",
 "for name in ['facebook-prepared.json','facebook-activated.json','facebook-status-prepare.json','facebook-status-activate.json']:assert not (stage/name).exists() and not (stage/name).is_symlink()",
 "assert not pathlib.Path('/opt/sosiolab/facebook-connections.lock').exists()",
 'items=json.loads('+JSON.stringify(JSON.stringify(files))+');assert len(items)==5',
 "for name,v in items.items():",
 " assert '/' not in name and name in ['apply-facebook-connections.sh','facebook-connections-20261027.tar.gz','facebook-files.py','facebook-guard.mjs','facebook-oauth-files.py']",
 " p=stage/name;data=base64.b64decode(v['data']);assert hashlib.sha256(data).hexdigest()==v['sha256'] and not p.is_symlink()",
 " if p.exists():",
 "  info=p.stat();assert stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o644 and hashlib.sha256(p.read_bytes()).hexdigest()==v['sha256']",
 " else:",
 "  fd,temp=tempfile.mkstemp(prefix='.facebook-inert-',dir=stage)",
 "  with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno());os.fchmod(f.fileno(),0o644)",
 "  assert not p.exists();pathlib.Path(temp).replace(p)",
 " assert hashlib.sha256(p.read_bytes()).hexdigest()==v['sha256']",
 "print(json.dumps({'staged_files':5,'sha256_verified':True,'uid':os.getuid(),'mode':'0644','reports_absent':True,'installer_invoked':False,'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat()}))"
].join('\n');
const r=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni','python3 -'],{input:code,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:1024*1024});
if(r.status!==0)throw new Error('inert_facebook_staging_unconfirmed');console.log(r.stdout.trim());
