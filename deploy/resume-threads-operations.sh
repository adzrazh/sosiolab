#!/usr/bin/env bash
# Resume only the known partial F4H install. No migrations, OAuth or secret setup.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
patches="$stage/operations-recovery-patches.json"
[[ -f "$patches" && ! -L "$patches" && "$(sha256sum "$patches" | cut -d' ' -f1)" == "$2" ]]
old=/opt/sosiolab/releases/20261024-threads-publishing-preparation
new=/opt/sosiolab/releases/20261024-threads-operations
[[ "$(readlink -f /opt/sosiolab/current)" == "$old" && -d "$new" && ! -L "$new" ]]
[[ ! -e "$stage/threads-operations-report.json" ]]
private="$(mktemp -d /root/sosiolab-operations-recovery.XXXXXXXX)"
log="$private/private-errors.txt"
switched=false
step=preflight
rollback(){
 trap - ERR HUP INT TERM
 set +e
 systemctl disable --now sosiolab-threads-maintenance.timer sosiolab-operations-check.timer sosiolab-operations-backup.timer >> "$log" 2>&1
 if [[ "$switched" == true ]];then
  systemctl stop sosiolab-threads-worker >> "$log" 2>&1
  systemctl disable sosiolab-threads-worker >> "$log" 2>&1
  ln -s "$old" /opt/sosiolab/current.operations-recovery-rollback
  mv -Tf /opt/sosiolab/current.operations-recovery-rollback /opt/sosiolab/current
  systemctl restart sosiolab-web >> "$log" 2>&1
  systemctl start sosiolab-threads-worker >> "$log" 2>&1
 fi
 python3 - "$stage" "$step" <<'PY'
import json,os,pathlib,pwd,sys
s=pathlib.Path(sys.argv[1]);assert sys.argv[2] in ['preflight','switch','fence','backup','maintenance','postflight']
f=s/'threads-operations-recovery-status.json';assert not f.is_symlink()
f.write_text(json.dumps({'completed':False,'failed_step':sys.argv[2],'rolled_back':True}));f.chmod(0o600);u=pwd.getpwnam('moni');os.chown(f,u.pw_uid,u.pw_gid)
PY
 echo "Pemulihan belum selesai pada tahap $step. Release dipulihkan; akun tetap dijeda. Detail privat tidak dicetak."
 exit 1
}
trap rollback ERR HUP INT TERM
python3 - "$stage" "$new" "$private" "$2" <<'PY'
import hashlib,json,pathlib,re,stat,subprocess,sys,tarfile
s,n,p=map(pathlib.Path,sys.argv[1:4]);manifest_hash=sys.argv[4]
raw=(s/'operations-recovery-patches.json').read_bytes();assert hashlib.sha256(raw).hexdigest()==manifest_hash
patches=json.loads(raw);expected={'deploy/check-operations.sh':'check-operations-recovery.sh','deploy/backup-operations.sh':'backup-operations-recovery.sh','deploy/sosiolab-operations-backup.service':'sosiolab-operations-backup-recovery.service','scripts/operations-backup.ts':'operations-backup-recovery.ts','apps/worker/threads-maintenance-index.ts':'threads-maintenance-index-recovery.ts','scripts/backup-proof.mjs':'backup-proof-recovery.mjs'}
assert set(patches)==set(expected)
for name,entry in patches.items():
 assert entry['staged_name']==expected[name]
 f=s/entry['staged_name'];assert f.is_file() and not f.is_symlink();data=f.read_bytes();assert hashlib.sha256(data).hexdigest()==entry['sha256']
 dest=p/'patch'/name;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data);dest.chmod(0o644)
(p/'patch-manifest.json').write_bytes(raw)
archive=s/'threads-operations-20261024.tar.gz';assert not archive.is_symlink() and hashlib.sha256(archive.read_bytes()).hexdigest()=='059e904ca9ca471b631d8d02af4cfe6ada41edb8c915388583d24b5da3372ca6'
with tarfile.open(archive,'r:gz') as t:m=json.load(t.extractfile('threads-operations-manifest.json'))
assert n.stat().st_uid==0 and not n.stat().st_mode&0o022
for name,digest in m['new_hashes'].items():
 f=n/name;assert f.is_file() and not f.is_symlink() and f.resolve().is_relative_to(n) and f.stat().st_uid==0 and not f.stat().st_mode&0o022
 actual=hashlib.sha256(f.read_bytes()).hexdigest();assert actual==digest or name in patches and actual==patches[name]['sha256'] or name=='deploy/check-operations.sh' and actual=='8816846e6afd4071abec375efb55a482afee3e3caf69f0c32f0611db5ad1ed43' or name=='deploy/backup-operations.sh' and actual=='d517db1d575e902f8957652e15ef5543ffb7f9113fed1d21664a4a90d6781393'
