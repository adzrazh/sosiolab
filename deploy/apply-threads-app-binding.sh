#!/usr/bin/env bash
# Two backend files only; no secret/environment/schema/old publisher changes.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]]
for hash in "${1:-}" "${2:-}" "${3:-}";do [[ "$hash" =~ ^[a-f0-9]{64}$ ]];done
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
protocol="$stage/threads-app-binding-protocol-20261024.ts"
gateway="$stage/threads-app-binding-gateway-20261024.ts"
[[ -f "$protocol" && ! -L "$protocol" && "$(sha256sum "$protocol" | cut -d' ' -f1)" == "$2" ]]
[[ -f "$gateway" && ! -L "$gateway" && "$(sha256sum "$gateway" | cut -d' ' -f1)" == "$3" ]]
if [[ -e "$stage/threads-app-binding-report.json" ]];then echo 'Patch sudah dicatat. Periksa report; jangan ulang.';exit 0;fi
old=/opt/sosiolab/releases/20261024-threads-id-fix
new=/opt/sosiolab/releases/20261024-threads-app-binding
[[ "$(readlink -f /opt/sosiolab/current)" == "$old" && ! -e "$new" && ! -L "$new" ]]
[[ "$(sha256sum "$old/packages/providers/threads.ts" | cut -d' ' -f1)" == 1a115444d98b129dc61c2ea4b612f673f92463f7f49032395e5354e3b42b3aa2 ]]
[[ "$(sha256sum "$old/packages/providers/threads-oauth.ts" | cut -d' ' -f1)" == 0f5f37db696b98f1df69c139313c2c61c89e948c90f65fe56413c45ce16930d0 ]]
systemctl is-active --quiet sosiolab-web
private="$(mktemp -d /root/sosiolab-threads-app-binding.XXXXXXXX)"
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
    echo 'Patch belum selesai; release sebelumnya dipertahankan/dipulihkan. Jangan kirim log privat.'
    exit 1
}
trap rollback ERR HUP INT TERM
python3 - "$stage" <<'PY'
import hashlib,json,pathlib,sys
s=pathlib.Path(sys.argv[1]);a=json.loads((s/'root-audit-report.json').read_text())
for f in a['nginx_configs']:
    if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
assert json.loads((s/'threads-id-fix-report.json').read_text())['id_fix_active'] is True
PY
cp -a "$old" "$new"
install -o root -g root -m 0644 "$protocol" "$new/packages/providers/threads.ts"
install -o root -g root -m 0644 "$gateway" "$new/packages/providers/threads-oauth.ts"
[[ "$(sha256sum "$new/packages/providers/threads.ts" | cut -d' ' -f1)" == "$2" ]]
[[ "$(sha256sum "$new/packages/providers/threads-oauth.ts" | cut -d' ' -f1)" == "$3" ]]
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
python3 - "$stage" "$2" "$3" <<'PY'
import json,os,pathlib,pwd,sys
s=pathlib.Path(sys.argv[1]);r={'app_binding_active':True,'release':'/opt/sosiolab/releases/20261024-threads-app-binding','protocol_sha256':sys.argv[2],'gateway_sha256':sys.argv[3],'publishing_paused':True,'schema_changed':False,'secret_changed':False,'old_publisher_changed':False}
fd=os.open(s/'threads-app-binding-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);owner=pwd.getpwnam('moni');os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
trap - ERR HUP INT TERM
echo 'Patch kontrak Threads aktif khusus SosioLab. Publishing tetap dijeda.'
