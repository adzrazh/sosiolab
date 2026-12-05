#!/usr/bin/env bash
# Owner terminal only: prepare paused connection code/secret/backup, then activate after PC receipt.
set -Eeuo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 && "$#" == 6 ]]
stage="$(cd -- "$(dirname -- "$BASH_SOURCE")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 && "${6:-}" =~ ^(prepare|activate)$ ]]
for hash in "${@:1:5}";do [[ "$hash" =~ ^[a-f0-9]{64}$ ]];done
[[ "$(sha256sum "$BASH_SOURCE" | cut -d' ' -f1)" == "$1" ]]
phase="$6";archive_hash="$2";guard_hash="$4"
release=/opt/sosiolab/releases/20261024-threads-operations
envfile=/etc/sosiolab/sosiolab.env
secretfile=/etc/sosiolab/keys/facebook-app-secret
node=/opt/sosiolab/runtime/bin/node
[[ "$(readlink -f /opt/sosiolab/current)" == "$release" && ! -L "$release" ]]
[[ ! -L /opt/sosiolab/facebook-connections.lock ]]
exec 9>/opt/sosiolab/facebook-connections.lock;flock -n 9
[[ ! -e "$stage/facebook-status-$phase.json" && ! -e "$stage/facebook-activated.json" ]]
private="$(mktemp -d /root/sosiolab-facebook.XXXXXXXX)"
for spec in "facebook-connections-20261027.tar.gz:$2:package.tar.gz" "facebook-files.py:$3:files.py" "facebook-guard.mjs:$4:guard.mjs" "facebook-oauth-files.py:$5:oauth.py";do
 IFS=: read -r name expected target <<< "$spec"
 [[ -f "$stage/$name" && ! -L "$stage/$name" ]]
 install -m 0600 "$stage/$name" "$private/$target"
 [[ "$(sha256sum "$private/$target" | cut -d' ' -f1)" == "$expected" ]]
done
helper="$private/files.py";config="$private/oauth.py";log="$private/private-errors.txt"
step=preflight;changed=false;web_touched=false;created=false;env_changed=false;migration_started=false
rollback(){
 trap - ERR HUP INT TERM
 set +e
 unset secret
 recovered=true
 if [[ "$env_changed" == true ]];then
  if [[ "$phase" == prepare ]];then cp -a "$private/environment-before" "$envfile" >> "$log" 2>&1 || recovered=false
  elif ! python3 "$config" verify-off >> "$log" 2>&1;then python3 "$config" disable >> "$log" 2>&1 || recovered=false;fi
 fi
 if [[ "$changed" == true ]];then
  systemctl stop sosiolab-web >> "$log" 2>&1
  migration_state=base
  if [[ "$migration_started" == true ]];then
   migration_state="$(cd "$release";runuser -u sosiolab -- "$node" --env-file="$envfile" --import tsx --input-type=module 2>> "$log" <<'JS'
import {createPool} from './packages/database/index.ts';
const p=createPool();try{const names=(await p.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map(r=>r.name);if(names.length===17&&names.at(-1)==='017_facebook_connections.sql')console.log('migrated');else if(names.length===15&&names.at(-1)==='015_instagram_worker.sql')console.log('base');else throw new Error('schema');}finally{await p.end();}
JS
)" || migration_state=unknown
  fi
  if [[ "$migration_state" == migrated ]];then python3 "$helper" restore "$release" "$private" migrated >> "$log" 2>&1 || recovered=false
  elif [[ "$migration_state" == base ]];then python3 "$helper" restore "$release" "$private" >> "$log" 2>&1 || recovered=false
  else recovered=false;fi
 fi
 if [[ "$created" == true ]];then rm -f -- "$secretfile" || recovered=false;fi
 if [[ "$web_touched" == true && "$recovered" == true ]];then systemctl start sosiolab-web >> "$log" 2>&1 || recovered=false;fi
 python3 - "$stage" "$phase" "$step" "$recovered" <<'PY'
import json,os,pathlib,pwd,sys
p=pathlib.Path(sys.argv[1])/('facebook-status-'+sys.argv[2]+'.json');assert not p.is_symlink()
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o640)
with os.fdopen(fd,'w') as f:
 json.dump({'completed':False,'phase':sys.argv[2],'failed_step':sys.argv[3],'rollback_completed':sys.argv[4]=='true','worker_restart_requests':0,'provider_requests':0},f);os.fchmod(f.fileno(),0o640);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid)
