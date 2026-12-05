#!/usr/bin/env bash
# Owner supplies the existing SosioLab Threads app secret privately via the TTY.
# No social grant, publication, old-publisher change or shared nginx/PM2 action.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]] || exit 1
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
[[ -f "$stage/private-web-report.json" && ! -L "$stage/private-web-report.json" ]]
if [[ -e "$stage/threads-oauth-report.json" ]]; then
    echo 'Tahap OAuth sudah dicatat. Jangan ulang; periksa hasilnya dahulu.'
    exit 0
fi
envfile=/etc/sosiolab/sosiolab.env
secretfile=/etc/sosiolab/keys/threads-app-secret
[[ -f "$envfile" && ! -L "$envfile" && ! -e "$secretfile" && ! -L "$secretfile" ]]
[[ -f /etc/sosiolab/backup-recipients/vault.txt && ! -L /etc/sosiolab/backup-recipients/vault.txt ]]
[[ -x /opt/sosiolab/backup-tools/age/age ]]
systemctl is-active --quiet sosiolab-web
node=/opt/sosiolab/runtime/bin/node
cd /opt/sosiolab/current
private="$(mktemp -d /root/sosiolab-oauth.XXXXXXXX)"
log="$private/validation-private.txt"
cp -a "$envfile" "$private/environment-before"
changed=false
created=false
copied=false
rollback() {
    trap - ERR HUP INT TERM
    set +e
    unset secret
    if [[ "$changed" == true ]]; then cp -a "$private/environment-before" "$envfile"; fi
    if [[ "$created" == true ]]; then rm -f -- "$secretfile"; fi
    if [[ "$copied" == true ]]; then rm -f -- "$stage/sosiolab-oauth-vault-20261024.tar.age"; fi
    if [[ "$changed" == true ]]; then systemctl restart sosiolab-web >> "$log" 2>&1; fi
    echo 'Konfigurasi OAuth belum selesai; perubahan khusus SosioLab dipulihkan. Jangan kirim log privat.'
    exit 1
}
trap rollback ERR HUP INT TERM
# Preflight uses the existing owner/MFA/keyring and enforces all publishers paused.
runuser -u sosiolab -- "$node" --env-file="$envfile" node_modules/tsx/dist/cli.mjs scripts/deploy-preflight.ts >> "$log" 2>&1
python3 - "$stage" "$envfile" <<'PY'
import hashlib,json,pathlib,sys
s=pathlib.Path(sys.argv[1]);r=json.loads((s/'root-audit-report.json').read_text())
assert json.loads((s/'private-web-report.json').read_text())['private_web_active'] is True
for f in r['nginx_configs']:
    if 'sha256' in f: assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
text=pathlib.Path(sys.argv[2]).read_text()
for line in ['SOSIOLAB_THREADS_OAUTH_ENABLED=false','THREADS_APP_ID=1165943799343413','THREADS_REDIRECT_URI=https://sosial.botmoni.com/oauth/threads/callback','THREADS_APP_SECRET_FILE=/etc/sosiolab/keys/threads-app-secret']:
    assert text.splitlines().count(line)==1
PY
echo 'App: SosioLab. Threads App ID: 1165943799343413 (bukan App ID induk).'
echo 'Tempel hanya Threads App Secret dari app SosioLab; input disembunyikan.'
IFS= read -r -s -p 'Threads App Secret: ' secret < /dev/tty
printf '\n'
[[ "$secret" =~ ^[a-fA-F0-9]{32}$ ]]
# noclobber and fixed root-owned parent protect existing files; never pass secret in argv.
set -o noclobber
created=true
printf '%s' "$secret" > "$secretfile"
set +o noclobber
unset secret
chown sosiolab:sosiolab "$secretfile"
chmod 0600 "$secretfile"
changed=true
python3 - "$envfile" <<'PY'
import os,pathlib,pwd,sys
p=pathlib.Path(sys.argv[1]);text=p.read_text()
assert text.splitlines().count('SOSIOLAB_THREADS_OAUTH_ENABLED=false')==1
temp=p.with_name('sosiolab.env.oauth-new')
fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
try:
    with os.fdopen(fd,'w') as f:
        f.write(text.replace('SOSIOLAB_THREADS_OAUTH_ENABLED=false','SOSIOLAB_THREADS_OAUTH_ENABLED=true',1));f.flush();os.fsync(f.fileno())
        owner=pwd.getpwnam('sosiolab');os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
    os.replace(temp,p)
finally:
    if temp.exists():temp.unlink()
PY
runuser -u sosiolab -- "$node" --env-file="$envfile" node_modules/tsx/dist/cli.mjs scripts/deploy-preflight.ts >> "$log" 2>&1
# Separate encrypted recovery archive now also covers the newly supplied app secret.
vaultname=sosiolab-oauth-vault-20261024.tar.age
[[ ! -e "$stage/$vaultname" && ! -L "$stage/$vaultname" ]]
tar -C /etc/sosiolab -cf - sosiolab.env keys/provider-keyring.json keys/threads-app-secret | /opt/sosiolab/backup-tools/age/age -R /etc/sosiolab/backup-recipients/vault.txt -o "$private/$vaultname"
copied=true
install -o moni -g moni -m 0600 "$private/$vaultname" "$stage/$vaultname"
systemctl restart sosiolab-web >> "$log" 2>&1
ready=false
for _ in {1..30}; do
    status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health || true)"
    if [[ "$status" == 200 ]]; then ready=true;break;fi
    sleep 1
done
[[ "$ready" == true ]]
status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/oauth/threads/callback)"
[[ "$status" == 401 ]]
runuser -u sosiolab -- "$node" --env-file="$envfile" node_modules/tsx/dist/cli.mjs scripts/deploy-preflight.ts >> "$log" 2>&1
python3 - "$stage" "$vaultname" <<'PY'
import hashlib,json,os,pathlib,pwd,sys
s=pathlib.Path(sys.argv[1]);name=sys.argv[2]
r={'oauth_enabled':True,'publishing_paused':True,'callback_without_session':401,'social_grant_created':False,'old_publisher_changed':False,'vault_archive':name,'vault_sha256':hashlib.sha256((s/name).read_bytes()).hexdigest(),'vault_offsite_verified':False}
fd=os.open(s/'threads-oauth-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);owner=pwd.getpwnam('moni');os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
trap - ERR HUP INT TERM
echo 'OAuth SosioLab siap untuk alur owner. Belum ada grant/akun baru atau publishing.'
echo 'Selanjutnya verifikasi salinan vault terenkripsi ke PC sebelum menyambungkan akun.'
