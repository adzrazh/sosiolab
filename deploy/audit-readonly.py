#!/usr/bin/env python3
"""Bounded host metadata only: never emit config bodies, argv, env or private keys."""
import glob
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess


def command(args):
    try:
        result = subprocess.run(args, capture_output=True, text=True, timeout=15, check=False)
        return {"code": result.returncode, "output": result.stdout.strip()[:16000]}
    except (OSError, subprocess.TimeoutExpired):
        return {"code": None, "output": "unavailable"}


pending = ["/etc/nginx/nginx.conf"]
seen = set()
configs = []
while pending and len(seen) < 100:
    name = pending.pop(0)
    path = pathlib.Path(name)
    if name in seen:
        continue
    seen.add(name)
    try:
        # Module links can point outside /etc/nginx: inventory without reading them.
        if not path.resolve().is_relative_to("/etc/nginx"):
            configs.append({"path": name, "skipped": "outside_nginx_tree"})
            continue
        data = path.read_bytes()
        if len(data) > 1024 * 1024:
            raise ValueError("oversized")
        content = re.sub(r"(?m)#.*$", "", data.decode("utf-8"))
        hosts = []
        for group in re.findall(r"\bserver_name\s+([^;]+);", content):
            hosts.extend(h for h in group.split() if re.fullmatch(r"[a-zA-Z0-9_*.-]{1,253}", h))
        configs.append({"path": name, "resolved": str(path.resolve()), "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "server_names": sorted(set(hosts))})
        for include in re.findall(r"\binclude\s+([^;]+);", content):
            include = include.strip().strip('"')
            pattern = include if include.startswith("/") else "/etc/nginx/" + include
            if pattern.startswith("/etc/nginx/") and "$" not in pattern:
                pending.extend(sorted(glob.glob(pattern)))
    except (OSError, ValueError, UnicodeError):
        configs.append({"path": name, "readable": False})

listeners = command(["ss", "-ltnH"])
listener_addresses = []
if listeners["code"] == 0:
    listener_addresses = sorted(set(line.split()[3] for line in listeners["output"].splitlines() if len(line.split()) >= 4))
paths = ["/opt/sosiolab", "/etc/sosiolab", "/var/lib/sosiolab", "/etc/systemd/system/sosiolab-web.service", "/etc/systemd/system/sosiolab-postgres.service", "/etc/nginx/sites-available/sosial.botmoni.com", "/etc/nginx/sites-enabled/sosial.botmoni.com", "/etc/letsencrypt/live/sosial.botmoni.com"]
report = {
    "effective_uid": os.geteuid(),
    "architecture": command(["uname", "-m"])["output"],
    "nginx_configs": configs,
    "listeners": listener_addresses,
    "services": command(["systemctl", "list-units", "--type=service", "--state=running", "--no-legend", "--no-pager"]),
    "tools": {name: shutil.which(name) for name in ["certbot", "nginx", "psql", "docker", "gpg", "curl", "tar", "xz"]},
    "reserved_paths_exist": {name: os.path.lexists(name) for name in paths},
    "postgres_packages": command(["dpkg-query", "-W", "-f=${Package} ${Version}\n", "postgresql*", "libpq*"]),
    "root_firewall": command(["ufw", "status"]) if os.geteuid() == 0 else {"code": None, "output": "requires_admin"},
}
print(json.dumps(report, indent=2))
