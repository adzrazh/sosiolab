#!/usr/bin/env bash
# UX6: schema015 web/client/read models only; active publishers and queued schedules are preserved.
set -Eeuo pipefail
umask 077
[[ "$EUID" == 0 && "$SUDO_USER" == moni && -t 0 && "$#" == 4 ]]
stage="$(cd -- "$(dirname -- "$BASH_SOURCE")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
for hash in "$@";do [[ "$hash" =~ ^[a-f0-9]{64}$ ]];done
[[ "$(sha256sum "$BASH_SOURCE" | cut -d' ' -f1)" == "$1" ]]
release=/opt/sosiolab/releases/20261024-threads-operations
[[ "$(readlink -f /opt/sosiolab/current)" == "$release" && ! -L "$release" ]]
[[ ! -e "$stage/ui-workspace-report.json" && ! -e "$stage/ui-workspace-status.json" ]]
[[ ! -L /opt/sosiolab/ui-workspace-deploy.lock ]]
exec 9>/opt/sosiolab/ui-workspace-deploy.lock
flock -n 9
systemctl is-active --quiet sosiolab-web
private="$(mktemp -d /root/sosiolab-ui-workspace.XXXXXXXX)"
for spec in "ui-workspace-20261027.tar.gz:$2:package.tar.gz" "ui-workspace-files.py:$3:files.py" "ui-workspace-guard.mjs:$4:guard.mjs";do
 IFS=: read -r name expected target <<< "$spec"
 [[ -f "$stage/$name" && ! -L "$stage/$name" ]]
 install -m 0600 "$stage/$name" "$private/$target"
 [[ "$(sha256sum "$private/$target" | cut -d' ' -f1)" == "$expected" ]]
done
helper="$private/files.py"
log="$private/private-errors.txt"
step=prepare
changed=false
web_touched=false
rollback(){
 trap - ERR HUP INT TERM
 set +e
 restored=true
 if [[ "$changed" == true ]];then
  systemctl stop sosiolab-web >> "$log" 2>&1
  python3 "$helper" restore "$release" "$private" >> "$log" 2>&1 || restored=false
 fi
 if [[ "$web_touched" == true && "$restored" == true ]];then systemctl start sosiolab-web >> "$log" 2>&1 || restored=false;fi
 python3 - "$stage" "$step" "$restored" <<'PY'
import json,os,pathlib,pwd,sys
p=pathlib.Path(sys.argv[1])/'ui-workspace-status.json';assert not p.is_symlink()
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o640)
with os.fdopen(fd,'w') as f:
 json.dump({'completed':False,'failed_step':sys.argv[2],'rollback_completed':sys.argv[3]=='true','database_write_requests':0,'worker_restart_requests':0},f);os.fchmod(f.fileno(),0o640);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid)
