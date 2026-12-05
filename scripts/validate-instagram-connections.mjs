// Linux fixtures and actual-base overlay import in a temporary directory, as moni.
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import console from 'node:console';
const files={};
for(const name of ['deploy/instagram-connections-files.py','deploy/apply-instagram-connections.sh','tests/deploy-instagram-connections.test.py','.local/instagram-connections-20261025.tar.gz'])files[name]=(await readFile(name)).toString('base64');
const code=[
 'import ast,base64,importlib.util,json,os,pathlib,re,subprocess,tempfile',
 'payload=json.loads('+JSON.stringify(JSON.stringify(files))+')',
 'with tempfile.TemporaryDirectory(prefix="sosiolab-instagram-validation-") as directory:',
 ' temp=pathlib.Path(directory)',
 ' for name,data in payload.items():',
 '  p=temp/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(base64.b64decode(data))',
 ' helper=temp/"deploy/instagram-connections-files.py";ast.parse(helper.read_text())',
 ' result=subprocess.run(["python3","-B",str(temp/"tests/deploy-instagram-connections.test.py"),str(temp)],capture_output=True,text=True)',
 ' assert result.returncode==0,result.stdout+result.stderr',
 ' fixture_count=int(re.search(r"Ran (\\d+) tests",result.stderr)[1])',
 ' script=(temp/"deploy/apply-instagram-connections.sh").read_text()',
 ' js=re.findall(r"<<\\x27JS\\x27[^\\n]*\\n(.*?)\\nJS",script,re.S);assert len(js)==1',
 ' for body in js:',
 '  checked=subprocess.run(["/opt/sosiolab/runtime/bin/node","--check","--input-type=module"],input=body,capture_output=True,text=True);assert checked.returncode==0,checked.stderr',
 ' host=script.split("host_gate(){",1)[1].split("<<\\x27PY\\x27\\n",1)[1].split("\\nPY",1)[0]',
 ' for phase in ["before","after"]:',
 '  checked=subprocess.run(["python3","-","/home/moni/sosiolab-stage-20261023-142739",str(temp),phase],input=host,capture_output=True,text=True);assert checked.returncode==0,checked.stderr',
 ' spec=importlib.util.spec_from_file_location("overlay",helper);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)',
 ' base=pathlib.Path(module.RELEASE);private=temp/"private";private.mkdir()',
 ' graph=module.prepare(base,temp/".local/instagram-connections-20261025.tar.gz",private)',
 ' module.immutable_tree(base,private)',
 ' manifest=json.loads((private/"manifest.json").read_text());overlay=temp/"overlay";overlay.mkdir()',
 ' for name,digest in manifest["base_hashes"].items():',
 '  if digest is None:continue',
 '  p=overlay/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes((base/name).read_bytes())',
 ' module.install(overlay,private)',
 ' (overlay/"node_modules").symlink_to(base/"node_modules",target_is_directory=True)',
 ' check="globalThis.fetch=()=>{throw new Error(\\x27network_forbidden\\x27)};const {buildServer}=await import(\\x27./apps/web/server/app.ts\\x27);if(typeof buildServer!==\\x27function\\x27)throw new Error(\\x27import_invalid\\x27);"',
 ' imported=subprocess.run(["/opt/sosiolab/runtime/bin/node","--import","tsx","--input-type=module"],input=check,cwd=overlay,env={"PATH":"/usr/bin:/bin","NODE_NO_WARNINGS":"1"},capture_output=True,text=True)',
 ' assert imported.returncode==0,imported.stderr',
 ' module.restore(overlay,private)',
 ' restored=subprocess.run(["/opt/sosiolab/runtime/bin/node","--import","tsx","--input-type=module"],input=check,cwd=overlay,env={"PATH":"/usr/bin:/bin","NODE_NO_WARNINGS":"1"},capture_output=True,text=True)',
 ' assert restored.returncode==0,restored.stderr',
 ' print(json.dumps({"fixture_tests":fixture_count,"embedded_js":len(js),"host_snapshot_preflight":True,"relative_modules":graph,"actual_base_overlay_import":True,"rollback_import":True,"database_calls":0,"production_writes":0}))'
].join('\n');
const result=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni','python3 -'],{input:code,encoding:'utf8',windowsHide:true,timeout:60000});
if(result.status!==0){console.error(result.stderr.slice(0,5000));throw new Error('instagram_validation_failed');}
console.log(result.stdout.trim());
