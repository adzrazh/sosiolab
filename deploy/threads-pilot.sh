#!/usr/bin/env bash
# Two explicit owner-admin phases: fence+backup, then receipt-verified bounded activation.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
mode="${1:-}";[[ "$mode" == prepare || "$mode" == activate ]]
[[ "${2:-}" =~ ^[a-f0-9]{64}$ && "${3:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$2" ]]
[[ "$(readlink -f /opt/sosiolab/current)" == /opt/sosiolab/releases/20261024-threads-publishing-preparation ]]
root=/opt/sosiolab/pilot/20261024-1400
node=/opt/sosiolab/runtime/bin/node
exec 9>/var/lib/sosiolab/private/threads-pilot.lock
flock -n 9
systemctl is-active --quiet sosiolab-web
systemctl is-active --quiet sosiolab-postgres
[[ "$(sha256sum /home/moni/botmoni/BotMoni/src/services/threadsWorker.js | cut -d' ' -f1)" == 0dbe4ca79fb72477f70449700951c5adedbea52565c1c670bbf26f66fea02086 ]]
[[ "$(sha256sum /home/moni/botmoni/BotMoni/src/services/threadsStore.js | cut -d' ' -f1)" == 1083fc47dd9c88a6842df626176fa303cb36ce015ea4ca9fbf50c1ab8f42b882 ]]
[[ -f /proc/525430/status && "$(stat -c %U /proc/525430)" == moni ]]
cd /opt/sosiolab/current
activated=false
failure(){
 set +e
 if [[ "$activated" == true ]];then
  systemctl stop sosiolab-threads-worker
  runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx "$root/scripts/threads-pilot.ts" stop "$root/plan.json" >> "$root/private-errors.txt" 2>&1
  install -o sosiolab -g sosiolab -m 0600 "$root/private-env.before" /etc/sosiolab/sosiolab.env
  systemctl restart sosiolab-web
 fi
 echo 'Tahap pilot belum selesai. SosioLab belum boleh mengirim; fence lama tidak dibuka otomatis. Jangan kirim log privat.'
}
trap failure ERR
if [[ "$mode" == prepare ]];then
 [[ ! -e "$root" && ! -L "$root" && ! -e /etc/systemd/system/sosiolab-threads-worker.service && ! -L /etc/systemd/system/sosiolab-threads-worker.service ]]
 [[ ! -e "$stage/backup-threads-pilot.sh" && ! -L "$stage/backup-threads-pilot.sh" ]]
 [[ "$(sha256sum "$stage/threads-pilot-20261024-1400.tar" | cut -d' ' -f1)" == "$3" ]]
 install -d -o root -g root -m 0755 /opt/sosiolab/pilot "$root"
 python3 - "$stage" "$root" <<'PY'
import hashlib,json,os,pathlib,subprocess,sys,tarfile
s,r=map(pathlib.Path,sys.argv[1:]);allowed={'packages/domain/pilot-activation.ts','scripts/threads-pilot.ts','deploy/legacy-threads-fence.py','deploy/backup-threads-pilot.sh','deploy/verify-threads-pilot.mjs'}
assert b'/home/moni/botmoni/BotMoni/src/server.js' in pathlib.Path('/proc/525430/cmdline').read_bytes()
assert any(os.path.realpath(p)=='/home/moni/botmoni/BotMoni/data/botmoni.db' for p in pathlib.Path('/proc/525430/fd').iterdir())
with tarfile.open(s/'threads-pilot-20261024-1400.tar') as t:
 members=t.getmembers();assert len(members)==len(allowed) and {m.name for m in members}==allowed
 for m in members:
  assert m.isfile() and m.size<100000
  p=r/m.name;p.parent.mkdir(mode=0o755,parents=True,exist_ok=True)
  with p.open('xb') as f:f.write(t.extractfile(m).read())
  p.chmod(0o644)
for p in pathlib.Path('/opt/sosiolab/current/packages').iterdir():
 if p.name!='domain':(r/'packages'/p.name).symlink_to(p,target_is_directory=p.is_dir())
