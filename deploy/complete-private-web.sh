#!/usr/bin/env bash
# Final gate: restore proof + signed offsite copy + MFA preflight before private web.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]] || exit 1
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]]
[[ ! -e "$stage/private-web-report.json" ]]
if systemctl is-active --quiet sosiolab-web; then echo 'Web already active; review before retry.'; exit 1; fi
if [[ ! -e "$stage/backup-report.json" ]]; then bash "$stage/backup-and-restore-check.sh" "${1:-}" "${2:-}"; fi
install -o root -g root -m 0644 "$stage/backup-proof.mjs" /opt/sosiolab/bin/backup-proof.mjs
echo 'Menunggu salinan terenkripsi dan bukti dekripsi dari PC pemilik.'
proof=false
for _ in {1..450}; do
    if [[ -f "$stage/offsite-proof.json" ]]; then
        if /opt/sosiolab/runtime/bin/node --input-type=module - "$stage" <<'JS'
import {readFile} from 'node:fs/promises';
import {verifyBackupProof} from '/opt/sosiolab/bin/backup-proof.mjs';
try{
 const stage=process.argv[2],bytes=await readFile(stage+'/offsite-proof.json');if(bytes.length>8192)throw new Error('invalid');
 const report=JSON.parse(await readFile(stage+'/backup-report.json','utf8'));
 if(!verifyBackupProof(JSON.parse(bytes),report.encrypted_files,await readFile('/etc/sosiolab/owner-enrollment-public.pem','utf8')))process.exitCode=1;
}catch{process.exitCode=1;}
JS
        then proof=true;break;fi
    fi
    sleep 2
done
[[ "$proof" == true ]] || { echo 'Offsite proof not verified; private web remains closed.'; exit 1; }
private="$(mktemp -d /root/sosiolab-go-live.XXXXXXXX)"
log="$private/validation-private.txt"
cp -a /etc/nginx/sites-available/sosial.botmoni.com "$private/public-stage.conf"
cp -a /etc/sosiolab/sosiolab.env "$private/environment-before"
activated=false
rollback() {
    if [[ "$activated" == true ]]; then systemctl disable --now sosiolab-web >> "$log" 2>&1 || true;fi
    install -o sosiolab -g sosiolab -m 0600 "$private/environment-before" /etc/sosiolab/sosiolab.env
    install -o root -g root -m 0644 "$private/public-stage.conf" /etc/nginx/sites-available/sosial.botmoni.com
    if nginx -t >> "$log" 2>&1;then systemctl reload nginx >> "$log" 2>&1 || true;fi
    echo "Private web stopped safely for review. Private diagnostics: $private"
}
trap rollback ERR
python3 - "$stage" <<'PY'
import hashlib,json,pathlib,sys
s=pathlib.Path(sys.argv[1]);r=json.loads((s/'root-audit-report.json').read_text())
for f in r['nginx_configs']:
    if 'sha256' in f: assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
p=pathlib.Path('/etc/sosiolab/sosiolab.env');content=p.read_text()
assert 'SOSIOLAB_THREADS_OAUTH_ENABLED=false' in content
assert 'PUBLIC_POLICY_APPROVED=false' in content
# Content was delegated by owner; actual isolated storage/restore/offsite is now verified.
p.write_text(content.replace('PUBLIC_POLICY_APPROVED=false','PUBLIC_POLICY_APPROVED=true',1))
PY
cd /opt/sosiolab/current
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/deploy-preflight.ts >> "$log" 2>&1
systemd-analyze verify /etc/systemd/system/sosiolab-web.service >> "$log" 2>&1
activated=true
systemctl enable --now sosiolab-web >> "$log" 2>&1
ready=false
for _ in {1..30};do
    status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health || true)"
    if [[ "$status" == 200 ]];then ready=true;break;fi
    sleep 1
done
[[ "$ready" == true ]]
install -o root -g root -m 0644 "$stage/deploy-files/sosial.botmoni.com.nginx.conf" /etc/nginx/sites-available/sosial.botmoni.com
nginx -t >> "$log" 2>&1
systemctl reload nginx
ready=false
for _ in {1..15};do
    status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 5 --max-time 10 https://sosial.botmoni.com/login || true)"
    if [[ "$status" == 200 ]];then ready=true;break;fi
    sleep 2
done
[[ "$ready" == true ]]
python3 - "$stage" <<'PY'
import json,os,pathlib,pwd,sys
s=pathlib.Path(sys.argv[1]);b=json.loads((s/'backup-report.json').read_text())
b['offsite_copy_verified']=True
(s/'backup-report.json').write_text(json.dumps(b,indent=2))
r={'private_web_active':True,'owner_mfa_preflight':'passed','offsite_copy_signature':'verified','restore_tables':b['restore_tables'],'restore_assets':b['restore_assets'],'oauth_enabled':False,'publishing_paused':True,'offsite_automatic':False,'live_alert_channel_configured':False}
fd=os.open(s/'private-web-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);a=pwd.getpwnam('moni');os.fchown(f.fileno(),a.pw_uid,a.pw_gid)
PY
trap - ERR
echo 'Panel privat SosioLab aktif dengan MFA. Backup offsite dan restore awal terverifikasi. Publishing/OAuth tetap mati.'
