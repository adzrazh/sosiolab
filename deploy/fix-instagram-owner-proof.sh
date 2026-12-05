#!/usr/bin/env bash
# One-file correction, existing-result reconciliation, then backup. Never publishes.
set -Eeuo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ && "${3:-}" =~ ^[a-f0-9]{64}$ ]]
[[ ! -L "${BASH_SOURCE[0]}" && "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
for name in scheduler-owner-proof.ts reconcile-instagram-pilot.mjs;do [[ -f "$stage/$name" && ! -L "$stage/$name" ]];done
[[ "$(sha256sum "$stage/scheduler-owner-proof.ts" | cut -d' ' -f1)" == "$2" && "$(sha256sum "$stage/reconcile-instagram-pilot.mjs" | cut -d' ' -f1)" == "$3" ]]
[[ "$(readlink -f /opt/sosiolab/current)" == /opt/sosiolab/releases/20261024-threads-operations ]]
[[ ! -e "$stage/instagram-owner-fix-report.json" && ! -L "$stage/instagram-owner-fix-report.json" ]]
[[ -d /var/lib/sosiolab/operations && ! -L /var/lib/sosiolab/operations && "$(stat -c %U /var/lib/sosiolab/operations)" == root ]]
[[ ! -L /var/lib/sosiolab/operations/instagram-owner-fix.lock ]]
exec 9>/var/lib/sosiolab/operations/instagram-owner-fix.lock
flock -n 9
private="$(mktemp -d /root/sosiolab-instagram-owner-fix.XXXXXXXX)"
public=/opt/sosiolab/pilot/instagram-proof-fix-20261026
[[ ! -e "$public" && ! -L "$public" && ! -L /opt/sosiolab/pilot && "$(stat -c %U /opt/sosiolab/pilot)" == root ]]
mkdir "$public"
chmod 0755 "$public"
install -m 0644 "$stage/scheduler-owner-proof.ts" "$private/scheduler.ts"
install -m 0644 "$stage/reconcile-instagram-pilot.mjs" "$public/reconcile.mjs"
[[ "$(sha256sum "$private/scheduler.ts" | cut -d' ' -f1)" == "$2" && "$(sha256sum "$public/reconcile.mjs" | cut -d' ' -f1)" == "$3" ]]
phase=preflight
applied=false
rollback=false
failed(){
 trap - ERR
 set +e
 if [[ "$applied" == true && "$phase" != reconcile && "$phase" != backup && "$phase" != final ]];then
  cp -- "$private/before-scheduler.ts" /opt/sosiolab/current/packages/domain/scheduler.ts
  chmod 0644 /opt/sosiolab/current/packages/domain/scheduler.ts
  systemctl restart sosiolab-web sosiolab-instagram-worker >> "$private/private-errors.txt" 2>&1
  rollback=true
 fi
 python3 - "$stage" "$phase" "$applied" "$rollback" <<'PY'
import json,os,pathlib,pwd,sys
s=pathlib.Path(sys.argv[1]);r={'completed':False,'failed_step':sys.argv[2],'source_applied':sys.argv[3]=='true','source_rollback_attempted':sys.argv[4]=='true','public_effect_requests':0,'publishing_not_enabled':True}
p=s/'instagram-owner-fix-report.json';assert not p.is_symlink()
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid);os.fchmod(f.fileno(),0o640)
PY
 echo 'Perbaikan bukti Instagram belum selesai. Jangan ulangi; laporan fase aman tersedia.'
 exit 1
}
trap failed ERR
python3 - "$stage" "$private" <<'PY'
import hashlib,json,pathlib,subprocess,sys,tarfile
s,p=map(pathlib.Path,sys.argv[1:]);c=pathlib.Path('/opt/sosiolab/current');a=s/'instagram-pilot-20261026.tar.gz'
assert not a.is_symlink() and hashlib.sha256(a.read_bytes()).hexdigest()=='804077aacd5e479460de94c64f3b481c2ae1d700143952e89fc67060d19a0fca'
with tarfile.open(a) as t:m=json.load(t.extractfile('manifest.json'))
expected={**m['base'],**{n:m['payload'][n] for n in ['apps/worker/instagram.ts','packages/providers/instagram-media-edge.ts']}}
for n,h in expected.items():assert not (c/n).is_symlink() and hashlib.sha256((c/n).read_bytes()).hexdigest()==h
r=s/'instagram-pilot-proof-report.json';assert r.stat().st_uid==0 and r.stat().st_mode&511==0o640
d=json.loads(r.read_text());o=d['observations'][0]
assert d['completed'] and d['database_read_only'] and d['public_effect_requests']==0 and d['attempt_count']==1 and o['owner_matches_subject'] and o['caption_matches'] and o['id_matches'] and o['permalink_matches_observed']
units=['sosiolab-web','sosiolab-instagram-worker','sosiolab-threads-worker','sosiolab-postgres','nginx','pm2-moni']
pids={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in units};assert all(v.isdigit() and int(v)>0 for v in pids.values())
files={str(f):hashlib.sha256(f.read_bytes()).hexdigest() for f in pathlib.Path('/etc/systemd/system').glob('sosiolab-*') if f.is_file()}
for f in [pathlib.Path('/etc/nginx/sites-available/sosial.botmoni.com')]:files[str(f)]=hashlib.sha256(f.read_bytes()).hexdigest()
children={}
for f in pathlib.Path('/proc').glob('[0-9]*/stat'):
 try:
  fields=f.read_text().split(') ',1)[1].split()
  if fields[1]==pids['pm2-moni']:children[f.parent.name]=fields[19]
 except FileNotFoundError:pass
(p/'before.json').write_text(json.dumps({'pids':pids,'files':files,'expected':expected,'pm2_children':children}))
f=c/'packages/domain/scheduler.ts';(p/'before-scheduler.ts').write_bytes(f.read_bytes());(p/'before-scheduler.ts').chmod(0o600)
PY
cd /opt/sosiolab/current
run_cli(){ runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx "$public/reconcile.mjs" "$1"; }
phase=guard
run_cli guard > "$private/guard.json" 2> "$private/private-errors.txt"
phase=source
pending=/opt/sosiolab/current/packages/domain/.instagram-owner-proof.pending
[[ ! -e "$pending" && ! -L "$pending" ]]
install -m 0644 "$private/scheduler.ts" "$pending"
applied=true
mv -T -- "$pending" /opt/sosiolab/current/packages/domain/scheduler.ts
phase=restart
systemctl restart sosiolab-web sosiolab-instagram-worker >> "$private/private-errors.txt" 2>&1
phase=health
healthy=false
for n in {1..25};do
 if [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health)" == 200 ]];then healthy=true;break;fi
 sleep 1
done
[[ "$healthy" == true ]]
phase=reconcile
run_cli reconcile > "$private/result.json" 2>> "$private/private-errors.txt"
phase=backup
systemctl start sosiolab-operations-backup >> "$private/private-errors.txt" 2>&1
phase=final
python3 - "$stage" "$private" "$2" <<'PY'
import hashlib,json,os,pathlib,pwd,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:3]);before=json.loads((p/'before.json').read_text());r=json.loads((p/'result.json').read_text())
assert r['completed'] and r['status']=='published' and r['publishing_paused'] and r['attempt_count']==1 and r['public_effect_requests']==0
for u,pid in before['pids'].items():
 now=subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip();assert now.isdigit() and int(now)>0
 if u not in ['sosiolab-web','sosiolab-instagram-worker']:assert now==pid
