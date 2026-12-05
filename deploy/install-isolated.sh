#!/usr/bin/env bash
# Reviewed fresh install only. Existing applications/PM2/configuration stay intact.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]] || exit 1
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]] || exit 1
[[ -f "$stage/runtime-ready.json" && -f "$stage/root-audit-report.json" ]] || { echo 'Staging is incomplete.'; exit 1; }
expected_manifest="${1:-}"
[[ "$expected_manifest" =~ ^[a-f0-9]{64}$ ]] || exit 1
actual_manifest="$(sha256sum "$stage/runtime-ready.json")"
[[ "${actual_manifest%% *}" == "$expected_manifest" ]] || { echo 'Staging manifest checksum mismatch.'; exit 1; }
for path in /opt/sosiolab /etc/sosiolab /var/lib/sosiolab /etc/nginx/sites-available/sosial.botmoni.com /etc/nginx/sites-enabled/sosial.botmoni.com /etc/systemd/system/sosiolab-web.service /etc/systemd/system/sosiolab-postgres.service; do
    [[ ! -e "$path" && ! -L "$path" ]] || { echo 'Reserved path exists; stopped without overwrite.'; exit 1; }
done
if getent passwd sosiolab >/dev/null || getent passwd sosiolabpg >/dev/null; then echo 'Reserved user exists; review required.'; exit 1; fi
[[ -z "$(ss -ltnH 'sport = :4310 or sport = :55439')" ]] || { echo 'Reserved port is occupied.'; exit 1; }
backup="$(mktemp -d /root/sosiolab-install.XXXXXXXX)"
log="$backup/install-private.txt"
nginx_changed=false
phase='baseline'
rollback_proxy() {
    if [[ "$nginx_changed" == true && -L /etc/nginx/sites-enabled/sosial.botmoni.com && "$(readlink /etc/nginx/sites-enabled/sosial.botmoni.com)" == /etc/nginx/sites-available/sosial.botmoni.com ]]; then
        unlink /etc/nginx/sites-enabled/sosial.botmoni.com
        if nginx -t >> "$log" 2>&1; then systemctl reload nginx >> "$log" 2>&1 || true; fi
    fi
    echo "Installation stopped during $phase. Private diagnostics: $backup. Existing application files were not edited."
}
trap rollback_proxy ERR
tar --acls --xattrs -cpf "$backup/nginx-before.tar" -C / etc/nginx
nginx -t >> "$log" 2>&1
python3 - "$stage" <<'PY'
import hashlib,json,pathlib,sys
s=pathlib.Path(sys.argv[1]); r=json.loads((s/'root-audit-report.json').read_text())
assert r['nginx_validation']=='valid' and r['effective_uid']==0
for f in r['nginx_configs']:
    if 'sha256' in f:
        assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256'], 'Existing nginx configuration changed; review required'
ready=json.loads((s/'runtime-ready.json').read_text())
assert ready['node']=='24.22.1' and ready['postgres']=='16.15' and ready['sharp']=='passed'
for name,expected in ready['files'].items():
    p=s/name
    assert p.is_file() and not p.is_symlink() and p.resolve().is_relative_to(s)
    assert hashlib.sha256(p.read_bytes()).hexdigest()==expected, 'Staged file changed'
PY
phase='isolated_directories_and_runtime'
useradd --system --user-group --home-dir /var/lib/sosiolab --no-create-home --shell /usr/sbin/nologin sosiolab
useradd --system --user-group --home-dir /var/lib/sosiolab/postgres --no-create-home --shell /usr/sbin/nologin sosiolabpg
install -d -o root -g root -m 0755 /opt/sosiolab /etc/sosiolab /var/lib/sosiolab
install -d -o root -g root -m 0755 /opt/sosiolab/releases /opt/sosiolab/postgresql /opt/sosiolab/bin
cp -a "$stage/runtime-build/node-v24.22.1-linux-x64" /opt/sosiolab/runtime
cp -a "$stage/runtime-build/pg-root/opt/sosiolab/postgresql/16.15" /opt/sosiolab/postgresql/16.15
cp -a "$stage/release" /opt/sosiolab/releases/20261023
ln -s /opt/sosiolab/releases/20261023 /opt/sosiolab/current
cp -a /opt/sosiolab/current/dist/client /opt/sosiolab/public
chown -R root:root /opt/sosiolab
chmod -R u=rwX,go=rX /opt/sosiolab
install -d -o sosiolab -g sosiolab -m 0700 /etc/sosiolab/keys
for name in media staging private backups; do install -d -o sosiolab -g sosiolab -m 0700 "/var/lib/sosiolab/$name"; done
install -d -o root -g root -m 0755 /var/lib/sosiolab/acme /var/lib/sosiolab/acme/.well-known /var/lib/sosiolab/acme/.well-known/acme-challenge
install -d -o sosiolabpg -g sosiolabpg -m 0700 /var/lib/sosiolab/postgres
install -o root -g root -m 0644 "$stage/deploy-files/postgresql.conf" /etc/sosiolab/postgresql.conf
install -o root -g root -m 0644 "$stage/deploy-files/pg_hba.conf" /etc/sosiolab/pg_hba.conf
install -o root -g root -m 0644 "$stage/deploy-files/sosiolab-postgres.service" /etc/systemd/system/sosiolab-postgres.service
install -o root -g root -m 0644 "$stage/deploy-files/sosiolab-web.service" /etc/systemd/system/sosiolab-web.service
runuser -u sosiolabpg -- /opt/sosiolab/postgresql/16.15/bin/initdb -D /var/lib/sosiolab/postgres --encoding=UTF8 --locale=C.UTF-8 --auth-local=peer --auth-host=scram-sha-256 >> "$log" 2>&1
systemd-analyze verify /etc/systemd/system/sosiolab-postgres.service /etc/systemd/system/sosiolab-web.service >> "$log" 2>&1
phase='dedicated_database'
systemctl daemon-reload
systemctl enable --now sosiolab-postgres >> "$log" 2>&1
for _ in {1..20}; do
    if runuser -u sosiolabpg -- /opt/sosiolab/postgresql/16.15/bin/pg_isready -h /run/sosiolab-postgres -p 55439 -d postgres >> "$log" 2>&1; then break; fi
    sleep 1