PY
 echo "Tahap Facebook belum selesai pada $phase/$step. Jangan ulang helper; minta agen membaca laporan aman."
 exit 1
}
trap rollback ERR HUP INT TERM
host_gate(){
 python3 - "$private" "$1" "$config" <<'PY'
import hashlib,importlib.util,json,pathlib,pwd,stat,subprocess,sys
private=pathlib.Path(sys.argv[1]);mode=sys.argv[2];service_uid=pwd.getpwnam('sosiolab').pw_uid
spec=importlib.util.spec_from_file_location('config',sys.argv[3]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
env=pathlib.Path('/etc/sosiolab/sosiolab.env');assert env.is_file() and not env.is_symlink() and env.stat().st_uid==service_uid and stat.S_IMODE(env.stat().st_mode)==0o600
units=['sosiolab-web.service','sosiolab-postgres.service','sosiolab-threads-worker.service','sosiolab-instagram-worker.service']+[f'sosiolab-{k}.{e}' for k in ['threads-maintenance','operations-check','operations-backup'] for e in ['service','timer']]
paths=[pathlib.Path('/etc/systemd/system')/n for n in units]+sorted(p for p in pathlib.Path('/etc/nginx').rglob('*') if p.is_file() and not p.is_symlink())
files={}
for p in paths:
 assert p.is_file() and not p.is_symlink() and p.stat().st_uid==0 and not p.stat().st_mode&0o022;files[str(p)]=hashlib.sha256(p.read_bytes()).hexdigest()
pids={}
for n in ['nginx','pm2-moni','sosiolab-postgres','sosiolab-threads-worker','sosiolab-instagram-worker']:
 assert subprocess.run(['systemctl','is-active','--quiet',n]).returncode==0
 pid=subprocess.check_output(['systemctl','show','-p','MainPID','--value',n],text=True).strip();assert pid.isdigit() and int(pid)>0
 fields=(pathlib.Path('/proc')/pid/'stat').read_text().split(') ',1)[1].split();pids[n]={'pid':pid,'starttime':fields[19]}
for n in ['sosiolab-threads-maintenance.timer','sosiolab-operations-check.timer','sosiolab-operations-backup.timer']:
 assert subprocess.run(['systemctl','is-active','--quiet',n]).returncode==0 and subprocess.check_output(['systemctl','is-enabled',n],text=True).strip()=='enabled'
children={}
for p in pathlib.Path('/proc').glob('[0-9]*/stat'):
 try:
  f=p.read_text().split(') ',1)[1].split()
  if f[1]==pids['pm2-moni']['pid']:children[p.parent.name]=f[19]
 except (FileNotFoundError,PermissionError):pass
assert children
value={'files':files,'pids':pids,'pm2_children':children,'non_facebook_environment':m.environment_fingerprint(env.read_text())}
p=private/'host-before.json'
if mode=='before':p.write_text(json.dumps(value))
else:assert json.loads(p.read_text())==value
PY
}
[[ ! -L /opt/sosiolab/admin ]]
install -d -m 0755 -o root -g root /opt/sosiolab/admin
guard=/opt/sosiolab/admin/facebook-guard-20261027.mjs
[[ ! -L "$guard" ]]
if [[ -e "$guard" ]];then [[ "$(sha256sum "$guard" | cut -d' ' -f1)" == "$guard_hash" ]];else install -m 0644 -o root -g root "$private/guard.mjs" "$guard";fi
python3 - "$guard" <<'PY'
import pathlib,stat,sys
p=pathlib.Path(sys.argv[1]);assert p.resolve()==p and p.stat().st_uid==0 and stat.S_ISREG(p.stat().st_mode) and stat.S_IMODE(p.stat().st_mode)==0o644
PY
database_gate(){ (cd "$release";runuser -u sosiolab -- "$node" --env-file="$envfile" --import tsx "$guard" "$1"); }
health(){
 local ready=false
 for _ in {1..25};do
  if [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health || true)" == 200 ]];then ready=true;break;fi
  sleep 1
 done
 [[ "$ready" == true ]]
}
if [[ "$phase" == prepare && -e "$stage/facebook-prepared.json" ]];then
 step=resume_prepared
 python3 - "$stage/facebook-prepared.json" "$archive_hash" "$release" "$private" <<'PY'
import json,pathlib,stat,sys,tarfile
p=pathlib.Path(sys.argv[1]);assert p.is_file() and not p.is_symlink() and p.stat().st_uid==0 and stat.S_IMODE(p.stat().st_mode)==0o640
r=json.loads(p.read_text());assert r['prepared'] and r['archive_sha256']==sys.argv[2]
with tarfile.open(pathlib.Path(sys.argv[4])/'package.tar.gz','r:gz') as f:m=json.load(f.extractfile('facebook-manifest.json'))
import hashlib
for n,h in {**m['base_hashes'],**m['new_hashes']}.items():
 p=pathlib.Path(sys.argv[3])/n;assert p.is_file() and not p.is_symlink() and hashlib.sha256(p.read_bytes()).hexdigest()==h
PY
 python3 "$config" verify-off >> "$log" 2>&1
 database_gate 17 > "$private/resume.json" 2>> "$log"
 echo 'Persiapan Facebook sudah terverifikasi; lanjut offsite tanpa mengulang secret/migrasi/restart.'
 exit 0
fi
host_gate before >> "$log" 2>&1
if [[ "$phase" == prepare ]];then
 step=package
 python3 "$helper" prepare "$release" "$private" "$private/package.tar.gz" >> "$log" 2>&1
 database_gate 15 > "$private/before.json" 2>> "$log"
 cp -a "$envfile" "$private/environment-before"
 [[ ! -e "$secretfile" && ! -L "$secretfile" ]]
 step=stop_web;web_touched=true;systemctl stop sosiolab-web >> "$log" 2>&1
 step=install;changed=true;python3 "$helper" install "$release" "$private" >> "$log" 2>&1
 step=migrate;migration_started=true
 (cd "$release";runuser -u sosiolab -- "$node" --env-file="$envfile" --import tsx --input-type=module <<'JS'
import {createPool,migrate} from './packages/database/index.ts';
const u=new URL(process.env.DATABASE_URL);u.searchParams.set('options','-c lock_timeout=5000 -c statement_timeout=60000');const p=createPool(u.toString());try{await migrate(p);}finally{await p.end();}
JS
) >> "$log" 2>&1
 step=secret
 if python3 "$config" reuse >> "$log" 2>&1;then created=true
 else
  rc="$?";[[ "$rc" == 20 ]]
  echo 'App SosioLab 2021883725189492. Masukkan App Secret hanya pada prompt tersembunyi berikut, bukan di chat.'
  IFS= read -r -s -p 'Facebook App Secret: ' secret < /dev/tty
  printf '\n';[[ "$secret" =~ ^[A-Za-z0-9_-]{16,256}$ ]]
  printf '%s' "$secret" | python3 "$config" secret >> "$log" 2>&1;unset secret;created=true
 fi
 step=environment;env_changed=true;python3 "$config" prepare >> "$log" 2>&1;python3 "$config" verify-off >> "$log" 2>&1
 step=restart_web;systemctl start sosiolab-web >> "$log" 2>&1;health >> "$log" 2>&1
 step=backup;systemctl start sosiolab-operations-backup >> "$log" 2>&1
 database_gate 17 > "$private/after.json" 2>> "$log"
 host_gate after >> "$log" 2>&1
 python3 "$helper" verify "$release" "$private" >> "$log" 2>&1
else
 step=prepared_proof
 python3 - "$stage/facebook-prepared.json" "$archive_hash" "$private" "$release" <<'PY'
import hashlib,json,pathlib,re,stat,sys,tarfile
p=pathlib.Path(sys.argv[1]);assert p.is_file() and not p.is_symlink() and p.stat().st_uid==0 and stat.S_IMODE(p.stat().st_mode)==0o640
r=json.loads(p.read_text());assert r['prepared'] and r['archive_sha256']==sys.argv[2]
previous=pathlib.Path(r['private_state']);assert re.fullmatch(r'/root/sosiolab-facebook\.[A-Za-z0-9]{8}',str(previous)) and previous.resolve()==previous and previous.stat().st_uid==0 and stat.S_IMODE(previous.stat().st_mode)==0o700
secret=pathlib.Path('/etc/sosiolab/keys/facebook-app-secret');assert secret.is_file() and not secret.is_symlink() and stat.S_IMODE(secret.stat().st_mode)==0o600
assert hashlib.sha256(secret.read_bytes()).hexdigest()==json.loads((previous/'secret-proof.json').read_text())['sha256']
with tarfile.open(pathlib.Path(sys.argv[3])/'package.tar.gz','r:gz') as f:m=json.load(f.extractfile('facebook-manifest.json'))
for n,h in {**m['base_hashes'],**m['new_hashes']}.items():
 p=pathlib.Path(sys.argv[4])/n;assert p.is_file() and not p.is_symlink() and hashlib.sha256(p.read_bytes()).hexdigest()==h
PY
 python3 "$config" verify-off >> "$log" 2>&1
 database_gate 17 > "$private/before.json" 2>> "$log"
 step=offsite_receipt;systemctl start sosiolab-operations-check >> "$log" 2>&1
 metadata="$(python3 - <<'PY'
import json,pathlib,re,stat
p=pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json');assert p.resolve()==p and p.stat().st_uid==0 and stat.S_IMODE(p.stat().st_mode)==0o640
b=json.loads(p.read_text());assert b['restore_tables']==52 and b['schema']=='017_facebook_connections.sql' and b['facebook_secret_included'] is True
n=next(n for n in b['encrypted_files'] if n.startswith('sosiolab-data-'));h=b['encrypted_files'][n];assert re.fullmatch(r'[a-f0-9]{64}',h) and re.fullmatch(r'[0-9TZ:.-]+',b['created_at'])
print(h+' '+b['created_at'])
PY
)"
 read -r backup_hash backup_time <<< "$metadata"
 (cd "$release";runuser -u sosiolab -- "$node" --env-file="$envfile" --import tsx --input-type=module - "$backup_hash" "$backup_time" <<'JS'
import {createPool} from './packages/database/index.ts';
const [hash,time]=process.argv.slice(2),p=createPool();try{const r=await p.query('SELECT 1 FROM threads_operations_status WHERE backup_sha256=$1 AND offsite_sha256=$1 AND backup_at=$2 AND offsite_backup_at=$2 AND offsite_at>=backup_at AND threads_operations_ready(workspace_id)',[hash,time]);if(r.rowCount!==1)throw new Error('offsite');}finally{await p.end();}
JS
) >> "$log" 2>&1
 step=enable;env_changed=true;python3 "$config" enable >> "$log" 2>&1
 step=restart_web;web_touched=true;systemctl restart sosiolab-web >> "$log" 2>&1;health >> "$log" 2>&1
 [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/oauth/facebook/callback)" == 401 ]]
 database_gate 17 > "$private/after.json" 2>> "$log"
 host_gate after >> "$log" 2>&1
