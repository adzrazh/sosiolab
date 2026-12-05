#!/usr/bin/env bash
# Read-only verification of one published pilot. Never creates, refreshes, republishes or changes services.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ && "${3:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
source="$stage/threads-postproof-20261024/threads-publication-proof.ts"
[[ -f "$source" && ! -L "$source" && "$(sha256sum "$source" | cut -d' ' -f1)" == "$2" ]]
[[ "$(readlink -f /opt/sosiolab/current)" == /opt/sosiolab/releases/20261024-threads-publishing-preparation ]]
[[ "$(sha256sum /opt/sosiolab/current/packages/providers/threads.ts | cut -d' ' -f1)" == "$3" ]]
[[ ! -e "$stage/threads-postproof-report.json" && ! -L "$stage/threads-postproof-report.json" ]]
systemctl is-active --quiet sosiolab-web
private="$(mktemp -d /var/lib/sosiolab/private/threads-postproof.XXXXXXXX)"
chmod 0755 "$private"
install -m 0644 "$source" "$private/threads-publication-proof.ts"
install -m 0644 /opt/sosiolab/current/packages/providers/threads.ts "$private/threads.ts"
trap 'echo "Vérifikasi belum lulus. Jangan kirim log privat; tidak ada perubahan publisher atau posting."' ERR
python3 - "$stage" "$private" <<'PY'
import json,pathlib,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:]);a=json.loads((s/'threads-pilot-activation-report.json').read_text());assert a['activated'] and a['offsite_verified'] and a['legacy_fenced']
pids={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in ['nginx','pm2-moni','sosiolab-postgres','sosiolab-web','sosiolab-threads-worker']};assert all(v.isdigit() and int(v)>0 for v in pids.values());(p/'pids.json').write_text(json.dumps(pids))
f=subprocess.check_output(['runuser','-u','moni','--','python3','-B','/opt/sosiolab/pilot/20261024-1400/deploy/legacy-threads-fence.py','verify-ack'],text=True);r=json.loads(f);assert r['fenced'] and r['unresolved']==0 and r['published']==14
PY
cd /opt/sosiolab/current
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module - "$private" > "$private/result.json" 2> "$private/validation-private.txt" <<'JS'
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createPool} from './packages/database/index.ts';
import {runtimeConfig,productionAuthGate} from './apps/web/server/runtime-config.ts';
import {loadProviderVault} from './packages/security/token-vault.ts';
import {readThreadsCredential} from './packages/providers/threads-credentials.ts';
import {ThreadsClient} from './packages/providers/threads.ts';
const runtime=runtimeConfig();if(!runtime.production||!runtime.threads)throw new Error('configuration_gate');
const url=new URL(process.env.DATABASE_URL);url.searchParams.set('options','-c default_transaction_read_only=on');const pool=createPool(url.toString());
try{
 const vault=await loadProviderVault(runtime.keyringFile);await productionAuthGate(pool,vault);if(!vault||(await pool.query("SELECT current_setting('default_transaction_read_only') AS value")).rows[0].value!=='on')throw new Error('read_only_gate');
 const plan=JSON.parse(await readFile('/opt/sosiolab/pilot/20261024-1400/plan.json','utf8'));
 if(plan.delivery_id!=='c92df964-19a8-4231-98f0-1ea63a2570f4'||plan.provider_account_id!=='29205364892481524'||plan.snapshot_hash!=='41a0826bc61a3251ffedfeb2a699e71bda6533e343ee888f094f5d0be23e6903')throw new Error('plan_gate');
 const read=async()=>(await pool.query(`SELECT d.*,c.id AS connection_id,c.version AS connection_version,c.token_ciphertext,c.token_expires_at,c.state AS connection_state,c.granted_scopes,
 a.provider_account_id AS current_provider,a.binding_version AS current_binding,j.done,j.lease_until
 FROM deliveries d JOIN social_accounts a ON a.workspace_id=d.workspace_id AND a.brand_id=d.brand_id AND a.id=d.account_id
 JOIN provider_connections c ON c.workspace_id=d.workspace_id AND c.brand_id=d.brand_id AND c.account_id=d.account_id
 JOIN jobs j ON j.delivery_id=d.id WHERE d.id=$1 AND d.workspace_id=$2 AND d.brand_id=$3 AND NOT d.is_mock AND NOT c.is_mock AND NOT a.is_mock`,[plan.delivery_id,plan.workspace_id,plan.brand_id])).rows;
 const rows=await read();if(rows.length!==1)throw new Error('delivery_gate');const d=rows[0];
 if(d.status!=='published'||d.remote_id!=='17959513632251386'||d.approval_id!==plan.approval_id||d.account_id!==plan.account_id||d.snapshot_hash!==plan.snapshot_hash||d.provider_account_id!==plan.provider_account_id||d.current_provider!==plan.provider_account_id||d.binding_version!==plan.binding_version||d.current_binding!==plan.binding_version||!d.done||d.lease_until||d.connection_state!=='connected'||d.token_expires_at<=new Date()||!['threads_basic','threads_content_publish'].every(s=>d.granted_scopes.includes(s)))throw new Error('delivery_gate');
 const attempts=(await pool.query('SELECT remote_id,outcome,send_started_at,completed_at FROM publish_attempts WHERE delivery_id=$1',[d.id])).rows;
 if(attempts.length!==1||attempts[0].remote_id!==d.remote_id||attempts[0].outcome!=='published'||!attempts[0].completed_at)throw new Error('attempt_gate');
 const credential=readThreadsCredential(vault.open({workspaceId:d.workspace_id,brandId:d.brand_id,connectionId:d.connection_id,purpose:'threads_access_token'},d.token_ciphertext),runtime.threads.clientId,d.provider_account_id,new Date());if(!credential||credential.expiresAt<=Date.now()+15000)throw new Error('credential_gate');
 let requests=0;const client=new ThreadsClient(async(u,init)=>{if(init.method!=='GET'||u.origin!=='https://graph.threads.com'||u.pathname!=='/v1.0/'+d.remote_id||requests++)throw new Error('get_only_gate');return fetch(u,init);});
 const {verifyThreadsPublication}=await import(pathToFileURL(process.argv[2]+'/threads-publication-proof.ts').href);
 const proof=await verifyThreadsPublication(client,credential.accessToken,{postId:d.remote_id,userId:d.provider_account_id,username:'botmoniai',text:d.snapshot.variant.text,snapshotHash:d.snapshot_hash,scheduledAt:d.scheduled_at.toISOString(),sendStartedAt:attempts[0].send_started_at.toISOString(),completedAt:attempts[0].completed_at.toISOString(),observedPermalink:'https://www.threads.com/@botmoniai/post/De3i8KfiWFg'});
 const after=await read();if(after.length!==1||after[0].version!==d.version||after[0].connection_version!==d.connection_version||after[0].token_ciphertext!==d.token_ciphertext||after[0].remote_id!==d.remote_id)throw new Error('changed_during_probe');
 await productionAuthGate(pool,vault);
 console.log(JSON.stringify({...proof,delivery_id:d.id,scheduled_at:d.scheduled_at.toISOString(),send_started_at:attempts[0].send_started_at.toISOString(),completed_at:attempts[0].completed_at.toISOString(),attempt_count:1,request_count:requests,public_effect_requests:0,database_read_only:true,connection_unchanged:true,publishing_paused:true,checked_at:new Date().toISOString()}));
}catch{console.error('Bukti API belum terverifikasi; detail privat tidak dicetak.');process.exitCode=1;}finally{await pool.end();}
JS
python3 - "$stage" "$private" <<'PY'
import json,os,pathlib,pwd,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:]);r=json.loads((p/'result.json').read_text())
for u,pid in json.loads((p/'pids.json').read_text()).items():assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip()==pid
assert r['database_read_only'] and r['connection_unchanged'] and r['publishing_paused'] and r['public_effect_requests']==0
r.update({'protected_pids_unchanged':True,'old_publisher_changed':False})
fd=os.open(s/'threads-postproof-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2);owner=pwd.getpwnam('moni');os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
trap - ERR
echo 'Pemeriksaan bukti API selesai. Report aman tersedia; tidak ada posting/refresh/restart/perubahan publisher.'
