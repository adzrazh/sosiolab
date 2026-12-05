#!/usr/bin/env bash
# Final backup of the already verified pilot. No application update, restart, GET or reconciliation.
set -Eeuo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 && "${1:-}" =~ ^[a-f0-9]{64}$ ]]
[[ ! -L "${BASH_SOURCE[0]}" && "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
[[ "$(readlink -f /opt/sosiolab/current)" == /opt/sosiolab/releases/20261024-threads-operations ]]
[[ ! -e "$stage/instagram-owner-finish-report.json" && ! -L "$stage/instagram-owner-finish-report.json" ]]
[[ -d /var/lib/sosiolab/operations && ! -L /var/lib/sosiolab/operations && "$(stat -c %U /var/lib/sosiolab/operations)" == root ]]
[[ ! -L /var/lib/sosiolab/operations/instagram-owner-finish.lock ]]
exec 9>/var/lib/sosiolab/operations/instagram-owner-finish.lock
flock -n 9
cli=/opt/sosiolab/pilot/instagram-proof-fix-20261026/reconcile.mjs
[[ -f "$cli" && ! -L "$cli" && "$(stat -c %U "$cli")" == root && "$(stat -c %a "$cli")" == 644 ]]
[[ "$(sha256sum "$cli" | cut -d' ' -f1)" == aae177e3c6c5678ba1e93042b9b961f99644e12cf28e55d68ec40b4bc6631837 ]]
private="$(mktemp -d /root/sosiolab-instagram-owner-finish.XXXXXXXX)"
phase=preflight
failed(){
 trap - ERR
 python3 - "$stage" "$phase" <<'PY'
import json,os,pathlib,pwd,sys
p=pathlib.Path(sys.argv[1])/'instagram-owner-finish-report.json';assert not p.is_symlink()
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump({'completed':False,'failed_step':sys.argv[2],'public_effect_requests':0,'services_restarted':False},f);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid);os.fchmod(f.fileno(),0o640)
PY
 echo 'Finalisasi backup belum selesai. Jangan ulangi; laporan fase aman tersedia.'
 exit 1
}
trap failed ERR
python3 - "$stage" "$private" <<'PY'
import datetime,hashlib,json,pathlib,subprocess,sys,tarfile
s,p=map(pathlib.Path,sys.argv[1:]);c=pathlib.Path('/opt/sosiolab/current');r=s/'instagram-owner-fix-report.json'
assert r.stat().st_uid==0 and r.stat().st_mode&511==0o640
d=json.loads(r.read_text());assert not d['completed'] and d['failed_step']=='reconcile' and d['source_applied'] and not d['source_rollback_attempted'] and d['public_effect_requests']==0
a=s/'instagram-pilot-20261026.tar.gz';assert not a.is_symlink() and hashlib.sha256(a.read_bytes()).hexdigest()=='804077aacd5e479460de94c64f3b481c2ae1d700143952e89fc67060d19a0fca'
with tarfile.open(a) as t:m=json.load(t.extractfile('manifest.json'))
expected={**m['base'],**{n:m['payload'][n] for n in ['apps/worker/instagram.ts','packages/providers/instagram-media-edge.ts']},'packages/domain/scheduler.ts':'afcbbd623defe4e2130ce6d2d6d68c87cd842cb4d69c1d08560ddc4a1368a9a8'}
for n,h in expected.items():assert not (c/n).is_symlink() and hashlib.sha256((c/n).read_bytes()).hexdigest()==h
units=['sosiolab-web','sosiolab-instagram-worker','sosiolab-threads-worker','sosiolab-postgres','nginx','pm2-moni']
pids={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in units};assert all(v.isdigit() and int(v)>0 for v in pids.values())
children={}
for f in pathlib.Path('/proc').glob('[0-9]*/stat'):
 try:
  fields=f.read_text().split(') ',1)[1].split()
  if fields[1]==pids['pm2-moni']:children[f.parent.name]=fields[19]
 except FileNotFoundError:pass
(p/'before.json').write_text(json.dumps({'pids':pids,'children':children,'expected':expected,'started_at':datetime.datetime.now(datetime.timezone.utc).isoformat()}))
PY
phase=guard
cd /opt/sosiolab/current
# Frozen helper is allowed only in its DB-read-only, no-network guard branch.
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx "$cli" guard > "$private/guard.json" 2> "$private/private-errors.txt"
python3 - "$private" <<'PY'
import json,pathlib,sys
r=json.loads((pathlib.Path(sys.argv[1])/'guard.json').read_text());assert r['guard_passed'] and r['publishing_paused'] and r['status']=='published' and r['attempt_count']==1 and r['public_effect_requests']==0
PY
phase=backup
systemctl start sosiolab-operations-backup >> "$private/private-errors.txt" 2>&1
phase=verify
python3 - "$stage" "$private" <<'PY'
import datetime,hashlib,json,os,pathlib,pwd,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:]);before=json.loads((p/'before.json').read_text())
for u,pid in before['pids'].items():assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip()==pid
children={}
for f in pathlib.Path('/proc').glob('[0-9]*/stat'):
 try:
  fields=f.read_text().split(') ',1)[1].split()
  if fields[1]==before['pids']['pm2-moni']:children[f.parent.name]=fields[19]
 except FileNotFoundError:pass
assert children==before['children']
for n,h in before['expected'].items():assert hashlib.sha256((pathlib.Path('/opt/sosiolab/current')/n).read_bytes()).hexdigest()==h
b=json.loads(pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json').read_text())
assert b['schema']=='015_instagram_worker.sql' and b['restore_tables']==46 and b['restore_assets']==2 and b['main_mfa_after_restore']=='valid' and b['published_deliveries']>=2
assert datetime.datetime.fromisoformat(b['created_at'].replace('Z','+00:00'))>=datetime.datetime.fromisoformat(before['started_at'])
r={'completed':True,'publication_status':'published','attempt_count':1,'publishing_paused':True,'source_entries_verified':len(before['expected']),'backup_generation':b['generation'],'backup_created_at':b['created_at'],'encrypted_files':b['encrypted_files'],'restore_tables':46,'restore_assets':2,'protected_pids_unchanged':True,'public_effect_requests':0,'provider_requests':0,'services_restarted':False,'offsite_verified':False}
fd=os.open(s/'instagram-owner-finish-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid);os.fchmod(f.fileno(),0o640)
PY
trap - ERR
echo 'Backup akhir pilot Instagram dan restore46 selesai. Tidak ada restart atau posting ulang; salinan PC berikutnya.'
