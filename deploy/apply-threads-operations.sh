#!/usr/bin/env bash
# Owner-admin deployment: SosioLab only. Never creates a permit or unpauses an account.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
archive="$stage/threads-operations-20261024.tar.gz"
[[ -f "$archive" && ! -L "$archive" && "$(sha256sum "$archive" | cut -d' ' -f1)" == "$2" ]]
[[ "${3:-none}" == none || "${3:-}" == telegram ]]
old=/opt/sosiolab/releases/20261024-threads-publishing-preparation
new=/opt/sosiolab/releases/20261024-threads-operations
[[ "$(readlink -f /opt/sosiolab/current)" == "$old" && ! -e "$new" && ! -L "$new" ]]
[[ ! -e "$stage/threads-operations-report.json" ]]
systemctl is-active --quiet sosiolab-web
systemctl is-active --quiet sosiolab-postgres
private="$(mktemp -d /root/sosiolab-threads-operations.XXXXXXXX)"
log="$private/private-errors.txt"
switched=false
timers=false
rollback(){
 trap - ERR HUP INT TERM
 set +e
 if [[ "$timers" == true ]];then systemctl disable --now sosiolab-threads-maintenance.timer sosiolab-operations-check.timer sosiolab-operations-backup.timer >> "$log" 2>&1;fi
 if [[ "$switched" == true ]];then
  systemctl stop sosiolab-threads-worker >> "$log" 2>&1
  systemctl disable sosiolab-threads-worker >> "$log" 2>&1
  ln -s "$old" /opt/sosiolab/current.operations-rollback
  mv -Tf /opt/sosiolab/current.operations-rollback /opt/sosiolab/current
  systemctl restart sosiolab-web >> "$log" 2>&1
  systemctl start sosiolab-threads-worker >> "$log" 2>&1
 fi
 echo 'Pemasangan operasi Threads belum selesai. Release dipertahankan/dipulihkan; schema additive dan riwayat tidak dihapus. Jangan kirim log privat.'
 exit 1
}
trap rollback ERR HUP INT TERM
python3 - "$stage" "$archive" "$private" "$old" "$new" <<'PY'
import hashlib,json,pathlib,re,subprocess,sys,tarfile
s,archive,p,old,new=map(pathlib.Path,sys.argv[1:])
audit=json.loads((s/'root-audit-report.json').read_text())
for f in audit['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
units=['nginx','pm2-moni','sosiolab-postgres']
pids={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in units}
assert all(v.isdigit() and int(v)>0 for v in pids.values());(p/'protected-pids.json').write_text(json.dumps(pids))
with tarfile.open(archive,'r:gz') as t:
 members=t.getmembers();names=[m.name for m in members];assert len(names)==len(set(names))
 assert all(m.isfile() and 0<=m.size<=5*1024*1024 for m in members) and sum(m.size for m in members)<15*1024*1024
 manifest=json.load(t.extractfile('threads-operations-manifest.json'))
 assert manifest['base_release']==str(old) and manifest['new_release']==str(new)
 expected=set(manifest['new_hashes']);assert expected==set(names)-{'threads-operations-manifest.json'}
 allowed={'package.json','scripts/backup.ts','scripts/backup-proof.mjs','scripts/operations-backup.ts','scripts/operations-receipt.ts','scripts/operation-notification-setup.ts','scripts/operations-clearance.ts','packages/database/migrations/011_threads_operations.sql','dist/client/index.html','deploy/backup-operations.sh','deploy/check-operations.sh'}
 assert all(n in allowed or re.fullmatch(r'(?:apps/(?:web/(?:client|server)|worker)|packages/(?:domain|providers))/[a-zA-Z0-9_-]+\.(?:ts|tsx|css)',n) or re.fullmatch(r'deploy/sosiolab-(?:threads-maintenance|operations-check|operations-backup)\.(?:service|timer)',n) or re.fullmatch(r'dist/client/assets/index-[A-Za-z0-9_-]+\.(?:js|css)',n) for n in expected)
 assert {'packages/database/migrations/011_threads_operations.sql','packages/domain/threads-operations.ts','apps/worker/threads-maintenance-index.ts','scripts/backup.ts','dist/client/index.html'}.issubset(expected)
 for n,digest in manifest['base_hashes'].items():
  assert not n.startswith('/') and '..' not in pathlib.PurePosixPath(n).parts
  f=old/n
  if digest is None:assert not f.exists() and not f.is_symlink()
  else:assert f.is_file() and not f.is_symlink() and hashlib.sha256(f.read_bytes()).hexdigest()==digest
 for n in expected:
  data=t.extractfile(n).read();assert hashlib.sha256(data).hexdigest()==manifest['new_hashes'][n]
  dest=p/'patch'/n;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data);dest.chmod(0o644)
 newpkg=json.loads((p/'patch/package.json').read_text());oldpkg=json.loads((old/'package.json').read_text())
 assert all(newpkg[k]==oldpkg[k] for k in ['dependencies','devDependencies','engines'])
 (p/'manifest.json').write_text(json.dumps(manifest))
