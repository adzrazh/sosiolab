#!/usr/bin/env bash
# Unprivileged staging only. No apt install, service, /opt or nginx mutation.
set -euo pipefail
umask 077
[[ "${EUID}" != 0 && "$(id -un)" == moni ]] || exit 1
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]] || exit 1
[[ -f "$stage/root-audit-report.json" ]] || { echo 'Root audit required.'; exit 1; }
python3 - "$stage/root-audit-report.json" <<'PY'
import json,sys
r=json.load(open(sys.argv[1]))
assert r['effective_uid']==0 and r['nginx_validation']=='valid'
assert not any(r['reserved_paths_exist'].values())
PY
mkdir -m 0700 "$stage/runtime-build"
cd "$stage/runtime-build"
download() { curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 180 --max-filesize 60000000 --output "$2" "$1"; }
download https://nodejs.org/dist/v24.22.1/SHASUMS256.txt node-sha256.txt
download https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-x64.tar.xz node-v24.22.1-linux-x64.tar.xz
awk '$2=="node-v24.22.1-linux-x64.tar.xz" {print}' node-sha256.txt > node-selected.sha256
[[ "$(wc -l < node-selected.sha256)" == 1 ]] || exit 1
sha256sum -c node-selected.sha256
tar -xJf node-v24.22.1-linux-x64.tar.xz
./node-v24.22.1-linux-x64/bin/node --version

download https://ftp.postgresql.org/pub/source/v16.15/postgresql-16.15.tar.bz2.sha256 pg.sha256
download https://ftp.postgresql.org/pub/source/v16.15/postgresql-16.15.tar.bz2 postgresql-16.15.tar.bz2
sha256sum -c pg.sha256
tar -xjf postgresql-16.15.tar.bz2
# Download/extract a matching development header only; dpkg is not installing it.
apt-get download 'zlib1g-dev=1:1.2.11.dfsg-2ubuntu9.2' > zlib-download.txt 2>&1
mapfile -t debs < <(find . -maxdepth 1 -type f -name 'zlib1g-dev_*_amd64.deb')
[[ "${#debs[@]}" == 1 ]] || exit 1
dpkg-deb -x "${debs[0]}" zlib-header
cd postgresql-16.15
CPPFLAGS="-I$stage/runtime-build/zlib-header/usr/include" \
LDFLAGS="-L$stage/runtime-build/zlib-header/usr/lib/x86_64-linux-gnu" \
nice -n 19 ./configure --prefix=/opt/sosiolab/postgresql/16.15 --without-readline --without-icu > ../postgres-configure.txt 2>&1
nice -n 19 make -j1 > ../postgres-build.txt 2>&1
nice -n 19 make install DESTDIR="$stage/runtime-build/pg-root" > ../postgres-install.txt 2>&1
"$stage/runtime-build/pg-root/opt/sosiolab/postgresql/16.15/bin/postgres" --version
cd "$stage"
mkdir -m 0700 release
tar -xzf sosiolab-2026-10-23T14-20-13-868Z.tar.gz -C release
cd release
PATH="$stage/runtime-build/node-v24.22.1-linux-x64/bin:$PATH" npm ci --include=dev --ignore-scripts > "$stage/runtime-build/npm-install.txt" 2>&1
PATH="$stage/runtime-build/node-v24.22.1-linux-x64/bin:$PATH" node --import tsx -e "import sharp from 'sharp'; await sharp({create:{width:1,height:1,channels:3,background:'white'}}).webp().toBuffer(); console.log('sharp runtime passed')"
printf '%s\n' 'Runtime staging ready; no system packages/services changed.'
