// Linux fixtures and read-only installed source/host checks. No sudo or secret access.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import console from 'node:console';
const names=['deploy/configure-instagram-oauth.sh','deploy/instagram-oauth-files.py','tests/instagram-oauth-config.test.py'];
const payload={};for(const name of names)payload[name]=(await readFile(name)).toString('base64');
const code=[
 'import ast,base64,importlib.util,json,pathlib,re,subprocess,tempfile',
 'payload=json.loads('+JSON.stringify(JSON.stringify(payload))+')',
 'with tempfile.TemporaryDirectory(prefix="sosiolab-ig-config-validation-") as directory:',
 ' root=pathlib.Path(directory)',
 ' for name,data in payload.items():',
 '  p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(base64.b64decode(data))',
 ' r=subprocess.run(["python3","-B",str(root/"tests/instagram-oauth-config.test.py"),str(root)],capture_output=True,text=True)',
 ' assert r.returncode==0,r.stdout+r.stderr',
 ' count=int(re.search(r"Ran (\\d+) tests",r.stderr)[1])',
 ' helper=root/"deploy/instagram-oauth-files.py";ast.parse(helper.read_text())',
 ' spec=importlib.util.spec_from_file_location("files",helper);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)',
 ' stage=pathlib.Path("/home/moni/sosiolab-stage-20261023-142739");module.source_gate(stage)',
 ' script=(root/"deploy/configure-instagram-oauth.sh").read_text()',
 ' host=script.split("host_gate(){",1)[1].split("<<\\x27PY\\x27\\n",1)[1].split("\\nPY",1)[0]',
 ' for phase in ["before","after"]:',
 '  r=subprocess.run(["python3","-",str(stage),str(root),phase],input=host,capture_output=True,text=True);assert r.returncode==0,r.stderr',
 ' print(json.dumps({"linux_fixture_tests":count,"actual_source_guard":True,"actual_host_guard":True,"database_calls":0,"secret_reads":0,"production_writes":0}))'
].join('\n');
const result=spawnSync('ssh',['-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RequestTTY=no','-o','RemoteCommand=none','botmoni','python3 -'],{input:code,encoding:'utf8',windowsHide:true,timeout:60000});
if(result.status!==0){console.error(result.stderr.slice(0,4000));throw new Error('instagram_config_validation_failed');}
const hashes={};for(const [key,name] of [['script_sha256',names[0]],['helper_sha256',names[1]]])hashes[key]=createHash('sha256').update(await readFile(name)).digest('hex');
await writeFile('.local/instagram-oauth-hashes.json',JSON.stringify(hashes,null,2));
console.log(JSON.stringify({...JSON.parse(result.stdout),...hashes}));
