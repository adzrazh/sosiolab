#!/usr/bin/env bash
# Scoped source/client release update. No env/key/schema/old-publisher changes.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
archive="$stage/threads-maintenance-20261024.tar.gz"
[[ -f "$archive" && ! -L "$archive" && "$(sha256sum "$archive" | cut -d' ' -f1)" == "$2" ]]
if [[ -e "$stage/threads-maintenance-report.json" ]]; then echo 'Pembaruan koneksi sudah dicatat; periksa report, jangan ulang.';exit 0;fi
old=/opt/sosiolab/releases/20261024-threads-app-binding
new=/opt/sosiolab/releases/20261024-threads-maintenance
[[ "$(readlink -f /opt/sosiolab/current)" == "$old" && ! -e "$new" && ! -L "$new" ]]
systemctl is-active --quiet sosiolab-web
private="$(mktemp -d /root/sosiolab-threads-maintenance.XXXXXXXX)"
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
    echo 'Pembaruan koneksi belum selesai; release sebelumnya dipertahankan/dipulihkan. Jangan kirim log privat.'
    exit 1
}
trap rollback ERR HUP INT TERM
python3 - "$stage" "$archive" "$private" <<'PY'
import hashlib,json,pathlib,re,sys,tarfile
s,archive,private=map(pathlib.Path,sys.argv[1:]);old=pathlib.Path('/opt/sosiolab/releases/20261024-threads-app-binding')
audit=json.loads((s/'root-audit-report.json').read_text())
for f in audit['nginx_configs']:
    if 'sha256' in f:assert hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()==f['sha256']
source={'packages/providers/threads-credentials.ts','packages/providers/threads-oauth.ts','packages/domain/connections.ts','packages/domain/connections-types.ts','apps/web/client/LiveConnections.tsx','apps/web/client/Accounts.tsx','apps/web/client/Panel.tsx'}
with tarfile.open(archive,'r:gz') as t:
    members=t.getmembers();names=[f.name for f in members]
    assert len(names)==len(set(names)) and 'threads-maintenance-manifest.json' in names
    assert all(f.isfile() and 0<=f.size<=5*1024*1024 for f in members) and sum(f.size for f in members)<10*1024*1024
    manifest=json.load(t.extractfile('threads-maintenance-manifest.json'))
    assert manifest['base_release']==str(old) and manifest['new_release']=='/opt/sosiolab/releases/20261024-threads-maintenance'
    expected=set(manifest['new_hashes'])
    assert expected==set(names)-{'threads-maintenance-manifest.json'}
    assert source.issubset(expected) and 'dist/client/index.html' in expected
    assert all(n in source or n=='dist/client/index.html' or re.fullmatch(r'dist/client/assets/index-[A-Za-z0-9_-]+\.(js|css)',n) for n in expected)
    assert set(manifest['base_hashes'])==source-{'packages/providers/threads-credentials.ts'}|{'dist/client/index.html'}
    for n,digest in manifest['base_hashes'].items():assert hashlib.sha256((old/n).read_bytes()).hexdigest()==digest
    assert not (old/'packages/providers/threads-credentials.ts').exists()
    for n in expected:
        data=t.extractfile(n).read();assert hashlib.sha256(data).hexdigest()==manifest['new_hashes'][n]
        dest=private/'patch'/n;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data);dest.chmod(0o644)
    (private/'manifest.json').write_text(json.dumps(manifest))
PY
cp -a "$old" "$new"
python3 - "$private" "$new" <<'PY'
import hashlib,json,pathlib,sys
p,d=map(pathlib.Path,sys.argv[1:]);manifest=json.loads((p/'manifest.json').read_text())
assert d.resolve()==pathlib.Path('/opt/sosiolab/releases/20261024-threads-maintenance')
for n,digest in manifest['new_hashes'].items():
    dest=d/n;assert not dest.is_symlink()
    dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes((p/'patch'/n).read_bytes());dest.chmod(0o644)
    assert hashlib.sha256(dest.read_bytes()).hexdigest()==digest
PY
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
python3 - "$stage" <<'PY'
import json,os,pathlib,pwd,sys
s=pathlib.Path(sys.argv[1]);r={'maintenance_active':True,'release':'/opt/sosiolab/releases/20261024-threads-maintenance','publishing_paused':True,'schema_changed':False,'secret_changed':False,'old_publisher_changed':False}
fd=os.open(s/'threads-maintenance-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:
    json.dump(r,f,indent=2);owner=pwd.getpwnam('moni');os.fchown(f.fileno(),owner.pw_uid,owner.pw_gid)
PY
trap - ERR HUP INT TERM
echo 'Pembaruan koneksi aktif khusus SosioLab. Tidak ada perubahan secret, schema, atau publisher lama.'
