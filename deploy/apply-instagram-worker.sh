#!/usr/bin/env bash
# F5G stage1: owner-assisted source/schema update; IG publisher stays OFF. No credential input.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]]
stage="$(cd -- "$(dirname -- "$BASH_SOURCE")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ && "${3:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "$BASH_SOURCE" | cut -d' ' -f1)" == "$1" ]]
archive="$stage/instagram-worker-20261025.tar.gz"
helper="$stage/instagram-worker-files.py"
[[ -f "$archive" && ! -L "$archive" && "$(sha256sum "$archive" | cut -d' ' -f1)" == "$2" ]]
[[ -f "$helper" && ! -L "$helper" && "$(sha256sum "$helper" | cut -d' ' -f1)" == "$3" ]]
release=/opt/sosiolab/releases/20261024-threads-operations
[[ "$(readlink -f /opt/sosiolab/current)" == "$release" && ! -L "$release" ]]
[[ ! -e "$stage/instagram-worker-report.json" && ! -L "$stage/instagram-worker-report.json" ]]
[[ ! -e "$stage/instagram-worker-status.json" && ! -L "$stage/instagram-worker-status.json" ]]
[[ ! -L /opt/sosiolab/instagram-worker-deploy.lock ]]
exec 9>/opt/sosiolab/instagram-worker-deploy.lock
flock -n 9
systemctl is-active --quiet sosiolab-web
private="$(mktemp -d /root/sosiolab-instagram-worker.XXXXXXXX)"
install -m 0600 "$helper" "$private/files.py"
install -m 0600 "$archive" "$private/package.tar.gz"
[[ "$(sha256sum "$private/files.py" | cut -d' ' -f1)" == "$3" ]]
[[ "$(sha256sum "$private/package.tar.gz" | cut -d' ' -f1)" == "$2" ]]
helper="$private/files.py";archive="$private/package.tar.gz";log="$private/private-errors.txt"
step=preflight;web_touched=false;changed=false
rollback(){
 trap - ERR HUP INT TERM
 set +e
 restored=true
 if [[ "$changed" == true ]];then
  systemctl stop sosiolab-web >> "$log" 2>&1
  python3 "$helper" restore "$release" "$private" >> "$log" 2>&1 || restored=false
 fi
 if [[ "$web_touched" == true && "$restored" == true ]];then
  systemctl start sosiolab-web >> "$log" 2>&1 || restored=false
 fi
 python3 - "$stage" "$step" "$restored" <<'PY'
import json,os,pathlib,pwd,sys
path=pathlib.Path(sys.argv[1])/'instagram-worker-status.json';assert not path.exists() and not path.is_symlink()
fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o640)
with os.fdopen(fd,'w') as stream:
 json.dump({'completed':False,'failed_step':sys.argv[2],'rollback_completed':sys.argv[3]=='true','schema_and_backup_compatibility_retained':True},stream)
 os.fchmod(stream.fileno(),0o640);os.fchown(stream.fileno(),0,pwd.getpwnam('moni').pw_gid)
PY
 echo "Pemasangan worker IG belum selesai pada tahap $step. Jangan ulang; periksa laporan aman."
 exit 1
}
trap rollback ERR HUP INT TERM
python3 "$helper" prepare "$release" "$private" "$archive" >> "$log" 2>&1

