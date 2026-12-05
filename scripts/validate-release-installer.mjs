// Linux file/control fixtures and ephemeral loopback media server. No sudo or production mutation.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync,execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {Buffer} from 'node:buffer';
import console from 'node:console';
const sha=b=>createHash('sha256').update(b).digest('hex'),archive='.local/production-20261030-candidate.tar.gz',hash=sha(await readFile(archive));
const require=createRequire(import.meta.url),video=resolve('.local/production-probe.mp4');
execFileSync(require('ffmpeg-static'),['-v','error','-f','lavfi','-i','color=c=purple:s=360x640:r=30','-t','3.2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-use_editlist','0','-an','-y',video],{windowsHide:true,timeout:30000,stdio:'ignore'});
const sources=['deploy/release-controller.py','deploy/release_files.py','deploy/release-guard.mjs','deploy/release-edge-probe.mjs','deploy/release-edge-check.mjs','deploy/release-public-check.mjs','deploy/production-snapshot.mjs','tests/deploy-release.test.py'];
const payload={};for(const n of sources)payload[n]=(await readFile(n)).toString('base64');payload['probe.mp4']=(await readFile(video)).toString('base64');
const code=`import ast,base64,hashlib,json,pathlib,re,subprocess,tempfile,time,urllib.request
payload=json.loads(${JSON.stringify(JSON.stringify(payload))});archive=pathlib.Path('/home/moni/sosiolab-candidate-${hash.slice(0,16)}.tar.gz');assert hashlib.sha256(archive.read_bytes()).hexdigest()==${JSON.stringify(hash)}
with tempfile.TemporaryDirectory(prefix='sosiolab-release-validation-') as tmp:
 root=pathlib.Path(tmp)
 for name,b64 in payload.items():
  p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(base64.b64decode(b64))
  if p.suffix=='.py':ast.parse(p.read_text())
  if p.suffix=='.mjs':assert subprocess.run(['/opt/sosiolab/runtime/bin/node','--check',str(p)],capture_output=True).returncode==0
 (root/'.local').mkdir();(root/'.local/production-20261030-candidate.tar.gz').symlink_to(archive)
 r=subprocess.run(['python3','-B',str(root/'tests/deploy-release.test.py'),str(root)],capture_output=True,text=True,timeout=180);assert r.returncode==0,r.stdout+r.stderr
 count=int(re.search(r'Ran (\\d+) tests',r.stderr)[1])
 import sys;sys.path.insert(0,str(root/'deploy'));import release_files as files
 manifest,data=files.read_candidate(archive);app=root/'app';files.construct(pathlib.Path(files.BASE),app,data,manifest);(app/'node_modules').symlink_to(pathlib.Path(files.BASE)/'node_modules',target_is_directory=True)
 rb=root/'rollback';files.construct(pathlib.Path(files.BASE),rb,files.rollback_payload(pathlib.Path(files.BASE),data,manifest),manifest);(rb/'node_modules').symlink_to(pathlib.Path(files.BASE)/'node_modules',target_is_directory=True)
 check="globalThis.fetch=()=>{throw Error('network_forbidden')};for(const p of ['./apps/web/server/app.ts','./apps/web/server/runtime-config.ts','./apps/worker/threads.ts','./apps/worker/instagram.ts','./scripts/backup.ts'])await import(p);const {readdir}=await import('node:fs/promises');const {operationsTableCount}=await import('./scripts/operations-schema.mjs');const names=(await readdir('./packages/database/migrations')).filter(n=>n.endsWith('.sql')).sort();if(operationsTableCount(names)!==55)throw Error('rollback_backup_schema');"
 r=subprocess.run(['/opt/sosiolab/runtime/bin/node','--import','tsx','--input-type=module','-e',check],cwd=rb,env={'PATH':'/opt/sosiolab/runtime/bin:/usr/bin:/bin','NODE_NO_WARNINGS':'1'},capture_output=True,text=True,timeout=45);assert r.returncode==0,r.stderr[-1500:]
 probe=root/'probe';probe.mkdir()
 child=subprocess.Popen(['/opt/sosiolab/runtime/bin/node','--import','tsx',str(root/'deploy/release-edge-probe.mjs'),str(probe),str(root/'probe.mp4'),'0'],cwd=app,env={'PATH':'/opt/sosiolab/runtime/bin:/usr/bin:/bin','NODE_NO_WARNINGS':'1'},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
 try:
  for _ in range(40):
   if (probe/'edge-spec.json').is_file():break
   if child.poll() is not None:raise AssertionError(child.stderr.read().decode()[-1500:])
   time.sleep(.25)
  spec=json.loads((probe/'edge-spec.json').read_text())
  r=subprocess.run(['/opt/sosiolab/runtime/bin/node','--import','tsx',str(root/'deploy/release-edge-check.mjs'),str(probe),str(spec['port'])],cwd=app,env={'PATH':'/opt/sosiolab/runtime/bin:/usr/bin:/bin','NODE_NO_WARNINGS':'1'},capture_output=True,text=True,timeout=90);assert r.returncode==0,r.stderr[-1500:]
 finally:
  child.terminate()
  try:child.wait(timeout=15)
  except subprocess.TimeoutExpired:child.kill();child.wait()
 print(json.dumps({'archive_sha256':${JSON.stringify(hash)},'linux_file_control_tests':count,'rollback_import':True,'rollback_backup_schema55':True,'edge_fixture_jpeg_png_mp4':True,'mp4_range_fixture':True,'upload49m_fixture':True,'provider_requests':0,'database_requests':0,'production_mutations':0}))
`;
const r=spawnSync('ssh',['-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','botmoni','python3 -'],{input:code,encoding:'utf8',windowsHide:true,timeout:240000,maxBuffer:1024*1024});
if(r.status!==0){console.error(r.stderr.slice(-4000));throw Error('installer_linux_validation_failed');}
const adminHashes=Object.fromEntries(sources.map(n=>[n,sha(Buffer.from(payload[n],'base64'))]));
for(const n of sources)if(sha(await readFile(n))!==adminHashes[n])throw Error('installer_changed_during_validation');
const report={...JSON.parse(r.stdout),admin_hashes:adminHashes,video_sha256:sha(Buffer.from(payload['probe.mp4'],'base64'))};
await writeFile('.local/production-installer-verified.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
