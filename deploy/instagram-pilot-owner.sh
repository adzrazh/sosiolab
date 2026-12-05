#!/usr/bin/env bash
# Only the owner's authenticated TTY may run this bounded pilot package.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni && -t 0 ]]
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" == /home/moni/sosiolab-stage-20261023-142739 ]]
mode="${1:-}";[[ "$mode" == prepare || "$mode" == activate ]]
[[ "${2:-}" =~ ^[a-f0-9]{64}$ && "${3:-}" =~ ^[a-f0-9]{64}$ && "${4:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "$(sha256sum "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$2" ]]
[[ -f "$stage/instagram-pilot-admin.py" && ! -L "$stage/instagram-pilot-admin.py" && "$(sha256sum "$stage/instagram-pilot-admin.py" | cut -d' ' -f1)" == "$3" ]]
[[ -f "$stage/instagram-pilot-20261026.tar.gz" && ! -L "$stage/instagram-pilot-20261026.tar.gz" && "$(sha256sum "$stage/instagram-pilot-20261026.tar.gz" | cut -d' ' -f1)" == "$4" ]]
[[ -d /var/lib/sosiolab/operations && ! -L /var/lib/sosiolab/operations && "$(stat -c %U /var/lib/sosiolab/operations)" == root ]]
[[ ! -L /var/lib/sosiolab/operations/instagram-pilot.lock ]]
exec 9>/var/lib/sosiolab/operations/instagram-pilot.lock
flock -n 9
private="$(mktemp -d /root/sosiolab-instagram-pilot.XXXXXXXX)"
install -m 0600 "$stage/instagram-pilot-admin.py" "$private/admin.py"
install -m 0600 "$stage/instagram-pilot-20261026.tar.gz" "$private/payload.tar.gz"
[[ "$(sha256sum "$private/admin.py" | cut -d' ' -f1)" == "$3" && "$(sha256sum "$private/payload.tar.gz" | cut -d' ' -f1)" == "$4" ]]
python3 "$private/admin.py" "$mode" "$private/payload.tar.gz" "$private"