PY
 echo "Pembaruan UI belum selesai pada tahap $step. Jangan ulang helper; periksa laporan aman bersama agen."
 exit 1
}
trap rollback ERR HUP INT TERM
python3 "$helper" prepare "$release" "$private" "$private/package.tar.gz" >> "$log" 2>&1
host_gate(){
 python3 - "$private" "$1" <<'PY'
import datetime,hashlib,json,pathlib,pwd,subprocess,sys
private=pathlib.Path(sys.argv[1]);mode=sys.argv[2]
service_uid=pwd.getpwnam('sosiolab').pw_uid
units=['sosiolab-web.service','sosiolab-postgres.service','sosiolab-threads-worker.service','sosiolab-instagram-worker.service']
units+=['sosiolab-'+kind+'.'+ext for kind in ['threads-maintenance','operations-check','operations-backup'] for ext in ['service','timer']]
files={}
paths=[pathlib.Path('/etc/systemd/system')/n for n in units]+[pathlib.Path('/etc/sosiolab/sosiolab.env')]
paths+=sorted(p for p in pathlib.Path('/etc/nginx').rglob('*') if p.is_file() and not p.is_symlink())
for p in paths:
 expected_uid=service_uid if str(p)=='/etc/sosiolab/sosiolab.env' else 0
 assert p.is_file() and not p.is_symlink() and p.stat().st_uid==expected_uid and not p.stat().st_mode & 0o022
 files[str(p)]=hashlib.sha256(p.read_bytes()).hexdigest()
pids={}
for n in ['nginx','pm2-moni','sosiolab-postgres','sosiolab-threads-worker','sosiolab-instagram-worker']:
 assert subprocess.run(['systemctl','is-active','--quiet',n]).returncode==0
 pid=subprocess.check_output(['systemctl','show','-p','MainPID','--value',n],text=True).strip();assert pid.isdigit() and int(pid)>0
 fields=(pathlib.Path('/proc')/pid/'stat').read_text().split(') ',1)[1].split();pids[n]={'pid':pid,'starttime':fields[19]}
for n in ['sosiolab-threads-maintenance.timer','sosiolab-operations-check.timer','sosiolab-operations-backup.timer']:
 assert subprocess.run(['systemctl','is-active','--quiet',n]).returncode==0
 assert subprocess.check_output(['systemctl','is-enabled',n],text=True).strip()=='enabled'
children={}
for p in pathlib.Path('/proc').glob('[0-9]*/stat'):
 try:
  f=p.read_text().split(') ',1)[1].split()
  if f[1]==pids['pm2-moni']['pid']:children[p.parent.name]=f[19]
 except (FileNotFoundError,PermissionError):pass
assert children
value={'files':files,'pids':pids,'pm2_children':children}
before=private/'host-before.json'
if mode=='before':before.write_text(json.dumps(value))
else:assert json.loads(before.read_text())==value
backup_path=pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json')
status_path=pathlib.Path('/var/lib/sosiolab/operations/status/threads-status.json')
for p,uid in [(backup_path,0),(status_path,service_uid)]:assert p.is_file() and p.resolve()==p and p.stat().st_uid==uid and not p.stat().st_mode & 0o022
backup=json.loads(backup_path.read_text())
assert backup['restore_tables']==46 and backup['schema']=='015_instagram_worker.sql' and backup['main_mfa_after_restore']=='valid'
status=json.loads(status_path.read_text())
assert status['maintenance_completed'] and status['attention']==0 and len(status['operations'])==1
o=status['operations'][0];assert o['ready'] and o['alert_healthy'] and o['backup_at']==o['offsite_backup_at']==backup['created_at']
when=datetime.datetime.fromisoformat(o['backup_at'].replace('Z','+00:00'))
assert datetime.timedelta(0)<=datetime.datetime.now(datetime.timezone.utc)-when<datetime.timedelta(hours=26)
PY
}
# The public helper contains no credentials; only sosiolab reads its environment internally.
python3 - <<'PY'
import pathlib
p=pathlib.Path('/opt/sosiolab/admin')
assert not p.is_symlink()
if p.exists():assert p.stat().st_uid==0 and not p.stat().st_mode & 0o022
PY
install -d -m 0755 -o root -g root /opt/sosiolab/admin
guard=/opt/sosiolab/admin/ui-workspace-guard-20261027.mjs
[[ ! -L "$guard" ]]
if [[ -e "$guard" ]];then [[ "$(sha256sum "$guard" | cut -d' ' -f1)" == "$4" ]];else install -m 0644 -o root -g root "$private/guard.mjs" "$guard";fi
[[ "$(sha256sum "$guard" | cut -d' ' -f1)" == "$4" ]]
python3 - "$guard" <<'PY'
import pathlib,stat,sys
p=pathlib.Path(sys.argv[1]);assert p.resolve()==p and stat.S_ISREG(p.stat().st_mode) and p.stat().st_uid==0 and p.stat().st_mode & 0o777==0o644
PY
database_gate(){
 (cd "$release";runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx "$guard")
}
step=preflight
host_gate before >> "$log" 2>&1
database_gate > "$private/before.json" 2>> "$log"
step=stop_web
web_touched=true
systemctl stop sosiolab-web >> "$log" 2>&1
step=install
changed=true
python3 "$helper" install "$release" "$private" >> "$log" 2>&1
step=start_web
systemctl start sosiolab-web >> "$log" 2>&1
ready=false
for _ in {1..25};do
 status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health || true)"
 if [[ "$status" == 200 ]];then ready=true;break;fi
 sleep 1
done
[[ "$ready" == true ]]
step=postflight
for path in /api/v1/dashboard/overview /api/v1/publishing-calendar /api/v1/instagram-publishing/operations;do
 [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' "http://127.0.0.1:4310$path")" == 401 ]]
done
for path in /app/calendar/list /app/brands/manage;do
 [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' "http://127.0.0.1:4310$path")" == 302 ]]
done
python3 "$helper" verify "$release" "$private" >> "$log" 2>&1
host_gate after >> "$log" 2>&1
database_gate > "$private/after.json" 2>> "$log"
python3 - "$stage" "$private" "$2" <<'PY'
import datetime,json,os,pathlib,pwd,sys
stage,private=map(pathlib.Path,sys.argv[1:3]);before=json.loads((private/'before.json').read_text());after=json.loads((private/'after.json').read_text())
assert before['content_schedule_sha256']==after['content_schedule_sha256'] and before['threads_deliveries']==after['threads_deliveries']
assert before['main_mfa_valid'] and after['main_mfa_valid'] and after['schema']=='015_instagram_worker.sql'
value={'installed':True,'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'archive_sha256':sys.argv[3],'web_only_restart':True,'worker_and_timers_unchanged':True,'protected_pids_unchanged':True,'nginx_units_env_unchanged':True,'schema_changed':False,'database_write_requests':0,'provider_requests':0,'content_schedule_unchanged':True,'before_content_schedule_sha256':before['content_schedule_sha256'],'after_content_schedule_sha256':after['content_schedule_sha256'],'threads_pending_before':before['threads_pending'],'threads_pending_after':after['threads_pending'],'threads_deliveries':after['threads_deliveries'],'main_mfa_valid':True,'schema':after['schema']}
p=stage/'ui-workspace-report.json';assert not p.is_symlink()
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o640)
with os.fdopen(fd,'w') as f:
 json.dump(value,f,indent=2);os.fchmod(f.fileno(),0o640);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid)
PY
trap - ERR HUP INT TERM
echo 'Pembaruan UI SosioLab selesai. Hash konten dan jadwal tetap, worker tidak direstart.'