for n,h in before['files'].items():assert hashlib.sha256(pathlib.Path(n).read_bytes()).hexdigest()==h
children={}
for f in pathlib.Path('/proc').glob('[0-9]*/stat'):
 try:
  fields=f.read_text().split(') ',1)[1].split()
  if fields[1]==before['pids']['pm2-moni']:children[f.parent.name]=fields[19]
 except FileNotFoundError:pass
assert children==before['pm2_children']
for n,h in before['expected'].items():assert hashlib.sha256((pathlib.Path('/opt/sosiolab/current')/n).read_bytes()).hexdigest()==(sys.argv[3] if n=='packages/domain/scheduler.ts' else h)
b=json.loads(pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json').read_text())
assert b['schema']=='015_instagram_worker.sql' and b['restore_tables']==46 and b['restore_assets']==2 and b['main_mfa_after_restore']=='valid' and b['created_at']>=r['verified_at']
r.update({'source_sha256':sys.argv[3],'backup_generation':b['generation'],'restore_tables':46,'restore_assets':2,'protected_pids_unchanged':True,'offsite_verified':False,'source_entries_verified':len(before['expected'])})
fd=os.open(s/'instagram-owner-fix-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid);os.fchmod(f.fileno(),0o640)
PY
trap - ERR
echo 'Perbaikan bukti Instagram dan backup/restore46 selesai. Semua akun tetap dijeda; salinan PC berikutnya.'
