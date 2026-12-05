#!/usr/bin/env bash
# Consistent SosioLab-only backup and scratch restore while private web stays online.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
[[ "$(readlink -f /opt/sosiolab/current)" == /opt/sosiolab/releases/20261024-threads-publishing-preparation ]]
out="$stage/threads-pilot-backup-20261024-1400"
if [[ -e "$out" || -L "$out" ]];then echo 'Path backup sudah ada. Periksa hasil sebelum mengulang.';exit 1;fi
systemctl is-active --quiet sosiolab-web
systemctl is-active --quiet sosiolab-postgres
[[ -x /opt/sosiolab/backup-tools/age/age ]]
[[ -f /etc/sosiolab/backup-recipients/data.txt && -f /etc/sosiolab/backup-recipients/vault.txt ]]
private="$(mktemp -d /root/sosiolab-threads-pilot-backup.XXXXXXXX)"
log="$private/validation-private.txt"
trap 'echo "Backup belum terverifikasi; jangan kirim log privat. Tidak ada perubahan publisher."' ERR
exec 9>/var/lib/sosiolab/private/threads-pilot-backup.lock
flock -n 9
cd /opt/sosiolab/current
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - > "$private/summary.json" 2> "$log" <<'JS'
import {basename} from 'node:path';
import {createPool} from './packages/database/index.ts';
import {createLocalBackup,verifyLocalRestore} from './scripts/backup.ts';
import {runtimeConfig,runtimeServices,productionAuthGate} from './apps/web/server/runtime-config.ts';
const pool=createPool();
try{
 const configuration=runtimeConfig();if(configuration.threadsPublishingEnabled)throw new Error('publishing_must_stay_off');const {vault,threadsOAuth}=await runtimeServices(configuration);await productionAuthGate(pool,vault);
 const target=(await pool.query("SELECT * FROM provider_connections WHERE NOT is_mock AND state='connected' AND provider_account_id='29205364892481524'")).rows;
 if(target.length!==1||!threadsOAuth||!vault)throw new Error('connection_gate');
 const row=target[0],plain=vault.open({workspaceId:row.workspace_id,brandId:row.brand_id,connectionId:row.id,purpose:'threads_access_token'},row.token_ciphertext);
 const status=threadsOAuth.gateway.refreshStatus?.(row.provider_account_id,plain,new Date());
 if(!status||!['ready','too_soon'].includes(status.reason))throw new Error('provenance_gate');
 const root=process.env.SOSIOLAB_BACKUP_ROOT,manifest=await createLocalBackup(pool,process.env.DATABASE_URL,process.env.PG_BIN,root,process.env.SOSIOLAB_MEDIA_ROOT);
 const restore=new URL(process.env.DATABASE_URL);restore.pathname='/sosiolab_restore_check';
 const checked=await verifyLocalRestore(restore.toString(),process.env.PG_BIN,root,'/var/lib/sosiolab/restore-check/media');
 await productionAuthGate(pool,vault);
 const counts=(await pool.query('SELECT (SELECT count(*) FROM users)::int AS owners,(SELECT count(*) FROM owner_mfa)::int AS factors,(SELECT count(*) FROM brands)::int AS brands,(SELECT count(*) FROM provider_connections WHERE NOT is_mock)::int AS real_connections')).rows[0];
 console.log(JSON.stringify({manifest:basename(manifest),restore_tables:checked.tables,restore_assets:checked.assets,...counts,main_mfa_after_restore:'valid',target_provenance_ready:true,publishing_paused:true,created_at:new Date().toISOString()}));
}catch{console.error('Backup/restore SosioLab belum lulus. Detail privat tidak dicetak.');process.exitCode=1;}finally{await pool.end();}
JS
base="$(python3 - "$private/summary.json" <<'PY'
import json,re,sys
r=json.load(open(sys.argv[1]));m=r['manifest']
assert re.fullmatch(r'sosiolab-[\dT-]+\.manifest\.json',m)
assert r['owners']==1 and r['factors']==1 and r['real_connections']>=1 and r['restore_tables']==35 and r['target_provenance_ready'] is True
print(m.removesuffix('.manifest.json'))
PY
)"
age=/opt/sosiolab/backup-tools/age/age
tar -cf - -C /var/lib/sosiolab/backups -- "$base.dump" "$base.manifest.json" "$base.media" | "$age" -R /etc/sosiolab/backup-recipients/data.txt -o "$private/sosiolab-data-20261024.tar.age" 2>> "$log"
tar -cf - -C /etc/sosiolab -- sosiolab.env keys/provider-keyring.json keys/threads-app-secret | "$age" -R /etc/sosiolab/backup-recipients/vault.txt -o "$private/sosiolab-vault-20261024.tar.age" 2>> "$log"
python3 - "$private" "$out" <<'PY'
import hashlib,json,os,pathlib,pwd,sys
p,out=map(pathlib.Path,sys.argv[1:]);out.mkdir(mode=0o700);owner=pwd.getpwnam('moni')
r=json.loads((p/'summary.json').read_text());r['encrypted_files']={}
for name in ['sosiolab-data-20261024.tar.age','sosiolab-vault-20261024.tar.age']:
    data=(p/name).read_bytes();r['encrypted_files'][name]=hashlib.sha256(data).hexdigest()
    fd=os.open(out/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as f:f.write(data);os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
r.update({'offsite_copy_verified':False,'old_publisher_changed_by_backup':False,'web_restarted':False,'schema_changed':False})
authority=pathlib.Path('/opt/sosiolab/pilot/20261024-1400/backup-report.json')
assert authority.parent.stat().st_uid==0 and not authority.parent.is_symlink()
fence=json.loads((authority.parent/'fence.json').read_text());assert fence['fenced'] and fence['acknowledged'] and fence['unresolved']==0
r['legacy_fenced_before_backup']=True
fd=os.open(authority,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2)
fd=os.open(out/'backup-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2);os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
os.chown(out,owner.pw_uid,owner.pw_gid)
PY
echo 'Backup terbaru dan restore scratch terverifikasi. Dua arsip terenkripsi siap disalin ke PC. Web/publisher tidak diubah.'
