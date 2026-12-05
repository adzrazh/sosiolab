// Disposable unprivileged Linux dependency/import check. Never starts app/worker or reads env.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import console from 'node:console';
const archive='.local/production-20261030-candidate.tar.gz',hash=createHash('sha256').update(await readFile(archive)).digest('hex'),remote='/home/moni/sosiolab-candidate-'+hash.slice(0,16)+'.tar.gz';
const ssh=['-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','botmoni'];
if(spawnSync('scp',['-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',archive,'moni@botmoni:'+remote],{stdio:'ignore',windowsHide:true,timeout:60000}).status!==0)throw Error('copy_failed');
const video=(await readFile('.local/production-probe.mp4')).toString('base64');
const code=`import ast,base64,hashlib,json,os,pathlib,subprocess,tarfile,tempfile
archive=pathlib.Path(${JSON.stringify(remote)});assert not archive.is_symlink() and hashlib.sha256(archive.read_bytes()).hexdigest()==${JSON.stringify(hash)}
with tempfile.TemporaryDirectory(prefix='sosiolab-candidate-') as tmp:
 root=pathlib.Path(tmp)
 with tarfile.open(archive,'r:gz') as packed:
  members=packed.getmembers();names=[m.name for m in members];assert len(names)==len(set(names)) and all(m.isfile() and not pathlib.PurePosixPath(m.name).is_absolute() and '..' not in pathlib.PurePosixPath(m.name).parts for m in members)
  manifest=json.load(packed.extractfile('production-manifest.json'));assert manifest['candidate'] and not manifest['installable'] and set(names)==set(manifest['new_hashes'])|{'production-manifest.json'}
  for name,h in manifest['new_hashes'].items():
   data=packed.extractfile(name).read();assert hashlib.sha256(data).hexdigest()==h
   target=root/name;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(data);target.chmod(0o644)
 (root/'probe.mp4').write_bytes(base64.b64decode(${JSON.stringify(video)}))
 node='/opt/sosiolab/runtime/bin/node';env={'PATH':'/opt/sosiolab/runtime/bin:/usr/bin:/bin','HOME':str(root),'NODE_NO_WARNINGS':'1'}
 r=subprocess.run([node,'/opt/sosiolab/runtime/lib/node_modules/npm/bin/npm-cli.js','ci','--include=dev','--ignore-scripts','--no-audit','--no-fund'],cwd=root,env=env,capture_output=True,text=True,timeout=240)
 assert r.returncode==0,'candidate_dependency_install_failed'
 check="globalThis.fetch=()=>{throw Error('provider_network_forbidden')};const {buildServer}=await import('./apps/web/server/app.ts');const {runtimeConfig}=await import('./apps/web/server/runtime-config.ts');if(typeof buildServer!=='function'||runtimeConfig({}).threadsPublishingEnabled)throw Error('import');const sharp=(await import('sharp')).default;await sharp({create:{width:8,height:8,channels:3,background:'red'}}).png().toBuffer();const {createRequire}=await import('node:module');const req=createRequire(import.meta.url);const probe=req('ffprobe-static');const {execFileSync}=await import('node:child_process');execFileSync(probe.path,['-version'],{stdio:'ignore'});const {inspectInstagramVideo}=await import('./packages/providers/instagram-video.ts');const {readFile}=await import('node:fs/promises');const v=await inspectInstagramVideo(await readFile('probe.mp4'));if(v.width!==360||v.height!==640||v.video.codec!=='h264')throw Error('probe_metadata');"
 r=subprocess.run([node,'--import','tsx','--input-type=module'],input=check,cwd=root,env=env,capture_output=True,text=True,timeout=45);assert r.returncode==0,'candidate_runtime_import_or_native_probe_failed'
 script=(root/'deploy/backup-operations.sh').read_text();assert subprocess.run(['bash','-n'],input=script,text=True,capture_output=True).returncode==0
 import re
 for body in re.findall(r"<<'PY'[^\\n]*\\n(.*?)\\nPY",script,re.S):ast.parse(body)
 assert "(55,'019_threads_media.sql')" in script
 units=['sosiolab-threads-worker.service','sosiolab-instagram-worker.service','sosiolab-instagram-routine-worker.service']
 for name in units:
  text=(root/'deploy'/name).read_text();assert 'ProtectSystem=strict\\nReadWritePaths=/var/lib/sosiolab/media\\n' in text and 'TimeoutStopSec=330' in text
 r=subprocess.run(['systemd-analyze','verify',*[str(root/'deploy'/n) for n in units]],capture_output=True,text=True,timeout=30);assert r.returncode==0,'worker_unit_validation_failed'
 print(json.dumps({'candidate_sha256':${JSON.stringify(hash)},'linux_dependency_install':True,'runtime_import':True,'sharp':True,'ffprobe':True,'video_probe':True,'backup_shell_syntax':True,'backup_supports_schema019':True,'worker_units_verified':3,'provider_requests':0,'database_requests':0,'runtime_changes':0}))
`;
const r=spawnSync('ssh',[...ssh,'python3 -'],{input:code,encoding:'utf8',windowsHide:true,timeout:330000,maxBuffer:1024*1024});
if(r.status!==0){console.error(r.stderr.slice(-1800));throw Error('candidate_linux_validation_failed');}
const report=JSON.parse(r.stdout);await writeFile('.local/production-candidate-linux.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
