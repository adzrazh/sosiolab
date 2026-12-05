#!/usr/bin/env bash
# Recovery after phase http_challenge only. Does not reinstall/change DB/runtime.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]] || exit 1
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]] || exit 1
[[ -d /opt/sosiolab/current && -f /etc/sosiolab/sosiolab.env && -f /etc/sosiolab/keys/provider-keyring.json ]]
[[ ! -e /etc/nginx/sites-enabled/sosial.botmoni.com && ! -L /etc/nginx/sites-enabled/sosial.botmoni.com ]]
systemctl is-active --quiet nginx
systemctl is-active --quiet sosiolab-postgres
if systemctl is-active --quiet sosiolab-web; then echo 'Unexpected active private web; review required.'; exit 1; fi
backup="$(mktemp -d /root/sosiolab-https.XXXXXXXX)"
log="$backup/https-private.txt"
phase='validate'
local_ready=false
edge_ready=false
edge_status=unknown
on_failure() {
    python3 - "$stage" "$phase" "$local_ready" "$edge_ready" "$edge_status" "$backup" <<'PY'
import json,os,pathlib,pwd,sys
stage,phase,local,edge,status,backup=sys.argv[1:]
p=pathlib.Path(stage)/'https-recovery-report.json'
r={'phase':phase,'local_http_ready':local=='true','edge_http_ready':edge=='true','edge_status':status,'private_diagnostics':backup,'completed':False}
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);a=pwd.getpwnam('moni');os.fchown(f.fileno(),a.pw_uid,a.pw_gid)
PY
    printf '%s\n' "HTTPS recovery stopped during $phase. Safe metadata saved; no existing application changes."
}
trap on_failure ERR
python3 - "$stage" <<'PY'
import hashlib,json,pathlib,sys
s=pathlib.Path(sys.argv[1]);r=json.loads((s/'root-audit-report.json').read_text())
for f in r['nginx_configs']:
    if 'sha256' in f: assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
ready=json.loads((s/'runtime-ready.json').read_text())
p=s/'deploy-files/sosiolab-public-stage.nginx.conf'
assert hashlib.sha256(p.read_bytes()).hexdigest()==ready['files'][str(p.relative_to(s))]
PY
tar --acls --xattrs -cpf "$backup/nginx-before.tar" -C / etc/nginx
nginx -t >> "$log" 2>&1
cat > /etc/nginx/sites-available/sosial.botmoni.com <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name sosial.botmoni.com;
    access_log off;
    error_log /dev/null;
    location ^~ /.well-known/acme-challenge/ { root /var/lib/sosiolab/acme; }
    location / { return 503; }
}
NGINX
ln -s /etc/nginx/sites-available/sosial.botmoni.com /etc/nginx/sites-enabled/sosial.botmoni.com
if ! nginx -t >> "$log" 2>&1; then unlink /etc/nginx/sites-enabled/sosial.botmoni.com; false; fi
phase='local_http_readiness'
systemctl reload nginx
probe="sosiolab-origin-$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
probe_path="/var/lib/sosiolab/acme/.well-known/acme-challenge/$probe"
printf '%s' "$probe" > "$probe_path"
chmod 0644 "$probe_path"
# Reload is asynchronous. Wait for the new host to serve the exact local probe.
for _ in {1..20}; do
    body="$(curl --silent --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' "http://127.0.0.1/.well-known/acme-challenge/$probe" || true)"
    if [[ "$body" == "$probe" ]]; then local_ready=true; break; fi
    sleep 1
done
[[ "$local_ready" == true ]]
phase='edge_http_readiness'
for _ in {1..5}; do
    edge_status="$(curl --silent --show-error --output "$backup/edge-body.txt" --write-out '%{http_code}' --connect-timeout 5 --max-time 15 "http://sosial.botmoni.com/.well-known/acme-challenge/$probe" 2>> "$log" || true)"
    if [[ "$edge_status" == 200 && "$(cat "$backup/edge-body.txt")" == "$probe" ]]; then edge_ready=true; break; fi
    sleep 2
done
[[ "$edge_ready" == true ]]
rm -- "$probe_path"
phase='certificate'
cat > /etc/sosiolab/renew-certificate.sh <<'HOOK'
#!/usr/bin/env bash
set -euo pipefail
[[ "${RENEWED_LINEAGE:-}" == /etc/letsencrypt/live/sosial.botmoni.com ]] || exit 0
/usr/sbin/nginx -t >/dev/null 2>&1
/bin/systemctl reload nginx
HOOK
chmod 0755 /etc/sosiolab/renew-certificate.sh
certbot certonly --config /dev/null --webroot -w /var/lib/sosiolab/acme --cert-name sosial.botmoni.com -d sosial.botmoni.com --non-interactive --no-directory-hooks --keep-until-expiring --deploy-hook /etc/sosiolab/renew-certificate.sh >> "$log" 2>&1
phase='public_https'
openssl x509 -in /etc/letsencrypt/live/sosial.botmoni.com/fullchain.pem -noout -checkhost sosial.botmoni.com >> "$log" 2>&1
install -o root -g root -m 0644 "$stage/deploy-files/sosiolab-public-stage.nginx.conf" /etc/nginx/sites-available/sosial.botmoni.com
nginx -t >> "$log" 2>&1
systemctl reload nginx
https_ready=false
for _ in {1..10}; do
    status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 5 --max-time 10 https://sosial.botmoni.com/contact || true)"
    if [[ "$status" == 200 ]]; then https_ready=true; break; fi
    sleep 2
done
[[ "$https_ready" == true ]]
python3 - "$stage" "$backup" <<'PY'
import json,os,pathlib,pwd,sys
stage,backup=map(pathlib.Path,sys.argv[1:]);p=stage/'install-report.json'
r={'phase':'public_https_and_private_database','web_service_started':False,'owner_bootstrapped':False,'mfa_enrolled':False,'oauth_enabled':False,'publishing_paused':True,'private_diagnostics':str(backup),'public_origin':'https://sosial.botmoni.com','origin_mapping':'exact_http_probe_matched'}
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);a=pwd.getpwnam('moni');os.fchown(f.fileno(),a.pw_uid,a.pw_gid)
PY
trap - ERR
printf '%s\n' 'Halaman publik SosioLab dan HTTPS aktif. Panel/API tetap tertutup sebelum owner/MFA dan backup.'
