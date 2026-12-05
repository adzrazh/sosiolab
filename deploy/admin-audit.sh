#!/usr/bin/env bash
# Phase 1 only: private backup and bounded audit, no installation/reload/restart.
set -euo pipefail
umask 077
[[ "${EUID}" == 0 && "${SUDO_USER:-}" == moni ]] || { echo 'Run through sudo as moni.'; exit 1; }
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]] || { echo 'Unexpected staging path.'; exit 1; }
[[ ! -L "$stage/audit-readonly.py" && -f "$stage/audit-readonly.py" ]] || exit 1
expected="${1:-}"
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || exit 1
backup="$(mktemp -d /root/sosiolab-preinstall.XXXXXXXX)"
install -m 0600 -o root -g root "$stage/audit-readonly.py" "$backup/audit-readonly.py"
actual="$(sha256sum "$backup/audit-readonly.py")"
[[ "${actual%% *}" == "$expected" ]] || { echo 'Audit checksum mismatch; stopped.'; exit 1; }
tar --acls --xattrs -cpf "$backup/nginx-config.tar" -C / etc/nginx
sha256sum "$backup/nginx-config.tar" > "$backup/nginx-config.tar.sha256"
python3 "$backup/audit-readonly.py" > "$backup/root-audit.json"
if nginx -t > "$backup/nginx-validation.txt" 2>&1; then
    printf '%s\n' 'valid' > "$backup/nginx-validation.status"
else
    printf '%s\n' 'invalid' > "$backup/nginx-validation.status"
fi
# Publish only bounded metadata into a new private report; never raw config/logs.
python3 - "$backup" "$stage" <<'PY'
import json, os, pathlib, pwd, sys
backup, stage = map(pathlib.Path, sys.argv[1:])
report = json.loads((backup / 'root-audit.json').read_text())
report['private_backup_directory'] = str(backup)
report['nginx_validation'] = (backup / 'nginx-validation.status').read_text().strip()
report['package_policy'] = 'not_changed'
target = stage / 'root-audit-report.json'
fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, 'w') as output:
    json.dump(report, output, indent=2)
    account = pwd.getpwnam('moni')
    os.fchown(output.fileno(), account.pw_uid, account.pw_gid)
PY
printf '%s\n' 'Audit admin dan backup konfigurasi selesai. Tidak ada install/reload/restart.'
printf '%s\n' "Backup privat: $backup" "Report metadata: $stage/root-audit-report.json"
