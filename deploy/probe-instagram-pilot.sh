#!/usr/bin/env bash
# Read-only diagnosis of the one already reported IG publication. Owner TTY only.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
[[ "${1:-}" =~ ^[a-f0-9]{64}$ && "${2:-}" =~ ^[a-f0-9]{64}$ ]]
[[ ! -L "${BASH_SOURCE[0]}" && "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$1" ]]
source="$stage/instagram-pilot-proof.mjs"
[[ -f "$source" && ! -L "$source" && "$(sha256sum "$source" | cut -d' ' -f1)" == "$2" ]]
[[ "$(readlink -f /opt/sosiolab/current)" == /opt/sosiolab/releases/20261024-threads-operations ]]
[[ ! -e "$stage/instagram-pilot-proof-report.json" && ! -L "$stage/instagram-pilot-proof-report.json" ]]
private="$(mktemp -d /var/lib/sosiolab/private/instagram-result.XXXXXXXX)"
chmod 0755 "$private"
install -m 0644 "$source" "$private/probe.mjs"
[[ "$(sha256sum "$private/probe.mjs" | cut -d' ' -f1)" == "$2" ]]
python3 - "$stage" "$private" <<'PY'
import hashlib,json,pathlib,subprocess,sys,tarfile
s,p=map(pathlib.Path,sys.argv[1:]);root=pathlib.Path('/opt/sosiolab/current')
r=s/'instagram-pilot-activated.json';assert r.stat().st_uid==0 and r.stat().st_mode&511==0o640
a=json.loads(r.read_text());assert a['activated'] and a['offsite_verified'] and a['delivery_id']=='ff656d8e-ecf1-44d3-b733-312ae5197ef9'
archive=s/'instagram-pilot-20261026.tar.gz';assert not archive.is_symlink() and hashlib.sha256(archive.read_bytes()).hexdigest()=='804077aacd5e479460de94c64f3b481c2ae1d700143952e89fc67060d19a0fca'
with tarfile.open(archive) as t:m=json.load(t.extractfile('manifest.json'))
expected={**m['base'],**{n:m['payload'][n] for n in ['apps/worker/instagram.ts','packages/providers/instagram-media-edge.ts']}}
for n,h in expected.items():
 f=root/n;assert not f.is_symlink() and hashlib.sha256(f.read_bytes()).hexdigest()==h
units=['sosiolab-web','sosiolab-threads-worker','sosiolab-instagram-worker','sosiolab-postgres','nginx','pm2-moni']
before={u:subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip() for u in units};assert all(v.isdigit() and int(v)>0 for v in before.values())
(p/'pids.json').write_text(json.dumps(before))
PY
cd /opt/sosiolab/current
result=0
runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx "$private/probe.mjs" > "$private/result.json" 2> "$private/private-errors.txt" || result=$?
python3 - "$stage" "$private" <<'PY'
import json,os,pathlib,pwd,subprocess,sys
s,p=map(pathlib.Path,sys.argv[1:]);r=json.loads((p/'result.json').read_text())
for u,pid in json.loads((p/'pids.json').read_text()).items():assert subprocess.check_output(['systemctl','show','-p','MainPID','--value',u],text=True).strip()==pid
assert r['diagnostic_only'] and r['public_effect_requests']==0
if r['completed']:assert r['database_read_only'] and r['publishing_paused'] and r['connection_unchanged'] and 1<=r['request_count']<=2 and r['attempt_count']==1
r['protected_pids_unchanged']=True
fd=os.open(s/'instagram-pilot-proof-report.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as f:json.dump(r,f,indent=2);os.fchown(f.fileno(),0,pwd.getpwnam('moni').pw_gid);os.fchmod(f.fileno(),0o640)
PY
if [[ "$result" == 0 ]];then
 echo 'Pemeriksaan baca-saja hasil Instagram selesai. Tidak ada posting ulang atau perubahan layanan.'
else
 echo 'Pemeriksaan hasil Instagram berhenti pada gate aman. Laporan diagnosis tersedia; jangan ulangi atau kirim log privat.'
fi
exit "$result"
