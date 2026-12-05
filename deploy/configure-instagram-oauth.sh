#!/usr/bin/env bash
# Owner-only two-stage IG configuration. PC offsite verification separates the stages.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]]
stage="$(cd -- "$(dirname -- "$BASH_SOURCE")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ && "${3:-}" =~ ^(prepare|activate)$ ]]
[[ "$(sha256sum "$BASH_SOURCE" | cut -d' ' -f1)" == "$1" ]]
phase="$3";helper="$stage/instagram-oauth-files.py"
[[ -f "$helper" && ! -L "$helper" && "$(sha256sum "$helper" | cut -d' ' -f1)" == "$2" ]]
[[ ! -L /opt/sosiolab/instagram-oauth-config.lock ]]
exec 9>/opt/sosiolab/instagram-oauth-config.lock
flock -n 9
private="$(mktemp -d /root/sosiolab-instagram-oauth.XXXXXXXX)"
install -m 0600 "$helper" "$private/files.py"
[[ "$(sha256sum "$private/files.py" | cut -d' ' -f1)" == "$2" ]]
helper="$private/files.py";log="$private/private-errors.txt"
envfile=/etc/sosiolab/sosiolab.env
secretfile=/etc/sosiolab/keys/instagram-app-secret
release=/opt/sosiolab/releases/20261024-threads-operations
node=/opt/sosiolab/runtime/bin/node
step=preflight;changed=false;created=false;web_touched=false
rollback(){
 trap - ERR HUP INT TERM
 set +e
 unset secret
 recovered=true
 if [[ "$changed" == true ]];then
  if [[ "$phase" == prepare ]];then cp -a "$private/environment-before" "$envfile" || recovered=false
  else python3 "$helper" disable >> "$log" 2>&1 || recovered=false;fi
 fi
 if [[ "$created" == true ]];then rm -f -- "$secretfile";fi
 if [[ "$web_touched" == true && "$recovered" == true ]];then systemctl restart sosiolab-web >> "$log" 2>&1 || recovered=false;fi
 python3 - "$helper" "$stage" "$phase" "$step" "$recovered" >> "$log" 2>&1 <<'PY'
import importlib.util,pathlib,sys
spec=importlib.util.spec_from_file_location('files',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
path=pathlib.Path(sys.argv[2])/('instagram-oauth-'+sys.argv[3]+'-status.json')
if not path.exists():m.safe_report(path,{'completed':False,'phase':sys.argv[3],'failed_step':sys.argv[4],'rollback_completed':sys.argv[5]=='true','oauth_enabled':False})
PY
 echo "Konfigurasi IG belum selesai pada $phase/$step. Jangan ulang installer; periksa laporan aman."
 exit 1
}
trap rollback ERR HUP INT TERM
python3 "$helper" source >> "$log" 2>&1
cd "$release"

host_gate(){
 python3 - "$stage" "$private" "$1" <<'PY'
import hashlib,json,pathlib,subprocess,sys
stage,private=map(pathlib.Path,sys.argv[1:3]);mode=sys.argv[3]
units=['sosiolab-web.service','sosiolab-postgres.service','sosiolab-threads-worker.service']
units += ['sosiolab-'+kind+'.'+ext for kind in ['threads-maintenance','operations-check','operations-backup'] for ext in ['service','timer']]
files={}
for name in units:
 p=pathlib.Path('/etc/systemd/system')/name
 assert p.is_file() and not p.is_symlink() and p.stat().st_uid==0
 files[str(p)]=hashlib.sha256(p.read_bytes()).hexdigest()
audit=json.loads((stage/'root-audit-report.json').read_text())
for entry in audit['nginx_configs']:
 if 'sha256' not in entry:continue
 p=pathlib.Path(entry['path']);assert p.resolve().is_relative_to(pathlib.Path('/etc/nginx'))
 value=hashlib.sha256(p.read_bytes()).hexdigest();assert value==entry['sha256'];files[str(p)]=value
pids={}
for unit in ['nginx','pm2-moni','sosiolab-postgres','sosiolab-threads-worker']:
 value=subprocess.check_output(['systemctl','show','-p','MainPID','--value',unit],text=True).strip()
 assert value.isdigit() and int(value)>0
 assert subprocess.run(['systemctl','is-active','--quiet',unit]).returncode==0
 pids[unit]=value
for name in ['sosiolab-threads-maintenance.timer','sosiolab-operations-check.timer','sosiolab-operations-backup.timer']:
 assert subprocess.run(['systemctl','is-active','--quiet',name]).returncode==0
 assert subprocess.check_output(['systemctl','is-enabled',name],text=True).strip()=='enabled'
pidfile=pathlib.Path('/home/moni/.pm2/pids/botmoni-2.pid')
assert pidfile.is_file() and not pidfile.is_symlink()
main_pid=pidfile.read_text().strip();assert main_pid.isdigit()
main_fields=(pathlib.Path('/proc')/main_pid/'stat').read_text().split(') ',1)[1].split()
assert main_fields[1]==pids['pm2-moni']
children={}
for path in pathlib.Path('/proc').glob('[0-9]*/stat'):
 try:
  fields=path.read_text().split(') ',1)[1].split()
  if fields[1]==pids['pm2-moni']:children[path.parent.name]=fields[19]
 except (FileNotFoundError,PermissionError):continue
assert main_pid in children
value={'files':files,'pids':pids,'pm2_children':children,'main_botmoni':{'pid':main_pid,'starttime':main_fields[19]}}
path=private/'host-before.json'
if mode=='before':path.write_text(json.dumps(value))
else:assert json.loads(path.read_text())==value
backup=pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json')
assert backup.is_file() and not backup.is_symlink() and backup.stat().st_uid==0
report=json.loads(backup.read_text());assert report['restore_tables']==41 and report['schema']=='012_instagram_connections.sql' and report['main_mfa_after_restore']=='valid'
status=json.loads(pathlib.Path('/var/lib/sosiolab/operations/status/threads-status.json').read_text())
assert status['maintenance_completed'] and status['attention']==0
assert len(status['operations'])==1
PY
}



database_gate(){
 runuser -u sosiolab -- "$node" --env-file="$envfile" --import tsx --input-type=module - "$1" "${2:-}" "${3:-}" <<'JS'
import {createPool} from './packages/database/index.ts';
import {runtimeConfig,runtimeServices,productionAuthGate} from './apps/web/server/runtime-config.ts';
import {createHash} from 'node:crypto';
const url=new URL(process.env.DATABASE_URL);url.searchParams.set('options','-c default_transaction_read_only=on');
const pool=createPool(url.toString()),mode=process.argv[2];
try{
 const config=runtimeConfig();if(!config.production||Boolean(config.instagram)!==(mode==='after'))throw new Error('instagram_configuration_state');
 if(config.instagram&&(config.instagram.clientId!=='2189865605278732'||config.instagram.redirectUri!=='https://sosial.botmoni.com/oauth/instagram/callback'))throw new Error('app_mismatch');
 const {vault}=await runtimeServices(config);await productionAuthGate(pool,vault);
 const migrations=(await pool.query('SELECT name FROM schema_migrations ORDER BY name')).rows;
 if(migrations.length!==12||migrations.at(-1).name!=='012_instagram_connections.sql')throw new Error('schema_mismatch');
 const counts=(await pool.query("SELECT (SELECT count(*) FROM provider_connections WHERE NOT is_mock AND state='connected')::int AS connected_threads,(SELECT count(*) FROM deliveries WHERE NOT is_mock AND status='published')::int AS published_deliveries,(SELECT count(*) FROM publish_attempts WHERE NOT is_mock)::int AS publish_attempts,(SELECT count(*) FROM deliveries WHERE NOT is_mock AND status IN('scheduled','preparing','retry_wait','publishing','needs_review'))::int AS unresolved,(SELECT count(*) FROM threads_operating_permits WHERE revoked_at IS NULL)::int AS active_permits,(SELECT count(*) FROM instagram_connections)::int AS instagram_connections,(SELECT count(*) FROM instagram_oauth_attempts)::int AS instagram_attempts")).rows[0];
 if(counts.connected_threads!==2||counts.published_deliveries!==1||counts.publish_attempts!==1||counts.unresolved||counts.active_permits||counts.instagram_connections||counts.instagram_attempts)throw new Error('unexpected_live_work');
 const controls={};for(const name of ['workspaces','brands','social_accounts','live_workspace_controls','live_brand_controls','live_account_controls']){
  const columns=name==='workspaces'?'id,publishing_paused':name==='brands'?'id,workspace_id,publishing_paused':name==='social_accounts'?'id,workspace_id,brand_id,provider,provider_account_id,binding_version,publishing_paused':'*';
  controls[name]=(await pool.query('SELECT '+columns+' FROM '+name+' ORDER BY 1')).rows;
 }
 const ops=(await pool.query('SELECT *,threads_operations_ready(workspace_id) AS ready FROM threads_operations_status')).rows;
 if(ops.length!==1||!ops[0].ready)throw new Error('operations_not_ready');
 if(mode==='offsite'&&(ops[0].backup_sha256!==process.argv[3]||ops[0].offsite_sha256!==process.argv[3]||ops[0].offsite_backup_at?.toISOString()!==process.argv[4]))throw new Error('offsite_not_exact');
 console.log(JSON.stringify({main_mfa_valid:true,accounts_remain_paused:true,identity_control_sha256:createHash('sha256').update(JSON.stringify(controls)).digest('hex'),...counts,instagram_oauth_enabled:Boolean(config.instagram)}));
}finally{await pool.end();}
JS
}

if [[ -e "$stage/instagram-oauth-activated.json" ]];then
 python3 - "$stage/instagram-oauth-activated.json" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);assert p.is_file() and not p.is_symlink() and p.stat().st_uid==0
