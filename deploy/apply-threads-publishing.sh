#!/usr/bin/env bash
# Install local-tested preparation UI/worker code only. The worker stays uninstalled and disabled.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ && "${3:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
archive="$stage/threads-publishing-20261024.tar.gz"
[[ -f "$archive" && ! -L "$archive" && "$(sha256sum "$archive" | cut -d' ' -f1)" == "$2" ]]
[[ -f "$stage/backup-threads-publishing.sh" && ! -L "$stage/backup-threads-publishing.sh" && "$(sha256sum "$stage/backup-threads-publishing.sh" | cut -d' ' -f1)" == "$3" ]]
[[ ! -e "$stage/threads-publishing-report.json" && ! -e "$stage/threads-publishing-backup-20261024" ]]
old=/opt/sosiolab/releases/20261024-threads-maintenance
new=/opt/sosiolab/releases/20261024-threads-publishing-preparation
[[ "$(readlink -f /opt/sosiolab/current)" == "$old" && ! -e "$new" && ! -L "$new" ]]
[[ ! -e /etc/systemd/system/sosiolab-threads-worker.service ]]
if systemctl is-active --quiet sosiolab-threads-worker;then exit 1;fi
systemctl is-active --quiet sosiolab-web
systemctl is-active --quiet sosiolab-postgres
private="$(mktemp -d /root/sosiolab-threads-publishing.XXXXXXXX)"
log="$private/validation-private.txt"
switched=false
rollback(){
 trap - ERR HUP INT TERM
 set +e
 if [[ "$switched" == true ]];then
  ln -s "$old" /opt/sosiolab/current.rollback
  mv -Tf /opt/sosiolab/current.rollback /opt/sosiolab/current
  systemctl restart sosiolab-web >> "$log" 2>&1
 fi
 echo 'Pembaruan belum selesai; release lama dipertahankan/dipulihkan. Schema additive tidak dihapus. Jangan kirim log privat.'
 exit 1
}
trap rollback ERR HUP INT TERM
python3 - "$stage" "$archive" "$private" <<'PY'
import hashlib,json,pathlib,re,subprocess,sys,tarfile
s,archive,p=map(pathlib.Path,sys.argv[1:]);old=pathlib.Path('/opt/sosiolab/releases/20261024-threads-maintenance')
audit=json.loads((s/'root-audit-report.json').read_text())
for f in audit['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
assert json.loads((s/'onboarded-backup-20261024/offsite-verified.json').read_text())['offsite_copy_verified'] is True
units=['nginx','pm2-moni','sosiolab-postgres']
pids={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in units}
assert all(v.isdigit() and int(v)>0 for v in pids.values())
(p/'protected-pids.json').write_text(json.dumps(pids))
with tarfile.open(archive,'r:gz') as t:
 members=t.getmembers();names=[m.name for m in members]
 assert len(names)==len(set(names)) and 'threads-publishing-manifest.json' in names
 assert all(m.isfile() and 0<=m.size<=5*1024*1024 for m in members) and sum(m.size for m in members)<15*1024*1024
 manifest=json.load(t.extractfile('threads-publishing-manifest.json'))
 assert manifest['base_release']==str(old) and manifest['new_release']=='/opt/sosiolab/releases/20261024-threads-publishing-preparation'
 expected=set(manifest['new_hashes']);assert expected==set(names)-{'threads-publishing-manifest.json'}
 allowed={'package.json','scripts/backup.ts','deploy/sosiolab-threads-worker.service','packages/database/migrations/010_threads_worker_gates.sql'}
 assert all(n in allowed or re.fullmatch(r'(?:apps/(?:web/(?:client|server)|worker)|packages/domain)/[a-zA-Z0-9_-]+\.(?:ts|tsx|css)',n) or n=='dist/client/index.html' or re.fullmatch(r'dist/client/assets/index-[A-Za-z0-9_-]+\.(js|css)',n) for n in expected)
 assert {'apps/worker/threads.ts','apps/worker/threads-index.ts','apps/web/server/threads-publishing-routes.ts','packages/domain/scheduler.ts','scripts/backup.ts','packages/database/migrations/010_threads_worker_gates.sql','dist/client/index.html'}.issubset(expected)
 assert expected-set(n for n in expected if n.startswith('dist/client/assets/'))<=set(manifest['base_hashes'])
 for n,digest in manifest['base_hashes'].items():
  assert not n.startswith('/') and '..' not in pathlib.PurePosixPath(n).parts
  f=old/n
  if digest is None:assert not f.exists() and not f.is_symlink()
  else:assert f.is_file() and not f.is_symlink() and hashlib.sha256(f.read_bytes()).hexdigest()==digest
 for n in expected:
  data=t.extractfile(n).read();assert hashlib.sha256(data).hexdigest()==manifest['new_hashes'][n]
  dest=p/'patch'/n;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data);dest.chmod(0o644)
 (p/'manifest.json').write_text(json.dumps(manifest))