for name in patches.keys()-m['new_hashes'].keys():
 f=n/name;assert not f.is_symlink()
 if f.exists():assert f.is_file() and f.stat().st_uid==0 and not f.stat().st_mode&0o022 and hashlib.sha256(f.read_bytes()).hexdigest()==patches[name]['sha256']
for name,digest in m['base_hashes'].items():
 if name in m['new_hashes'] or digest is None:continue
 f=n/name;assert not f.is_symlink() and hashlib.sha256(f.read_bytes()).hexdigest()==digest
for kind in ['threads-maintenance','operations-check','operations-backup']:
 for ext in ['service','timer']:
  name='sosiolab-'+kind+'.'+ext;f=pathlib.Path('/etc/systemd/system')/name
  assert f.is_file() and not f.is_symlink() and f.stat().st_uid==0 and f.read_bytes()==(n/'deploy'/name).read_bytes()
secret=pathlib.Path('/etc/sosiolab/keys/operation-notification.json');st=secret.lstat();assert stat.S_ISREG(st.st_mode) and st.st_mode&0o077==0 and 0<st.st_size<=4096
audit=json.loads((s/'root-audit-report.json').read_text())
for f in audit['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
pids={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in ['nginx','pm2-moni','sosiolab-postgres']}
assert all(v.isdigit() and int(v)>0 for v in pids.values());(p/'protected-pids.json').write_text(json.dumps(pids))
# Resolve the complete relative-import closure against the effective patched release.
queue=[pathlib.Path(name) for name in ['apps/web/server/index.ts','apps/worker/threads-index.ts','apps/worker/threads-maintenance-index.ts','scripts/operations-backup.ts','scripts/operations-receipt.ts','scripts/operation-notification-setup.ts','scripts/operations-clearance.ts']];seen=set()
while queue:
 name=queue.pop()
 if name in seen:continue
 seen.add(name);source=(p/'patch'/name) if str(name) in patches else n/name
 assert source.is_file(),str(name)
 for ref in re.findall(r"(?:from\s*|import\s*\(|import\s*)['\"](\.[^'\"]+)['\"]",source.read_text()):
  candidate=(n/name.parent/ref).resolve();assert candidate.is_relative_to(n)
  options=[candidate.relative_to(n)]
  if candidate.suffix=='.js':options.extend([candidate.with_suffix('.ts').relative_to(n),candidate.with_suffix('.tsx').relative_to(n)])
  dependency=next((q for q in options if str(q) in patches or (n/q).is_file()),None);assert dependency is not None,str(candidate.relative_to(n));queue.append(dependency)
PY
cd "$new"
node=/opt/sosiolab/runtime/bin/node
runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - > "$private/before.json" 2>> "$log" <<'JS'
import {createPool} from './packages/database/index.ts';import {runtimeConfig,runtimeServices,productionAuthGate} from './apps/web/server/runtime-config.ts';import {readFile} from 'node:fs/promises';import {createHash} from 'node:crypto';
const pool=createPool();try{
 const {vault}=await runtimeServices(runtimeConfig());await productionAuthGate(pool,vault);
 const migration='011_threads_operations.sql',row=(await pool.query('SELECT checksum FROM schema_migrations WHERE name=$1',[migration])).rows[0];
 if(row?.checksum!==createHash('sha256').update(await readFile('packages/database/migrations/'+migration)).digest('hex'))throw new Error('migration_mismatch');
 if((await pool.query("SELECT 1 FROM deliveries WHERE NOT is_mock AND status IN ('scheduled','preparing','retry_wait','publishing','needs_review') UNION ALL SELECT 1 FROM threads_operating_permits WHERE revoked_at IS NULL")).rowCount)throw new Error('unexpected_live_work');
 const counts=(await pool.query("SELECT (SELECT count(*) FROM deliveries WHERE NOT is_mock AND status='published')::int AS published_deliveries,(SELECT count(*) FROM publish_attempts WHERE NOT is_mock)::int AS publish_attempts")).rows[0];console.log(JSON.stringify(counts));
}finally{await pool.end();}
JS
python3 - "$private" "$new" <<'PY'
import hashlib,json,pathlib,sys
p,n=map(pathlib.Path,sys.argv[1:]);patches=json.loads((p/'patch-manifest.json').read_text())
for name,entry in patches.items():
 f=n/name;assert not f.is_symlink() and f.resolve().is_relative_to(n)
 data=(p/'patch'/name).read_bytes();assert hashlib.sha256(data).hexdigest()==entry['sha256'];f.write_bytes(data);f.chmod(0o644)
unit='sosiolab-operations-backup.service';f=pathlib.Path('/etc/systemd/system')/unit;assert not f.is_symlink();f.write_bytes((n/'deploy'/unit).read_bytes());f.chmod(0o644)
PY
[[ ! -e /opt/sosiolab/current.operations-recovery-next && ! -L /opt/sosiolab/current.operations-recovery-next ]]
step=switch
ln -s "$new" /opt/sosiolab/current.operations-recovery-next
switched=true
mv -Tf /opt/sosiolab/current.operations-recovery-next /opt/sosiolab/current
systemctl daemon-reload
systemctl restart sosiolab-web sosiolab-threads-worker >> "$log" 2>&1
systemctl enable sosiolab-threads-worker >> "$log" 2>&1
step=fence
systemctl start sosiolab-operations-check.service >> "$log" 2>&1
step=backup
systemctl start sosiolab-operations-backup.service >> "$log" 2>&1
step=maintenance
systemctl start sosiolab-threads-maintenance.service >> "$log" 2>&1
systemctl enable --now sosiolab-operations-check.timer sosiolab-operations-backup.timer sosiolab-threads-maintenance.timer >> "$log" 2>&1
step=postflight
runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - > "$private/after.json" 2>> "$log" <<'JS'
import {createPool} from './packages/database/index.ts';import {runtimeConfig,runtimeServices,productionAuthGate} from './apps/web/server/runtime-config.ts';
const pool=createPool();try{
 const {vault}=await runtimeServices(runtimeConfig());await productionAuthGate(pool,vault);
 const counts=(await pool.query("SELECT (SELECT count(*) FROM deliveries WHERE NOT is_mock AND status='published')::int AS published_deliveries,(SELECT count(*) FROM publish_attempts WHERE NOT is_mock)::int AS publish_attempts,(SELECT count(*) FROM threads_operating_permits WHERE revoked_at IS NULL)::int AS active_permits")).rows[0];
 if(counts.active_permits!==0)throw new Error('unexpected_permit');console.log(JSON.stringify({accounts_remain_paused:true,main_mfa_valid:true,...counts}));
}finally{await pool.end();}
JS
python3 - "$stage" "$private" "$2" <<'PY'
import hashlib,json,os,pathlib,pwd,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:3]);manifest_hash=sys.argv[3]
for unit,pid in json.loads((p/'protected-pids.json').read_text()).items():assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',unit],text=True).strip()==pid
audit=json.loads((s/'root-audit-report.json').read_text())
for f in audit['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
assert subprocess.check_output(['curl','--silent','--output','/dev/null','--write-out','%{http_code}','--max-time','10','-H','Host: sosial.botmoni.com','http://127.0.0.1:4310/health'],text=True)=='200'
b=json.loads(pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json').read_text());before=json.loads((p/'before.json').read_text());after=json.loads((p/'after.json').read_text())
assert b['restore_tables']==39 and b['connected_accounts']>=2 and b['main_mfa_after_restore']=='valid'
assert after['accounts_remain_paused'] and after['main_mfa_valid'] and after['active_permits']==0
assert all(before[k]==after[k]==b[k] for k in ['published_deliveries','publish_attempts'])
r={'installed':True,'release':'/opt/sosiolab/releases/20261024-threads-operations','migration':'011_threads_operations.sql','restore_tables':39,'accounts_remain_paused':True,'worker_enabled_at_boot':True,'maintenance_timer':True,'backup_timer':True,'protected_pids_unchanged':True,'nginx_hashes_match':True,'offsite_copy_verified':False,'no_new_publication':True,'recovered':True,'recovery_manifest_sha256':manifest_hash}
f=s/'threads-operations-report.json';fd=os.open(f,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as out:json.dump(r,out,indent=2);u=pwd.getpwnam('moni');os.fchown(out.fileno(),u.pw_uid,u.pw_gid)
status=s/'threads-operations-recovery-status.json';assert not status.is_symlink();status.write_text(json.dumps({'completed':True,'rolled_back':False}));status.chmod(0o600);os.chown(status,u.pw_uid,u.pw_gid)
PY
trap - ERR HUP INT TERM
echo 'Pemulihan operasi Threads selesai. Backup/restore39 dan maintenance aktif; akun tetap dijeda. Token Telegram tidak diminta ulang.'
