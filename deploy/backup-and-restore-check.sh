#!/usr/bin/env bash
# Dedicated SosioLab backup only. Does not start web, change nginx or enable publishing.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]] || exit 1
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]]
[[ -f "$stage/install-report.json" && ! -e "$stage/backup-report.json" ]]
systemctl is-active --quiet sosiolab-postgres
if systemctl is-active --quiet sosiolab-web; then echo 'Unexpected active web; review required.'; exit 1; fi
private_log="$(mktemp /root/sosiolab-backup.XXXXXXXX)"
echo 'Memeriksa owner/MFA dan backup pada database SosioLab saja.'
python3 - "$stage" "${1:-}" "${2:-}" <<'PY'
import hashlib,pathlib,re,sys
s=pathlib.Path(sys.argv[1])
for kind,digest in zip(['data','vault'],sys.argv[2:]):
    assert re.fullmatch('[a-f0-9]{64}',digest)
    p=s/(kind+'-recipient.txt')
    assert not p.is_symlink() and hashlib.sha256(p.read_bytes()).hexdigest()==digest
p=s/'age-backup-tools/age.tar.gz'
assert hashlib.sha256(p.read_bytes()).hexdigest()=='cbe24006683f8eb669266162894b9a522a1af52f2665fbc63a4bb032ed26ac10'
PY
install -d -o root -g root -m 0755 /opt/sosiolab/backup-tools /etc/sosiolab/backup-recipients
# Extract the verified archive into root-owned storage before executing its binary.
tar -xzf "$stage/age-backup-tools/age.tar.gz" -C /opt/sosiolab/backup-tools
chown -R root:root /opt/sosiolab/backup-tools
chmod -R u=rwX,go=rX /opt/sosiolab/backup-tools
install -o root -g root -m 0644 "$stage/data-recipient.txt" /etc/sosiolab/backup-recipients/data.txt
install -o root -g root -m 0644 "$stage/vault-recipient.txt" /etc/sosiolab/backup-recipients/vault.txt
python3 <<'PY'
import pathlib
p=pathlib.Path('/etc/sosiolab/pg_hba.conf');s=p.read_text()
line='host sosiolab_restore_check sosiolab_app 127.0.0.1/32 scram-sha-256\n'
if line not in s:
    assert 'host all all 0.0.0.0/0 reject' in s
    p.write_text(s.replace('host all all 0.0.0.0/0 reject',line+'host all all 0.0.0.0/0 reject',1))
PY
systemctl reload sosiolab-postgres
python3 <<'PY'
import subprocess
args=['runuser','-u','sosiolabpg','--','/opt/sosiolab/postgresql/16.15/bin/psql','-X','-v','ON_ERROR_STOP=1','-h','/run/sosiolab-postgres','-p','55439','-d','postgres','-At']
r=subprocess.run(args,input="SELECT count(*) FROM pg_database WHERE datname='sosiolab_restore_check';",text=True,capture_output=True)
assert r.returncode==0
if r.stdout.strip()=='0':
    r=subprocess.run(args,input='CREATE DATABASE sosiolab_restore_check OWNER sosiolab_app; REVOKE ALL ON DATABASE sosiolab_restore_check FROM PUBLIC;',text=True,capture_output=True)
    assert r.returncode==0
PY
install -d -o sosiolab -g sosiolab -m 0700 /var/lib/sosiolab/restore-check
cd /opt/sosiolab/current
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - > "$stage/backup-summary.pending" <<'JS'
import {basename} from 'node:path';
import {createPool} from './packages/database/index.ts';
import {createLocalBackup,verifyLocalRestore} from './scripts/backup.ts';
import {productionAuthGate} from './apps/web/server/runtime-config.ts';
import {loadProviderVault} from './packages/security/token-vault.ts';
const pool=createPool();
try{
 const vault=await loadProviderVault(process.env.SOSIOLAB_PROVIDER_KEYRING_FILE);await productionAuthGate(pool,vault);
 const root=process.env.SOSIOLAB_BACKUP_ROOT,manifest=await createLocalBackup(pool,process.env.DATABASE_URL,process.env.PG_BIN,root,process.env.SOSIOLAB_MEDIA_ROOT);
 const restore=new URL(process.env.DATABASE_URL);restore.pathname='/sosiolab_restore_check';
 const result=await verifyLocalRestore(restore.toString(),process.env.PG_BIN,root,'/var/lib/sosiolab/restore-check/media');
 await productionAuthGate(pool,vault);
 const counts=(await pool.query('SELECT (SELECT count(*) FROM users)::int AS owners,(SELECT count(*) FROM owner_mfa)::int AS factors,(SELECT count(*) FROM brands)::int AS brands,(SELECT count(*) FROM provider_connections WHERE NOT is_mock)::int AS real_connections')).rows[0];
 console.log(JSON.stringify({manifest:basename(manifest),restore_tables:result.tables,restore_assets:result.assets,...counts,main_mfa_after_restore:'valid',publishing_paused:true}));
}catch{console.error('Backup/restore gate belum lulus; detail privat tidak dicetak.');process.exitCode=1;}finally{await pool.end();}
JS
summary="$stage/backup-summary.pending"
base="$(python3 - "$summary" <<'PY'
import json,re,sys
r=json.load(open(sys.argv[1]));m=r['manifest']
assert re.fullmatch(r'sosiolab-[\dT-]+\.manifest\.json',m)
assert r['owners']==1 and r['factors']==1 and r['real_connections']==0 and r['restore_tables']==31
print(m.removesuffix('.manifest.json'))
PY
)"
age=/opt/sosiolab/backup-tools/age/age
data="$stage/sosiolab-data-20261024.tar.age"
vault="$stage/sosiolab-vault-20261024.tar.age"
[[ ! -e "$data" && ! -e "$vault" ]]
tar -cf - -C /var/lib/sosiolab/backups -- "$base.dump" "$base.manifest.json" "$base.media" | "$age" -R /etc/sosiolab/backup-recipients/data.txt -o "$data" 2>> "$private_log"
tar -cf - -C /etc/sosiolab -- sosiolab.env keys/provider-keyring.json | "$age" -R /etc/sosiolab/backup-recipients/vault.txt -o "$vault" 2>> "$private_log"
chown moni:moni "$data" "$vault"
chmod 0600 "$data" "$vault"
python3 - "$stage" <<'PY'
import hashlib,json,os,pathlib,pwd,sys
s=pathlib.Path(sys.argv[1]);r=json.loads((s/'backup-summary.pending').read_text())
r['encrypted_files']={n:hashlib.sha256((s/n).read_bytes()).hexdigest() for n in ['sosiolab-data-20261024.tar.age','sosiolab-vault-20261024.tar.age']}
r['offsite_copy_verified']=False
fd=os.open(s/'backup-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);a=pwd.getpwnam('moni');os.fchown(f.fileno(),a.pw_uid,a.pw_gid)
(s/'backup-summary.pending').unlink()
PY
echo 'Backup31tabel dan restore scratch lulus. DB/media serta vault terenkripsi terpisah; menunggu salinan offsite PC.'