assert json.loads(p.read_text())['activated']
PY
 python3 "$helper" verify-on >> "$log" 2>&1
 trap - ERR HUP INT TERM
 echo 'Konfigurasi Instagram sudah selesai. Jangan ulang; periksa panel.'
 exit 0
fi
if [[ "$phase" == prepare && -e "$stage/instagram-oauth-prepared.json" ]];then
 python3 - "$stage/instagram-oauth-prepared.json" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);assert p.is_file() and not p.is_symlink() and p.stat().st_uid==0
assert json.loads(p.read_text())['prepared']
PY
 python3 "$helper" verify-off >> "$log" 2>&1
 trap - ERR HUP INT TERM
 echo 'Secret IG sudah disiapkan. Melanjutkan verifikasi offsite; tidak meminta secret lagi.'
 exit 0
fi
if [[ "$phase" == activate ]];then
 step=offsite_receipt
 systemctl start sosiolab-operations-check >> "$log" 2>&1
fi
host_gate before >> "$log" 2>&1
database_gate before > "$private/before.json" 2>> "$log"
if [[ "$phase" == prepare ]];then
 [[ -f "$envfile" && ! -L "$envfile" && ! -e "$secretfile" && ! -L "$secretfile" ]]
 [[ ! -e "$stage/instagram-oauth-prepare-status.json" ]]
 cp -a "$envfile" "$private/environment-before"
 step=secret
 echo 'App SosioLab-IG, Instagram App ID 2189865605278732. Bukan secret Threads atau app lain.'
 echo 'Tempel Instagram App Secret pada prompt tersembunyi. Jangan kirim ke chat.'
 IFS= read -r -s -p 'Instagram App Secret: ' secret < /dev/tty
 printf '\n'
 [[ "$secret" =~ ^[a-zA-Z0-9_-]{16,256}$ ]]
 printf '%s' "$secret" | python3 "$helper" secret >> "$log" 2>&1
 created=true
 unset secret
 step=environment;changed=true
 python3 "$helper" prepare >> "$log" 2>&1
 python3 "$helper" verify-off >> "$log" 2>&1
 database_gate before > "$private/after.json" 2>> "$log"
 step=backup
 started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
 systemctl start sosiolab-operations-backup >> "$log" 2>&1
 step=host_postflight
 host_gate after >> "$log" 2>&1
 python3 "$helper" source >> "$log" 2>&1
 python3 - "$helper" "$stage" "$started" "$private" <<'PY'