for p in pathlib.Path('/opt/sosiolab/current/packages/domain').iterdir():
 target=r/'packages/domain'/p.name
 if not target.exists():target.symlink_to(p,target_is_directory=p.is_dir())
for name in ['apps','node_modules']:(r/name).symlink_to(pathlib.Path('/opt/sosiolab/current')/name,target_is_directory=True)
(r/'package.json').write_text('{"type":"module"}')
for f in json.loads((s/'root-audit-report.json').read_text())['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
probe=json.loads((s/'threads-readiness-report.json').read_text());assert probe['identity_verified'] and probe['public_effect_requests']==0 and probe['publishing_paused'] and all(v['status']=='passed' for v in probe['steps'].values())
pids={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in ['nginx','pm2-moni','sosiolab-postgres']};assert all(v.isdigit() and int(v)>0 for v in pids.values());(r/'pids.json').write_text(json.dumps(pids))
text='Sering lupa uang habis buat apa?\n\nMulai dari pengeluaran kecil. Catat lewat chat WhatsApp di BotMoni, lalu cek rekapnya saat kamu butuh.\n\nKenali BotMoni: https://botmoni.com'
(r/'target.json').write_text(json.dumps({'brand_id':'34cd1c80-ae2a-482f-9a57-a6eeb40c410d','content_id':'9f968853-61d9-4519-94a7-4d5c25a26088','provider_account_id':'29205364892481524','revision':2,'scheduled_at':'2026-10-24T07:00:00.000Z','text_sha256':hashlib.sha256(text.encode()).hexdigest()}))
for p in [r/'package.json',r/'target.json']:p.chmod(0o644)
for p in r.rglob('*'):
 if p.is_dir() and not p.is_symlink():p.chmod(0o755)
PY
 runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx "$root/scripts/threads-pilot.ts" inspect "$root/target.json" > "$root/plan.json" 2> "$root/private-errors.txt"
 chmod 0644 "$root/plan.json"
 # The only legacy mutations: guarded paused=1 and five Threads-only triggers.
 for attempt in $(seq 1 30);do
  if runuser -u moni -- python3 -B "$root/deploy/legacy-threads-fence.py" apply > "$root/fence-apply.json";then break;else result=$?;[[ "$result" == 3 ]];sleep 1;fi
 done
 for attempt in $(seq 1 30);do
  if runuser -u moni -- python3 -B "$root/deploy/legacy-threads-fence.py" verify-ack > "$root/fence.json";then break;else result=$?;[[ "$result" == 3 ]];sleep 1;fi
 done
 python3 - "$root/fence.json" <<'PY'
import json,sys
r=json.load(open(sys.argv[1]));assert r['fenced'] and r['acknowledged'] and r['published']==14 and r['unresolved']==0
PY
 # Backup helper is copied from verified root-owned bundle; its stage path is required by its own guards.
 install -m 0644 "$root/deploy/backup-threads-pilot.sh" "$stage/backup-threads-pilot.sh"
 bash "$stage/backup-threads-pilot.sh" "$(sha256sum "$root/deploy/backup-threads-pilot.sh" | cut -d' ' -f1)"
 [[ -f "$root/backup-report.json" && ! -L "$root/backup-report.json" && "$(stat -c %U "$root/backup-report.json")" == root ]]
 install -m 0600 /etc/sosiolab/sosiolab.env "$root/private-env.before"
 python3 - "$root" "$stage" <<'PY'
import json,os,pathlib,pwd,sys
r,s=map(pathlib.Path,sys.argv[1:]);owner=pwd.getpwnam('moni')
plan=json.loads((r/'plan.json').read_text());report={'prepared':True,'legacy_fenced':True,'legacy_process_running':True,'runtime_enabled':False,'worker_installed':False,'publishing_paused':True,'backup_restore_tables':35,'pilot':plan}
fd=os.open(s/'threads-pilot-prepare-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(report,f,indent=2);os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
 echo 'Scheduler Threads lama dijeda dan fenced; proses utama tetap berjalan. Backup/restore selesai. Aktivasi menunggu bukti offsite PC.'
else
 [[ -d "$root" && "$(stat -c %U "$root")" == root && -f "$root/plan.json" && ! -e "$root/activation.json" && ! -e /etc/systemd/system/sosiolab-threads-worker.service && ! -L /etc/systemd/system/sosiolab-threads-worker.service ]]
 runuser -u moni -- python3 -B "$root/deploy/legacy-threads-fence.py" verify-ack > "$root/fence-current.json"
 "$node" "$root/deploy/verify-threads-pilot.mjs" > "$root/offsite-verified.json" 2>> "$root/private-errors.txt"
 chmod 0644 "$root/proof.json"
 # Reinspect after backup/offsite. Never silently move an expired pilot to another time.
 runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx "$root/scripts/threads-pilot.ts" inspect "$root/target.json" > "$root/reinspect.json" 2>> "$root/private-errors.txt"
 python3 - "$root" <<'PY'
import json,pathlib,sys
r=pathlib.Path(sys.argv[1]);a=json.loads((r/'plan.json').read_text());b=json.loads((r/'reinspect.json').read_text());assert {k:v for k,v in a.items() if k!='evidence_id'}=={k:v for k,v in b.items() if k!='evidence_id'}
PY
 activated=true
 python3 - <<'PY'
import os,pathlib,tempfile
p=pathlib.Path('/etc/sosiolab/sosiolab.env');lines=p.read_text().splitlines();key='SOSIOLAB_THREADS_PUBLISHING_ENABLED';found=[n for n,l in enumerate(lines) if l.startswith(key+'=')];assert len(found)<=1
if found:lines[found[0]]=key+'=true'
else:lines.append(key+'=true')
fd,name=tempfile.mkstemp(prefix='.pilot-env.',dir=p.parent)
with os.fdopen(fd,'w') as f:f.write('\n'.join(lines)+'\n');os.fchmod(f.fileno(),0o600);os.fchown(f.fileno(),p.stat().st_uid,p.stat().st_gid)
os.replace(name,p)
PY
 runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx "$root/scripts/threads-pilot.ts" activate "$root/plan.json" "$root/proof.json" > "$root/activation.json" 2>> "$root/private-errors.txt"
 install -o root -g root -m 0644 /opt/sosiolab/current/deploy/sosiolab-threads-worker.service /etc/systemd/system/sosiolab-threads-worker.service
 systemd-analyze verify /etc/systemd/system/sosiolab-threads-worker.service > "$root/unit-validation.txt" 2>&1
 systemctl daemon-reload
 systemctl restart sosiolab-web
 systemctl start sosiolab-threads-worker
 systemctl is-active --quiet sosiolab-web
 systemctl is-active --quiet sosiolab-threads-worker
 # Deliberately not enabled at boot: this is one bounded pilot, not unattended rollout.
 python3 - "$root" "$stage" <<'PY'
import hashlib,json,os,pathlib,pwd,subprocess,sys
r,s=map(pathlib.Path,sys.argv[1:]);owner=pwd.getpwnam('moni')
for u,pid in json.loads((r/'pids.json').read_text()).items():assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip()==pid
for f in json.loads((s/'root-audit-report.json').read_text())['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
assert pathlib.Path('/proc/525430').exists()
report={**json.loads((r/'activation.json').read_text()),'legacy_fenced':True,'legacy_process_running':True,'protected_pids_unchanged':True,'nginx_unchanged':True,'worker_active':True,'worker_enabled_at_boot':False,'offsite_verified':True,'schema_changed':False,'public_result_verified':False}
fd=os.open(s/'threads-pilot-activation-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(report,f,indent=2);os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
 echo 'Pilot SosioLab aktif hanya untuk snapshot terpilih pukul14:00WIB. Publisher lama fenced. Hasil terbit masih perlu diperiksa.'
fi
trap - ERR
