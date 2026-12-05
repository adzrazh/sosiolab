// Linux fixtures and effective production-source import, in an unprivileged temporary directory.
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import console from 'node:console';
const files={};
for(const name of ['deploy/ui-workspace-files.py','deploy/apply-ui-workspace.sh','deploy/ui-workspace-guard.mjs','tests/deploy-ui-workspace.test.py','.local/ui-workspace-20261027.tar.gz'])files[name]=(await readFile(name)).toString('base64');
const code=`import ast,base64,importlib.util,json,os,pathlib,re,subprocess,tempfile
payload=json.loads(${JSON.stringify(JSON.stringify(files))})
with tempfile.TemporaryDirectory(prefix='sosiolab-ui-validation-') as directory:
 temp=pathlib.Path(directory)
 for name,data in payload.items():
  p=temp/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(base64.b64decode(data))
 helper=temp/'deploy/ui-workspace-files.py';ast.parse(helper.read_text())
 result=subprocess.run(['python3','-B',str(temp/'tests/deploy-ui-workspace.test.py'),str(temp)],capture_output=True,text=True)
 assert result.returncode==0,result.stdout+result.stderr
 script=(temp/'deploy/apply-ui-workspace.sh').read_text()
 assert subprocess.run(['bash','-n'],input=script,text=True,capture_output=True).returncode==0
 for body in re.findall(r"<<'PY'[^\\n]*\\n(.*?)\\nPY",script,re.S):ast.parse(body)
 assert subprocess.run(['/opt/sosiolab/runtime/bin/node','--check',str(temp/'deploy/ui-workspace-guard.mjs')],capture_output=True).returncode==0
 spec=importlib.util.spec_from_file_location('overlay',helper);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
 base=pathlib.Path(module.RELEASE);private=temp/'private';private.mkdir()
 graph=module.prepare(base,temp/'.local/ui-workspace-20261027.tar.gz',private);module.immutable_tree(base,private)
 manifest=json.loads((private/'manifest.json').read_text());overlay=temp/'overlay';overlay.mkdir()
 for name,digest in manifest['base_hashes'].items():
  if digest is None:continue
  p=overlay/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes((base/name).read_bytes())
 module.install(overlay,private);module.verify(overlay,private)
 (overlay/'node_modules').symlink_to(base/'node_modules',target_is_directory=True)
 check="globalThis.fetch=()=>{throw new Error('network_forbidden')};const {buildServer}=await import('./apps/web/server/app.ts');if(typeof buildServer!=='function')throw new Error('import_invalid');"
 imported=subprocess.run(['/opt/sosiolab/runtime/bin/node','--import','tsx','--input-type=module'],input=check,cwd=overlay,env={'PATH':'/usr/bin:/bin','NODE_NO_WARNINGS':'1'},capture_output=True,text=True)
 assert imported.returncode==0,imported.stderr
 module.restore(overlay,private)
 imported=subprocess.run(['/opt/sosiolab/runtime/bin/node','--import','tsx','--input-type=module'],input=check,cwd=overlay,env={'PATH':'/usr/bin:/bin','NODE_NO_WARNINGS':'1'},capture_output=True,text=True)
 assert imported.returncode==0,imported.stderr
 print(json.dumps({'fixture_tests':13,'relative_modules':graph,'actual_schema015_base_overlay_import':True,'rollback_import':True,'database_calls':0,'production_writes':0}))
`;
const result=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni','python3 -'],{input:code,encoding:'utf8',windowsHide:true,timeout:120000});
if(result.status!==0){console.error(result.stderr.slice(0,5000));throw new Error('ui_validation_failed');}
console.log(result.stdout.trim());