import datetime,importlib.util,json,pathlib,sys
spec=importlib.util.spec_from_file_location('files',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
p=pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json');assert p.stat().st_uid==0 and not p.is_symlink()
r=json.loads(p.read_text());assert r['restore_tables']==41 and r['schema']=='012_instagram_connections.sql' and r['main_mfa_after_restore']=='valid' and r['instagram_secret_included'] is True
assert datetime.datetime.fromisoformat(r['created_at'].replace('Z','+00:00'))>=datetime.datetime.fromisoformat(sys.argv[3].replace('Z','+00:00'))
private=pathlib.Path(sys.argv[4]);assert json.loads((private/'before.json').read_text())==json.loads((private/'after.json').read_text())
m.safe_report(pathlib.Path(sys.argv[2])/'instagram-oauth-prepared.json',{'prepared':True,'oauth_enabled':False,'app_id':'2189865605278732','secret_stored':True,'web_restarted':False,'generation':r['generation'],'backup_created_at':r['created_at'],'encrypted_files':r['encrypted_files'],'instagram_secret_included':True,'restore_tables':41,'offsite_copy_verified':False,'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat()})
PY
else
 [[ -f "$secretfile" && ! -L "$secretfile" && ! -e "$stage/instagram-oauth-activate-status.json" ]]
 python3 "$helper" verify-off >> "$log" 2>&1
 step=offsite
 metadata="$(python3 - "$stage" <<'PY'
import json,pathlib,re,sys
root=pathlib.Path(sys.argv[1]);p=root/'instagram-oauth-prepared.json';assert p.is_file() and not p.is_symlink() and p.stat().st_uid==0
r=json.loads(p.read_text());assert r['prepared'] and r['instagram_secret_included'] and re.fullmatch(r'\d{8}T\d{6}Z',r['generation'])
b=pathlib.Path('/var/lib/sosiolab/operations-backups')/r['generation']/'backup-report.json';assert b.stat().st_uid==0 and not b.is_symlink()
assert json.loads(b.read_text())['encrypted_files']==r['encrypted_files']
name=next(n for n in r['encrypted_files'] if n.startswith('sosiolab-data-'));digest=r['encrypted_files'][name];assert re.fullmatch(r'[a-f0-9]{64}',digest)
print(digest+' '+r['backup_created_at'])
PY
)"
 read -r backup_hash backup_time <<< "$metadata"
 database_gate offsite "$backup_hash" "$backup_time" > "$private/offsite.json" 2>> "$log"
 step=enable;changed=true
 python3 "$helper" enable >> "$log" 2>&1
 step=runtime
 database_gate after > "$private/after.json" 2>> "$log"
 step=web_restart;web_touched=true
 systemctl restart sosiolab-web >> "$log" 2>&1
 ready=false
 for _ in {1..30};do
  code="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health || true)"
  if [[ "$code" == 200 ]];then ready=true;break;fi
  sleep 1
 done
 [[ "$ready" == true ]]
 [[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/oauth/instagram/callback)" == 401 ]]
 step=host_postflight
 host_gate after >> "$log" 2>&1
 python3 "$helper" source >> "$log" 2>&1
 python3 - "$helper" "$stage" "$private" <<'PY'
import datetime,importlib.util,json,pathlib,sys
spec=importlib.util.spec_from_file_location('files',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
private=pathlib.Path(sys.argv[3]);before=json.loads((private/'before.json').read_text());after=json.loads((private/'after.json').read_text())
assert {k:v for k,v in before.items() if k!='instagram_oauth_enabled'}=={k:v for k,v in after.items() if k!='instagram_oauth_enabled'}
m.safe_report(pathlib.Path(sys.argv[2])/'instagram-oauth-activated.json',{'activated':True,'app_id':'2189865605278732','offsite_verified_before_activation':True,'callback_without_session':401,'web_only_restart':True,'protected_pids_unchanged':True,'source_nginx_units_unchanged':True,'no_new_publication':True,'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),**after})
PY
fi
trap - ERR HUP INT TERM
if [[ "$phase" == prepare ]];then echo 'Secret IG tersimpan dan backup/restore41 lulus. Login IG tetap mati sampai offsite PC verified.'
else echo 'Konfigurasi privat Instagram selesai. Login IG tersedia; akun belum terhubung dan publishing tetap dijeda.';fi