PY
runuser -u moni -- python3 -B /opt/sosiolab/pilot/20261024-1400/deploy/legacy-threads-fence.py verify-ack > "$private/fence-before.json"
cp -a "$old" "$new"
python3 - "$private" "$new" <<'PY'
import hashlib,json,pathlib,sys
p,d=map(pathlib.Path,sys.argv[1:]);assert str(d)=='/opt/sosiolab/releases/20261024-threads-operations'
for n,digest in json.loads((p/'manifest.json').read_text())['new_hashes'].items():
 dest=d/n;assert not dest.is_symlink() and dest.resolve().is_relative_to(d)
 dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes((p/'patch'/n).read_bytes());dest.chmod(0o644)
 assert hashlib.sha256(dest.read_bytes()).hexdigest()==digest
PY
cd "$new"
node=/opt/sosiolab/runtime/bin/node
# Every scope must still be paused, with no unresolved public requests.
runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - >> "$log" 2>&1 <<'JS'
import {createPool} from './packages/database/index.ts';import {runtimeConfig,runtimeServices,productionAuthGate} from './apps/web/server/runtime-config.ts';
const pool=createPool();try{const {vault}=await runtimeServices(runtimeConfig());await productionAuthGate(pool,vault);if((await pool.query("SELECT 1 FROM deliveries WHERE NOT is_mock AND status IN ('scheduled','preparing','retry_wait','publishing','needs_review')")).rowCount)throw new Error('unresolved_delivery');}finally{await pool.end();}
JS
runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/operations-backup.ts --pre-migration > "$private/pre-backup.json" 2>> "$log"
runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/db.ts migrate >> "$log" 2>&1
runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/deploy-preflight.ts >> "$log" 2>&1
install -d -m 0755 -o root -g root /var/lib/sosiolab/operations
install -d -m 2750 -o sosiolab -g moni /var/lib/sosiolab/operations/status
install -d -m 0750 -o root -g moni /var/lib/sosiolab/operations-backups
install -d -m 0700 -o moni -g moni "$stage/operations-receipts"
# Preserve the verified legacy disposition; the web cannot replace it with a self-declaration.
python3 - "$private/fence-before.json" <<'PY' | runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/operations-clearance.ts >> "$log" 2>&1
import hashlib,json,sys
data=open(sys.argv[1],'rb').read();r=json.loads(data);assert r['fenced'] and r['acknowledged'] and r['unresolved']==0
print(json.dumps({'checked_at':r['checked_at'],'sha256':hashlib.sha256(data).hexdigest()}))
PY
if [[ "${3:-none}" == telegram && ! -e /etc/sosiolab/keys/operation-notification.json ]];then
 runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/operation-notification-setup.ts
