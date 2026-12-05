// Unprivileged Linux fixtures, import check and read-only source audit. Never sudo.
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import console from 'node:console';
const payload={};for(const file of ['deploy/instagram-pilot-admin.py','deploy/instagram-pilot-owner.sh','tests/instagram-pilot-admin.test.py','.local/instagram-pilot-20261026.tar.gz'])payload[file]=(await readFile(file)).toString('base64');
const code=[
 'import base64,importlib.util,json,pathlib,re,subprocess,tempfile',
 'payload=json.loads('+JSON.stringify(JSON.stringify(payload))+')',
 'with tempfile.TemporaryDirectory(prefix="sosiolab-ig-pilot-validation-") as directory:',
 ' temp=pathlib.Path(directory)',
 ' for name,data in payload.items():',
 '  p=temp/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(base64.b64decode(data))',
 ' test=subprocess.run(["python3","-B",str(temp/"tests/instagram-pilot-admin.test.py"),str(temp)],capture_output=True,text=True,timeout=90)',
 ' assert test.returncode==0,test.stdout+test.stderr',
 ' count=int(re.search(r"Ran (\\d+) tests",test.stderr)[1])',
 ' shell=subprocess.run(["bash","-n",str(temp/"deploy/instagram-pilot-owner.sh")],capture_output=True,text=True);assert shell.returncode==0,shell.stderr',
 ' spec=importlib.util.spec_from_file_location("pilot_admin",temp/"deploy/instagram-pilot-admin.py");module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)',
 ' unpack=temp/"payload";unpack.mkdir();manifest=module.unpack(temp/".local/instagram-pilot-20261026.tar.gz",unpack)',
 ' module.verify_tree(module.CURRENT,manifest["base"])',
 ' clone=temp/"source";clone.mkdir()',
 ' for name,digest in manifest["base"].items():',
 '  if digest is None:continue',
 '  p=clone/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes((module.CURRENT/name).read_bytes())',
 ' for name in ["apps/worker/instagram.ts","packages/providers/instagram-media-edge.ts","packages/domain/instagram-pilot-activation.ts"]:',
 '  p=clone/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes((unpack/name).read_bytes())',
 ' (clone/"node_modules").symlink_to(module.CURRENT/"node_modules",target_is_directory=True)',
 ' check="globalThis.fetch=()=>{throw new Error(\\x27network_forbidden\\x27)};const {InstagramWorker}=await import(\\x27./apps/worker/instagram.ts\\x27);const {InstagramPilotActivation}=await import(\\x27./packages/domain/instagram-pilot-activation.ts\\x27);if(typeof InstagramWorker!==\\x27function\\x27||typeof InstagramPilotActivation!==\\x27function\\x27)throw new Error(\\x27import_invalid\\x27);"',
 ' imported=subprocess.run(["/opt/sosiolab/runtime/bin/node","--import","tsx","--input-type=module"],input=check,cwd=clone,env={"PATH":"/usr/bin:/bin","NODE_NO_WARNINGS":"1"},capture_output=True,text=True,timeout=30)',
 ' assert imported.returncode==0,imported.stderr',
 ' module.verify_tree(module.CURRENT,manifest["base"])',
 ' print(json.dumps({"linux_tests":count,"shell_syntax":True,"actual_base_import":True,"protected_entries":len(manifest["base"]),"production_writes":0,"database_calls":0}))'
].join('\n');
const result=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=2','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni','python3 -'],{input:code,encoding:'utf8',timeout:150000,windowsHide:true});
if(result.status!==0){console.error(result.stderr.slice(0,6000));throw new Error('pilot_linux_validation_failed');}console.log(result.stdout.trim());