done
python3 - "$stage" <<'PY'
import os,pathlib,pwd,secrets,subprocess,sys
stage=pathlib.Path(sys.argv[1]); password=secrets.token_urlsafe(36)
sql=f"CREATE ROLE sosiolab_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '{password}';\nCREATE DATABASE sosiolab OWNER sosiolab_app;\nREVOKE ALL ON DATABASE sosiolab FROM PUBLIC;\n"
r=subprocess.run(['runuser','-u','sosiolabpg','--','/opt/sosiolab/postgresql/16.15/bin/psql','-X','-v','ON_ERROR_STOP=1','-h','/run/sosiolab-postgres','-p','55439','-d','postgres'],input=sql,text=True,capture_output=True)
if r.returncode: raise SystemExit('Dedicated database initialization failed; credentials suppressed')
env=(stage/'deploy-files/sosiolab.env.example').read_text().replace('REPLACE_PRIVATELY',password)
p=pathlib.Path('/etc/sosiolab/sosiolab.env'); fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,'w') as f:
    f.write(env)
    account=pwd.getpwnam('sosiolab');os.fchown(f.fileno(),account.pw_uid,account.pw_gid)
PY
cd /opt/sosiolab/current
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/db.ts migrate >> "$log" 2>&1
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/provider-key-production.ts >> "$log" 2>&1
# Do not start the web service before owner password/MFA/backup gates.
phase='http_challenge'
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
nginx_changed=true
nginx -t >> "$log" 2>&1
systemctl reload nginx
probe="sosiolab-origin-$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
printf '%s' "$probe" > "/var/lib/sosiolab/acme/.well-known/acme-challenge/$probe"
chmod 0644 "/var/lib/sosiolab/acme/.well-known/acme-challenge/$probe"
observed="$(curl --fail --silent --show-error --connect-timeout 10 --max-time 30 "http://sosial.botmoni.com/.well-known/acme-challenge/$probe")"
[[ "$observed" == "$probe" ]] || { echo 'Origin challenge does not reach this VPS; stopped.'; false; }
rm -- "/var/lib/sosiolab/acme/.well-known/acme-challenge/$probe"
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
openssl x509 -in /etc/letsencrypt/live/sosial.botmoni.com/fullchain.pem -noout -checkhost sosial.botmoni.com >> "$log" 2>&1
phase='public_https'
install -o root -g root -m 0644 "$stage/deploy-files/sosiolab-public-stage.nginx.conf" /etc/nginx/sites-available/sosial.botmoni.com
nginx -t >> "$log" 2>&1
systemctl reload nginx
[[ "$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' --connect-timeout 10 --max-time 30 https://sosial.botmoni.com/contact)" == 200 ]]
python3 - "$stage" "$backup" <<'PY'
import json,os,pathlib,pwd,sys
stage,backup=map(pathlib.Path,sys.argv[1:]);p=stage/'install-report.json'
r={'phase':'public_https_and_private_database','web_service_started':False,'owner_bootstrapped':False,'mfa_enrolled':False,'oauth_enabled':False,'publishing_paused':True,'private_diagnostics':str(backup),'public_origin':'https://sosial.botmoni.com'}
fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);a=pwd.getpwnam('moni');os.fchown(f.fileno(),a.pw_uid,a.pw_gid)
PY
trap - ERR
printf '%s\n' 'Halaman publik SosioLab dan HTTPS aktif. Database privat siap; panel menunggu owner/MFA dan gate backup.'