host_gate(){
 python3 - "$stage" "$private" "$1" <<'PY'
import hashlib,json,pathlib,subprocess,sys
stage,private=map(pathlib.Path,sys.argv[1:3]);mode=sys.argv[3]
units=['sosiolab-web.service','sosiolab-postgres.service','sosiolab-threads-worker.service']
units += ['sosiolab-'+kind+'.'+ext for kind in ['threads-maintenance','operations-check','operations-backup'] for ext in ['service','timer']]
files={}
for name in units:
 p=pathlib.Path('/etc/systemd/system')/name
 assert p.is_file() and not p.is_symlink() and p.stat().st_uid==0
 files[str(p)]=hashlib.sha256(p.read_bytes()).hexdigest()
audit=json.loads((stage/'root-audit-report.json').read_text())
for entry in audit['nginx_configs']:
 if 'sha256' not in entry:continue
 p=pathlib.Path(entry['path']);assert p.resolve().is_relative_to(pathlib.Path('/etc/nginx'))
 value=hashlib.sha256(p.read_bytes()).hexdigest();assert value==entry['sha256'];files[str(p)]=value
pids={}
for unit in ['nginx','pm2-moni','sosiolab-postgres','sosiolab-threads-worker']:
 value=subprocess.check_output(['systemctl','show','-p','MainPID','--value',unit],text=True).strip()
 assert value.isdigit() and int(value)>0
 assert subprocess.run(['systemctl','is-active','--quiet',unit]).returncode==0
 pids[unit]=value
for name in ['sosiolab-threads-maintenance.timer','sosiolab-operations-check.timer','sosiolab-operations-backup.timer']:
 assert subprocess.run(['systemctl','is-active','--quiet',name]).returncode==0
 assert subprocess.check_output(['systemctl','is-enabled',name],text=True).strip()=='enabled'
pidfile=pathlib.Path('/home/moni/.pm2/pids/botmoni-2.pid')
assert pidfile.is_file() and not pidfile.is_symlink()
main_pid=pidfile.read_text().strip();assert main_pid.isdigit()
main_fields=(pathlib.Path('/proc')/main_pid/'stat').read_text().split(') ',1)[1].split()
assert main_fields[1]==pids['pm2-moni']
children={}
for path in pathlib.Path('/proc').glob('[0-9]*/stat'):
 try:
  fields=path.read_text().split(') ',1)[1].split()
  if fields[1]==pids['pm2-moni']:children[path.parent.name]=fields[19]
 except (FileNotFoundError,PermissionError):continue
assert main_pid in children
value={'files':files,'pids':pids,'pm2_children':children,'main_botmoni':{'pid':main_pid,'starttime':main_fields[19]}}
path=private/'host-before.json'
if mode=='before':path.write_text(json.dumps(value))
else:assert json.loads(path.read_text())==value
backup=pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json')
assert backup.is_file() and not backup.is_symlink() and backup.stat().st_uid==0
report=json.loads(backup.read_text());assert report['restore_tables'] in [41,46] and report['main_mfa_after_restore']=='valid'
status=json.loads(pathlib.Path('/var/lib/sosiolab/operations/status/threads-status.json').read_text())
assert status['maintenance_completed'] and status['attention']==0
assert len(status['operations'])==1
if mode=='before':assert status['operations'][0]['ready'] and status['operations'][0]['alert_healthy']
PY
}


database_gate(){
 cd "$release"
 runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - "$1" <<'JS'
import {createPool} from './packages/database/index.ts';
import {runtimeConfig,runtimeServices,productionAuthGate} from './apps/web/server/runtime-config.ts';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const db=new URL(process.env.DATABASE_URL);db.searchParams.set('options','-c default_transaction_read_only=on');
const pool=createPool(db.toString()),after=process.argv[2]==='after',expected=after?15:12;
try{
 const runtime=runtimeConfig();if(!runtime.production||!runtime.instagram||runtime.instagramPublishingEnabled)throw new Error('ig_publisher_must_remain_off');
 const {vault}=await runtimeServices(runtime);await productionAuthGate(pool,vault);
 const migrations=(await pool.query('SELECT name,checksum FROM schema_migrations ORDER BY name')).rows;
 const names=(await readdir('packages/database/migrations')).filter(n=>/^\d+_[a-z0-9_]+\.sql$/.test(n)).sort();
 if(names.length!==expected||migrations.length!==expected)throw new Error('schema_mismatch');
 for(const [i,name] of names.entries())if(migrations[i].name!==name||migrations[i].checksum!==createHash('sha256').update(await readFile('packages/database/migrations/'+name)).digest('hex'))throw new Error('migration_mismatch');
 const counts=(await pool.query("SELECT (SELECT count(*) FROM provider_connections WHERE NOT is_mock AND state='connected')::int AS connected_accounts,(SELECT count(*) FROM deliveries WHERE NOT is_mock AND status='published')::int AS published_deliveries,(SELECT count(*) FROM publish_attempts WHERE NOT is_mock)::int AS publish_attempts,(SELECT count(*) FROM deliveries WHERE NOT is_mock AND status IN('scheduled','preparing','retry_wait','publishing','needs_review'))::int AS unresolved,(SELECT count(*) FROM threads_operating_permits WHERE revoked_at IS NULL)::int AS active_permits")).rows[0];
 if(counts.connected_accounts!==2||counts.published_deliveries!==1||counts.publish_attempts!==1||counts.unresolved!==0||counts.active_permits!==0)throw new Error('unexpected_live_work');
 const controls={workspace:(await pool.query('SELECT id,publishing_paused FROM workspaces ORDER BY id')).rows,brands:(await pool.query('SELECT id,workspace_id,publishing_paused FROM brands ORDER BY id')).rows,accounts:(await pool.query('SELECT id,workspace_id,brand_id,provider,provider_account_id,binding_version,publishing_paused FROM social_accounts ORDER BY id')).rows};
 const identity_control_sha256=createHash('sha256').update(JSON.stringify(controls)).digest('hex');
 if(!after){const ops=(await pool.query('SELECT threads_operations_ready(id) AS ready FROM workspaces')).rows;if(ops.length!==1||!ops[0].ready)throw new Error('operations_not_ready');}
 const ig=(await pool.query("SELECT (SELECT count(*) FROM instagram_connections WHERE state='connected' AND account_id IS NOT NULL)::int AS connected,(SELECT count(*) FROM social_accounts WHERE provider='instagram' AND NOT is_mock)::int AS accounts")).rows[0];if(ig.connected!==2||ig.accounts!==2)throw new Error('ig_grant_mismatch');
 console.log(JSON.stringify({main_mfa_valid:true,accounts_remain_paused:true,instagram_oauth_enabled:true,instagram_publishing_enabled:false,connected_instagram_accounts:ig.connected,...counts,identity_control_sha256,schema:migrations.at(-1).name}));
}finally{await pool.end();}
JS
}
host_gate before >> "$log" 2>&1
database_gate before > "$private/before.json" 2>> "$log"
step=backup41
backup_started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
systemctl start sosiolab-operations-backup >> "$log" 2>&1
python3 - "$private" "$backup_started" <<'PY'
import datetime,json,pathlib,sys
r=json.loads(pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json').read_text())
assert r['restore_tables']==41 and r['main_mfa_after_restore']=='valid'
assert datetime.datetime.fromisoformat(r['created_at'].replace('Z','+00:00')) >= datetime.datetime.fromisoformat(sys.argv[2].replace('Z','+00:00'))
(pathlib.Path(sys.argv[1])/'backup-before.json').write_text(json.dumps(r))
PY
# Serialize with the backup timer while files/schema change; timers remain enabled.
[[ ! -L /var/lib/sosiolab/private/operations-backup.lock ]]
exec 8>/var/lib/sosiolab/private/operations-backup.lock
flock -w 60 8
step=stop_web;web_touched=true
systemctl stop sosiolab-web >> "$log" 2>&1
step=install;changed=true
python3 "$helper" install "$release" "$private" >> "$log" 2>&1
step=migration013_015
cd "$release"
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/db.ts migrate >> "$log" 2>&1
step=database_postflight
database_gate after > "$private/after.json" 2>> "$log"
flock -u 8
step=start_web
systemctl start sosiolab-web >> "$log" 2>&1
ready=false
for _ in {1..25};do
 status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health || true)"
 if [[ "$status" == 200 ]];then ready=true;break;fi
 sleep 1
