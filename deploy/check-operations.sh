#!/usr/bin/env bash
# Read-only legacy verification plus signed offsite receipt intake. No legacy mutation.
set -euo pipefail
umask 077
[[ "$EUID" == 0 ]]
/usr/bin/python3 /opt/sosiolab/current/deploy/verify-operations-release.py "${BASH_SOURCE[0]}"
exec 9>/var/lib/sosiolab/operations/check.lock
flock -n 9 || exit 0
root=/var/lib/sosiolab/operations
[[ -d "$root" && ! -L "$root" && "$(stat -c %U "$root")" == root ]]
tmp="$(mktemp -d "$root/check.XXXXXXXX")"
trap 'rm -f -- "$tmp/fence.json" "$tmp/summary.json"; rmdir -- "$tmp"' EXIT
if /usr/sbin/runuser -u moni -- python3 -B /opt/sosiolab/pilot/20261024-1400/deploy/legacy-threads-fence.py verify-ack > "$tmp/fence.json";then
 python3 - "$tmp" "$root" <<'PY'
import hashlib,json,pathlib,sys
p,root=map(pathlib.Path,sys.argv[1:]);data=(p/'fence.json').read_bytes();r=json.loads(data)
assert r['fenced'] is True and r['acknowledged'] is True and r['unresolved']==0 and r['published']==14
assert r['history_sha256']=='46fb4a6ecdacf118666a842243a6578559ff921794819b2c3d69a04905c9494b'
for name,sha in [('threadsWorker.js','0dbe4ca79fb72477f70449700951c5adedbea52565c1c670bbf26f66fea02086'),('threadsStore.js','1083fc47dd9c88a6842df626176fa303cb36ce015ea4ca9fbf50c1ab8f42b882')]:
 source=pathlib.Path('/home/moni/botmoni/BotMoni/src/services')/name
 assert source.is_file() and not source.is_symlink() and hashlib.sha256(source.read_bytes()).hexdigest()==sha
summary={'verified':True,'provider_id':'29205364892481524','checked_at':r['checked_at'],'sha256':hashlib.sha256(data).hexdigest()}
f=root/'legacy-fence.json.tmp';f.write_text(json.dumps(summary));f.chmod(0o644);f.replace(root/'legacy-fence.json')
PY
fi
cd /opt/sosiolab/current
receipt_root=/home/moni/sosiolab-stage-20261023-142739/operations-receipts
[[ -d "$receipt_root" && ! -L "$receipt_root" ]]
for receipt in "$receipt_root"/*.json;do
 [[ -e "$receipt" ]] || continue
 name="$(basename "$receipt")"
 [[ "$name" =~ ^[0-9]{8}T[0-9]{6}Z.json$ && -f "$receipt" && ! -L "$receipt" && "$(stat -c %s "$receipt")" -le 16384 ]] || continue
 [[ ! -e "$root/receipt-$name" ]] || continue
 if /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/operations-receipt.ts offsite < "$receipt";then
  install -m 0600 "$receipt" "$root/receipt-$name"
 fi
done
