#!/usr/bin/env bash
# Preserve numeric provider IDs exactly. One backend file, no credentials/schema.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
source="$stage/threads-id-fix-20261024.ts"
[[ -f "$source" && ! -L "$source" && "$(sha256sum "$source" | cut -d' ' -f1)" == "$2" ]]
if [[ -e "$stage/threads-id-fix-report.json" ]];then echo 'Perbaikan ID sudah dicatat. Periksa report; jangan ulang.';exit 0;fi
old=/opt/sosiolab/releases/20261024-oauth-diagnostics
new=/opt/sosiolab/releases/20261024-threads-id-fix
[[ "$(readlink -f /opt/sosiolab/current)" == "$old" && ! -e "$new" && ! -L "$new" ]]
[[ "$(sha256sum "$old/packages/providers/threads.ts" | cut -d' ' -f1)" == e4d634fb5c1a3237b126ad357030ae9c49d596f2cdc6ea2264938281cdfc82a9 ]]
systemctl is-active --quiet sosiolab-web
private="$(mktemp -d /root/sosiolab-threads-id-fix.XXXXXXXX)"
log="$private/validation-private.txt"
switched=false
rollback(){
    trap - ERR HUP INT TERM
    set +e
    if [[ "$switched" == true ]];then
        ln -s "$old" /opt/sosiolab/current.rollback
        mv -Tf /opt/sosiolab/current.rollback /opt/sosiolab/current
        systemctl restart sosiolab-web >> "$log" 2>&1
    fi
    echo 'Perbaikan ID belum selesai; release sebelumnya dipertahankan/dipulihkan. Jangan kirim log privat.'
    exit 1
}
trap rollback ERR HUP INT TERM
python3 - "$stage" <<'PY'
import hashlib,json,pathlib,sys
s=pathlib.Path(sys.argv[1]);a=json.loads((s/'root-audit-report.json').read_text())
for f in a['nginx_configs']:
    if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
assert json.loads((s/'oauth-diagnostics-report.json').read_text())['diagnostics_active'] is True
PY
cp -a "$old" "$new"
install -o root -g root -m 0644 "$source" "$new/packages/providers/threads.ts"
[[ "$(sha256sum "$new/packages/providers/threads.ts" | cut -d' ' -f1)" == "$2" ]]
cd "$new"
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/deploy-preflight.ts >> "$log" 2>&1
[[ ! -e /opt/sosiolab/current.next && ! -L /opt/sosiolab/current.next ]]
ln -s "$new" /opt/sosiolab/current.next
switched=true
mv -Tf /opt/sosiolab/current.next /opt/sosiolab/current
systemctl restart sosiolab-web >> "$log" 2>&1
ready=false
for _ in {1..30};do
    status="$(curl --silent --output /dev/null --write-out '%{http_code}' --connect-timeout 2 --max-time 3 -H 'Host: sosial.botmoni.com' http://127.0.0.1:4310/health || true)"
    if [[ "$status" == 200 ]];then ready=true;break;fi
    sleep 1
done
[[ "$ready" == true ]]
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/deploy-preflight.ts >> "$log" 2>&1
python3 - "$stage" "$2" <<'PY'
import json,os,pathlib,pwd,sys
s=pathlib.Path(sys.argv[1]);r={'id_fix_active':True,'release':'/opt/sosiolab/releases/20261024-threads-id-fix','source_sha256':sys.argv[2],'publishing_paused':True,'schema_changed':False,'secret_changed':False,'old_publisher_changed':False}
fd=os.open(s/'threads-id-fix-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);owner=pwd.getpwnam('moni');os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
trap - ERR HUP INT TERM
echo 'Perbaikan pembacaan ID aktif khusus SosioLab. Publishing tetap dijeda.'