done
[[ "$ready" == true ]]
step=backup46
backup_started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
systemctl start sosiolab-operations-backup >> "$log" 2>&1
python3 - "$private" "$backup_started" <<'PY'
import datetime,json,pathlib,sys
r=json.loads(pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json').read_text())
assert r['restore_tables']==46 and r['schema']=='015_instagram_worker.sql' and r['main_mfa_after_restore']=='valid'
assert datetime.datetime.fromisoformat(r['created_at'].replace('Z','+00:00')) >= datetime.datetime.fromisoformat(sys.argv[2].replace('Z','+00:00'))
(pathlib.Path(sys.argv[1])/'backup-after.json').write_text(json.dumps(r))
PY
step=postflight
database_gate after > "$private/after.json" 2>> "$log"
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/api/v1/instagram/readiness)" == 401 ]]
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/app/accounts/instagram)" == 302 ]]
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/oauth/instagram/callback)" == 401 ]]
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/api/v1/instagram-publishing/readiness)" == 401 ]]
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/provider-media/instagram/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.jpg)" == 404 ]]
step=readonly_probe
cd "$release"
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/instagram-readiness.ts > "$private/probe.json" 2>> "$log"
python3 "$helper" verify "$release" "$private" >> "$log" 2>&1
host_gate after >> "$log" 2>&1
python3 - "$stage" "$private" "$2" <<'PY'
import datetime,json,os,pathlib,pwd,sys
stage,private=map(pathlib.Path,sys.argv[1:3]);before=json.loads((private/'before.json').read_text());after=json.loads((private/'after.json').read_text())
assert {k:v for k,v in before.items() if k!='schema'}=={k:v for k,v in after.items() if k!='schema'}
backup=json.loads((private/'backup-after.json').read_text())
probe=json.loads((private/'probe.json').read_text());assert probe['completed'] and probe['readonly'] and not probe['clearance_persisted']
assert len(probe['accounts'])==2
value={'installed':True,'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'release':'/opt/sosiolab/releases/20261024-threads-operations','archive_sha256':sys.argv[3],'web_only_restart':True,'worker_and_timers_unchanged':True,'protected_pids_unchanged':True,'nginx_and_units_unchanged':True,'secret_changed':False,'no_new_publication':True,'restore_tables':46,'backup_generation':backup['generation'],'offsite_copy_verified':False,'instagram_probe':probe,**after}
(private/'report.json').write_text(json.dumps(value,indent=2))
path=stage/'instagram-worker-report.json'
fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o640)
with os.fdopen(fd,'w') as stream:
 json.dump(value,stream,indent=2);os.fchmod(stream.fileno(),0o640);os.fchown(stream.fileno(),0,pwd.getpwnam('moni').pw_gid)
PY
trap - ERR HUP INT TERM
echo 'Pemasangan worker IG dan backup/restore46 selesai. Publisher IG tetap mati; verifikasi offsite sebelum pilot.'
