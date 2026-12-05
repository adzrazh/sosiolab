#!/usr/bin/env bash
# Read-only official GET probe. Does not install/restart services or mutate either publisher.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ && "${3:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
source="$stage/threads-readiness-20261024"
[[ -f "$source/threads-readiness.ts" && ! -L "$source/threads-readiness.ts" && "$(sha256sum "$source/threads-readiness.ts" | cut -d' ' -f1)" == "$2" ]]
[[ -f "$source/threads.ts" && ! -L "$source/threads.ts" && "$(sha256sum "$source/threads.ts" | cut -d' ' -f1)" == "$3" ]]
[[ "$(readlink -f /opt/sosiolab/current)" == /opt/sosiolab/releases/20261024-threads-publishing-preparation ]]
[[ "$(sha256sum /opt/sosiolab/current/packages/providers/threads.ts | cut -d' ' -f1)" == "$3" ]]
[[ ! -e "$stage/threads-readiness-report.json" && ! -L "$stage/threads-readiness-report.json" ]]
[[ ! -e /etc/systemd/system/sosiolab-threads-worker.service ]]
if systemctl is-active --quiet sosiolab-threads-worker;then exit 1;fi
systemctl is-active --quiet sosiolab-web
private="$(mktemp -d /var/lib/sosiolab/private/threads-readiness.XXXXXXXX)"
chmod 0755 "$private"
install -m 0644 "$source/threads-readiness.ts" "$private/threads-readiness.ts"
install -m 0644 "$source/threads.ts" "$private/threads.ts"
trap 'echo "Pemeriksaan belum selesai; jangan kirim log privat. Tidak ada publisher yang diubah."' ERR
python3 - "$stage" "$private" <<'PY'
import hashlib,json,pathlib,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:]);assert json.loads((s/'threads-publishing-backup-20261024/offsite-verified.json').read_text())['offsite_copy_verified'] is True
for f in json.loads((s/'root-audit-report.json').read_text())['nginx_configs']:
 if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
pids={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in ['nginx','pm2-moni','sosiolab-postgres','sosiolab-web']}
assert all(v.isdigit() and int(v)>0 for v in pids.values());(p/'pids.json').write_text(json.dumps(pids))
PY
cd /opt/sosiolab/current
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - "$private" > "$private/result.json" 2> "$private/validation-private.txt" <<'JS'
import {pathToFileURL} from 'node:url';
import {createPool} from './packages/database/index.ts';
import {runtimeConfig,productionAuthGate} from './apps/web/server/runtime-config.ts';
import {loadProviderVault} from './packages/security/token-vault.ts';
import {readThreadsCredential} from './packages/providers/threads-credentials.ts';
const runtime=runtimeConfig();
if(!runtime.production||!runtime.threads||runtime.threadsPublishingEnabled)throw new Error('probe_configuration_gate');
const connection=new URL(process.env.DATABASE_URL);connection.searchParams.set('options','-c default_transaction_read_only=on');
const pool=createPool(connection.toString());
try{
 const vault=await loadProviderVault(runtime.keyringFile);await productionAuthGate(pool,vault);
 if((await pool.query("SELECT current_setting('default_transaction_read_only') AS value")).rows[0].value!=='on')throw new Error('probe_read_only_gate');
 const readTarget=async()=>(await pool.query("SELECT c.* FROM provider_connections c JOIN social_accounts a ON a.workspace_id=c.workspace_id AND a.brand_id=c.brand_id AND a.id=c.account_id WHERE c.brand_id='34cd1c80-ae2a-482f-9a57-a6eeb40c410d' AND c.provider_account_id='29205364892481524' AND a.provider_account_id=c.provider_account_id AND c.state='connected' AND NOT c.is_mock AND NOT a.is_mock AND a.publishing_paused AND c.token_expires_at>clock_timestamp() AND c.granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[]")).rows;
 const rows=await readTarget();if(rows.length!==1||!vault)throw new Error('probe_target_gate');const row=rows[0];
 if((await pool.query('SELECT 1 FROM live_activation_evidence WHERE revoked_at IS NULL')).rowCount)throw new Error('probe_activation_gate');
 const credential=readThreadsCredential(vault.open({workspaceId:row.workspace_id,brandId:row.brand_id,connectionId:row.id,purpose:'threads_access_token'},row.token_ciphertext),runtime.threads.clientId,row.provider_account_id,new Date());
 if(!credential||credential.expiresAt<=Date.now()+15000)throw new Error('probe_credential_gate');
 const {probeThreadsReadiness}=await import(pathToFileURL(process.argv[2]+'/threads-readiness.ts').href);
 const report=await probeThreadsReadiness(fetch,{userId:row.provider_account_id,appId:runtime.threads.clientId,accessToken:credential.accessToken});
 const after=await readTarget();if(after.length!==1||after[0].id!==row.id||after[0].version!==row.version||after[0].token_ciphertext!==row.token_ciphertext)throw new Error('probe_connection_changed');
 await productionAuthGate(pool,vault);
 console.log(JSON.stringify({...report,database_read_only:true,connection_unchanged:true,publishing_paused:true,runtime_enabled:false,worker_installed:false,old_publisher_changed:false}));
}catch{console.error('Pemeriksaan belum lulus; token/response/detail privat tidak dicetak.');process.exitCode=1;}finally{await pool.end();}
JS
python3 - "$stage" "$private" <<'PY'
import json,os,pathlib,pwd,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:])
for u,pid in json.loads((p/'pids.json').read_text()).items():assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip()==pid
r=json.loads((p/'result.json').read_text());assert r['read_only'] is True and r['public_effect_requests']==0 and r['publishing_paused'] is True
r['protected_pids_unchanged']=True
fd=os.open(s/'threads-readiness-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2);owner=pwd.getpwnam('moni');os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
trap - ERR
echo 'Pemeriksaan GET selesai dan report aman tersedia. Tidak ada create/publish/refresh/restart/perubahan publisher.'