fi
[[ ! -e /opt/sosiolab/current.operations-next && ! -L /opt/sosiolab/current.operations-next ]]
ln -s "$new" /opt/sosiolab/current.operations-next
switched=true
mv -Tf /opt/sosiolab/current.operations-next /opt/sosiolab/current
for unit in sosiolab-threads-maintenance.service sosiolab-threads-maintenance.timer sosiolab-operations-check.service sosiolab-operations-check.timer sosiolab-operations-backup.service sosiolab-operations-backup.timer;do
 [[ ! -e "/etc/systemd/system/$unit" && ! -L "/etc/systemd/system/$unit" ]]
 install -m 0644 "$new/deploy/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl restart sosiolab-web sosiolab-threads-worker >> "$log" 2>&1
systemctl enable sosiolab-threads-worker >> "$log" 2>&1
timers=true
systemctl start sosiolab-operations-check.service >> "$log" 2>&1
systemctl start sosiolab-operations-backup.service >> "$log" 2>&1
systemctl start sosiolab-threads-maintenance.service >> "$log" 2>&1
systemctl enable --now sosiolab-operations-check.timer sosiolab-operations-backup.timer sosiolab-threads-maintenance.timer >> "$log" 2>&1
runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - > "$private/postflight.json" 2>> "$log" <<'JS'
import {createPool} from './packages/database/index.ts';import {runtimeConfig,runtimeServices,productionAuthGate} from './apps/web/server/runtime-config.ts';
const pool=createPool();try{
 const {vault}=await runtimeServices(runtimeConfig());await productionAuthGate(pool,vault);
 const counts=(await pool.query("SELECT (SELECT count(*) FROM deliveries WHERE NOT is_mock AND status='published')::int AS published_deliveries,(SELECT count(*) FROM publish_attempts WHERE NOT is_mock)::int AS publish_attempts,(SELECT count(*) FROM threads_operating_permits WHERE revoked_at IS NULL)::int AS active_permits")).rows[0];
 if(counts.active_permits!==0)throw new Error('unexpected_permit');console.log(JSON.stringify({accounts_remain_paused:true,main_mfa_valid:true,...counts}));
}finally{await pool.end();}
JS
python3 - "$stage" "$private" <<'PY'
import hashlib,json,os,pathlib,pwd,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:]);audit=json.loads((s/'root-audit-report.json').read_text())
for f in audit['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
for unit,pid in json.loads((p/'protected-pids.json').read_text()).items():assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',unit],text=True).strip()==pid
assert subprocess.check_output(['curl','--silent','--output','/dev/null','--write-out','%{http_code}','--max-time','10','-H','Host: sosial.botmoni.com','http://127.0.0.1:4310/health'],text=True)=='200'
backup=json.loads(pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json').read_text());assert backup['restore_tables']==39 and backup['connected_accounts']>=2 and backup['published_deliveries']>=1
before=json.loads((p/'pre-backup.json').read_text());after=json.loads((p/'postflight.json').read_text())
assert after['accounts_remain_paused'] and after['main_mfa_valid'] and after['active_permits']==0
assert all(before[k]==after[k]==backup[k] for k in ['published_deliveries','publish_attempts'])
r={'installed':True,'release':'/opt/sosiolab/releases/20261024-threads-operations','migration':'011_threads_operations.sql','restore_tables':39,'accounts_remain_paused':True,'worker_enabled_at_boot':True,'maintenance_timer':True,'backup_timer':True,'protected_pids_unchanged':True,'nginx_hashes_match':True,'offsite_copy_verified':False,'no_new_publication':True}
f=s/'threads-operations-report.json';fd=os.open(f,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as out:json.dump(r,out,indent=2);owner=pwd.getpwnam('moni');os.fchown(out.fileno(),owner.pw_uid,owner.pw_gid)
PY
trap - ERR HUP INT TERM
echo 'Operasi Threads terpasang. Akun tetap dijeda; backup terenkripsi/restore lulus. Salinan offsite PC dan kesiapan kanal notifikasi tetap diperiksa sebelum izin akun.'