PY
cd "$old"
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - > "$private/pre-migration.json" 2>> "$log" <<'JS'
import {createPool} from './packages/database/index.ts';
import {runtimeConfig,runtimeServices,productionAuthGate} from './apps/web/server/runtime-config.ts';
import {createLocalBackup} from './scripts/backup.ts';
const pool=createPool();
try{
 if(process.env.SOSIOLAB_THREADS_PUBLISHING_ENABLED!==undefined&&process.env.SOSIOLAB_THREADS_PUBLISHING_ENABLED!=='false')throw new Error('publishing_must_stay_off');
 const {vault}=await runtimeServices(runtimeConfig());await productionAuthGate(pool,vault);
 if((await pool.query("SELECT 1 FROM deliveries WHERE NOT is_mock")).rowCount)throw new Error('unexpected_live_history');
 const manifest=await createLocalBackup(pool,process.env.DATABASE_URL,process.env.PG_BIN,process.env.SOSIOLAB_BACKUP_ROOT,process.env.SOSIOLAB_MEDIA_ROOT);
 console.log(JSON.stringify({pre_migration_backup_created:true}));
}catch{console.error('Gate backup/pause belum lulus.');process.exitCode=1;}finally{await pool.end();}
JS
cp -a "$old" "$new"
python3 - "$private" "$new" <<'PY'
import hashlib,json,pathlib,sys
p,d=map(pathlib.Path,sys.argv[1:]);manifest=json.loads((p/'manifest.json').read_text())
assert d.resolve()==pathlib.Path('/opt/sosiolab/releases/20261024-threads-publishing-preparation')
for n,digest in manifest['new_hashes'].items():
 dest=d/n;assert not dest.is_symlink() and dest.resolve().is_relative_to(d)
 dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes((p/'patch'/n).read_bytes());dest.chmod(0o644)
 assert hashlib.sha256(dest.read_bytes()).hexdigest()==digest
PY
cd "$new"
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/db.ts migrate >> "$log" 2>&1
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/deploy-preflight.ts >> "$log" 2>&1
[[ ! -e /opt/sosiolab/current.next && ! -L /opt/sosiolab/current.next ]]
ln -s "$new" /opt/sosiolab/current.next
switched=true
mv -Tf /opt/sosiolab/current.next /opt/sosiolab/current
systemctl restart sosiolab-web >> "$log" 2>&1
ready=false
for _ in {1..30};do
 status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health || true)"
 if [[ "$status" == 200 ]];then ready=true;break;fi
 sleep 1
done
[[ "$ready" == true ]]
SUDO_USER=moni bash "$stage/backup-threads-publishing.sh" "$3" >> "$log" 2>&1
python3 - "$stage" "$private" <<'PY'
import hashlib,json,os,pathlib,pwd,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:]);audit=json.loads((s/'root-audit-report.json').read_text())
for f in audit['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
for unit,pid in json.loads((p/'protected-pids.json').read_text()).items():assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',unit],text=True).strip()==pid
assert not pathlib.Path('/etc/systemd/system/sosiolab-threads-worker.service').exists()
backup=json.loads((s/'threads-publishing-backup-20261024/backup-report.json').read_text());assert backup['restore_tables']==35 and backup['publishing_paused'] is True
r={'preparation_active':True,'release':'/opt/sosiolab/releases/20261024-threads-publishing-preparation','migration':'010_threads_worker_gates.sql','publishing_paused':True,'runtime_enabled':False,'worker_installed':False,'old_publisher_changed':False,'protected_pids_unchanged':True,'nginx_hashes_match':True,'restore_tables':35,'offsite_copy_verified':False}
fd=os.open(s/'threads-publishing-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2);owner=pwd.getpwnam('moni');os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
trap - ERR HUP INT TERM
echo 'Panel persiapan Threads aktif. Worker/penerbitan tetap mati; backup/restore 35 tabel lulus. BotMoni/Terbit tidak diubah.'