fi
step=report
python3 - "$stage" "$private" "$phase" "$archive_hash" <<'PY'
import datetime,hashlib,json,os,pathlib,pwd,stat,sys
stage,private=map(pathlib.Path,sys.argv[1:3]);phase=sys.argv[3]
before=json.loads((private/'before.json').read_text());after=json.loads((private/'after.json').read_text())
assert before['content_schedule_sha256']==after['content_schedule_sha256'] and before['threads_deliveries']==after['threads_deliveries'] and before['main_mfa_valid'] and after['main_mfa_valid']
assert after['schema']=='017_facebook_connections.sql' and after['facebook_oauth_enabled']==(phase=='activate')
bpath=pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json');assert bpath.is_file() and not bpath.is_symlink() and bpath.stat().st_uid==0
b=json.loads(bpath.read_text());assert b['restore_tables']==52 and b['main_mfa_after_restore']=='valid' and b['facebook_secret_included'] is True
assert datetime.datetime.fromisoformat(b['created_at'].replace('Z','+00:00'))>=datetime.datetime.fromisoformat(before['checked_at'].replace('Z','+00:00')) if phase=='prepare' else True
if phase=='prepare':
 secret=pathlib.Path('/etc/sosiolab/keys/facebook-app-secret');p=private/'secret-proof.json';p.write_text(json.dumps({'sha256':hashlib.sha256(secret.read_bytes()).hexdigest()}));p.chmod(0o600)
