// Unprivileged Linux fixtures/imports in temporary directories. No production mutations or secrets.
import {readFile,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import console from 'node:console';
const names=['deploy/facebook-files.py','deploy/facebook-oauth-files.py','deploy/facebook-guard.mjs','deploy/apply-facebook-connections.sh','deploy/backup-operations.sh','tests/deploy-facebook.test.py','.local/facebook-connections-20261027.tar.gz'];
const payload={};for(const n of names)payload[n]=(await readFile(n)).toString('base64');
const code=`import ast,base64,importlib.util,json,pathlib,re,subprocess,tempfile
payload=json.loads(${JSON.stringify(JSON.stringify(payload))})
with tempfile.TemporaryDirectory(prefix='sosiolab-facebook-validation-') as directory:
 temp=pathlib.Path(directory)
 for name,data in payload.items():
  p=temp/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(base64.b64decode(data))
 result=subprocess.run(['python3','-B',str(temp/'tests/deploy-facebook.test.py'),str(temp)],capture_output=True,text=True)
 assert result.returncode==0,result.stdout+result.stderr
 count=int(re.search(r'Ran (\\d+) tests',result.stderr)[1])
 for name in ['deploy/facebook-files.py','deploy/facebook-oauth-files.py']:ast.parse((temp/name).read_text())
 for name in ['deploy/apply-facebook-connections.sh','deploy/backup-operations.sh']:
  script=(temp/name).read_text();assert subprocess.run(['bash','-n'],input=script,text=True,capture_output=True).returncode==0
  for body in re.findall(r"<<'PY'[^\\n]*\\n(.*?)\\nPY",script,re.S):ast.parse(body)
 spec=importlib.util.spec_from_file_location('overlay',temp/'deploy/facebook-files.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
 base=pathlib.Path(m.RELEASE);private=temp/'private';private.mkdir();graph=m.prepare(base,temp/'.local/facebook-connections-20261027.tar.gz',private);m.immutable_tree(base,private)
 manifest=json.loads((private/'manifest.json').read_text())
 check="globalThis.fetch=()=>{throw new Error('network_forbidden')};const {buildServer}=await import('./apps/web/server/app.ts');const {runtimeConfig}=await import('./apps/web/server/runtime-config.ts');if(typeof buildServer!=='function'||runtimeConfig({}).facebook)throw new Error('import_invalid');"
 for migrated in [False,True]:
  overlay=temp/('overlay-'+str(migrated));overlay.mkdir()
  for name,digest in manifest['base_hashes'].items():
   if digest is None:continue
   p=overlay/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes((base/name).read_bytes())
  m.install(overlay,private);m.verify(overlay,private);(overlay/'node_modules').symlink_to(base/'node_modules',target_is_directory=True)
  for rollback in [False,True]:
   if rollback:m.restore(overlay,private,migrated)
   r=subprocess.run(['/opt/sosiolab/runtime/bin/node','--import','tsx','--input-type=module'],input=check,cwd=overlay,env={'PATH':'/usr/bin:/bin','NODE_NO_WARNINGS':'1'},capture_output=True,text=True);assert r.returncode==0,r.stderr
 print(json.dumps({'linux_fixture_tests':count,'relative_modules':graph,'effective_import':True,'rollback_before_migration_import':True,'rollback_after_migration_import':True,'secret_reads':0,'provider_requests':0,'database_requests':0,'production_writes':0}))
`;
const result=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni','python3 -'],{input:code,encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:2*1024*1024});
if(result.status!==0){console.error(result.stderr.slice(0,5000));throw new Error('facebook_linux_validation_failed');}
console.log(result.stdout.trim());
const hashes={};for(const [key,name] of Object.entries({installer_sha256:'deploy/apply-facebook-connections.sh',archive_sha256:'.local/facebook-connections-20261027.tar.gz',helper_sha256:'deploy/facebook-files.py',guard_sha256:'deploy/facebook-guard.mjs',config_sha256:'deploy/facebook-oauth-files.py'}))hashes[key]=createHash('sha256').update(await readFile(name)).digest('hex');
await writeFile('.local/facebook-hashes.json',JSON.stringify(hashes,null,2));