value={'prepared':phase=='prepare','activated':phase=='activate','phase':phase,'archive_sha256':sys.argv[4],'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'schema':after['schema'],'restore_tables':52,'generation':b['generation'],'facebook_secret_included':True,'oauth_enabled':phase=='activate','app_id':'2021883725189492','content_schedule_unchanged':True,'before_content_schedule_sha256':before['content_schedule_sha256'],'after_content_schedule_sha256':after['content_schedule_sha256'],'threads_pending_before':before['threads_pending'],'threads_pending_after':after['threads_pending'],'worker_and_timers_unchanged':True,'web_only_restart':True,'provider_requests':0,'offsite_verified_before_activation':phase=='activate'}
if phase=='prepare':value['private_state']=str(private)
p=stage/('facebook-prepared.json' if phase=='prepare' else 'facebook-activated.json');assert not p.is_symlink()
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o640)
with os.fdopen(fd,'w') as f:json.dump(value,f,indent=2);os.fchmod(f.fileno(),0o640);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid)
PY
trap - ERR HUP INT TERM
if [[ "$phase" == prepare ]];then echo 'Persiapan Facebook selesai. Backup/restore52 terenkripsi tersedia; OAuth tetap mati sampai offsite PC terverifikasi.'
else echo 'Konfigurasi Facebook selesai. Login Page tersedia; akun baru tetap dijeda dan belum tersambung.';fi
