#!/usr/bin/env bash
# Interactive owner bootstrap. Provisioning is encrypted to the owner's PC key.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${SUDO_USER:-}" == moni ]] || exit 1
stage="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
[[ "$stage" =~ ^/home/moni/sosiolab-stage-[0-9]{8}-[0-9]{6}$ ]] || exit 1
[[ -f "$stage/install-report.json" && -f "$stage/owner-enrollment-public.pem" ]]
[[ ! -e "$stage/owner-enrollment.encrypted.json" ]]
if systemctl is-active --quiet sosiolab-web; then echo 'Private web already active; review required.'; exit 1; fi
node=/opt/sosiolab/runtime/bin/node
cd /opt/sosiolab/current
counts="$(runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env --import tsx --input-type=module -e "import {createPool} from './packages/database/index.ts';const p=createPool();try{const r=await p.query('SELECT (SELECT count(*) FROM users)::int AS owners,(SELECT count(*) FROM owner_mfa)::int AS factors');console.log(r.rows[0].owners+':'+r.rows[0].factors);}finally{await p.end();}")"
[[ "$counts" == 0:0 || "$counts" == 1:0 ]] || { echo 'Unexpected owner/MFA state; no change.'; exit 1; }
if [[ "$counts" == 0:0 ]]; then
    echo 'Buat login owner baru. Gunakan email kamu dan password baru khusus SosioLab.'
    runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/owner.ts setup
fi
install -o root -g root -m 0644 "$stage/private-enrollment-envelope.mjs" /opt/sosiolab/bin/private-enrollment-envelope.mjs
install -o root -g root -m 0644 "$stage/owner-enrollment-public.pem" /etc/sosiolab/owner-enrollment-public.pem
cleanup() {
    if [[ -n "${watcher:-}" ]]; then kill "$watcher" 2>/dev/null || true; wait "$watcher" 2>/dev/null || true; fi
    if [[ -f "$stage/owner-enrollment.encrypted.json" && ! -L "$stage/owner-enrollment.encrypted.json" ]]; then rm -- "$stage/owner-enrollment.encrypted.json"; fi
}
trap cleanup EXIT
"$node" --input-type=module - "$stage" <<'JS' &
import {readFile,readdir,writeFile,chown} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {sealEnrollment} from '/opt/sosiolab/bin/private-enrollment-envelope.mjs';
const stage=process.argv[2],directory='/var/lib/sosiolab/private',publicKey=await readFile('/etc/sosiolab/owner-enrollment-public.pem','utf8');
for(let count=0;count<900;count++){
 const files=(await readdir(directory)).filter(n=>/^mfa-enrollment-[a-f0-9-]+\.txt$/.test(n));
 if(files.length>1)throw new Error('Ambiguous private enrollment');
 if(files.length===1){
  const bytes=await readFile(directory+'/'+files[0]);if(!bytes.length){await new Promise(r=>setTimeout(r,500));continue;}
  const target=stage+'/owner-enrollment.encrypted.json';
  await writeFile(target,JSON.stringify(sealEnrollment(bytes,publicKey)),{flag:'wx',mode:0o600});
  await chown(target,Number(execFileSync('id',['-u','moni'],{encoding:'utf8'}).trim()),Number(execFileSync('id',['-g','moni'],{encoding:'utf8'}).trim()));
  break;
 }
 await new Promise(r=>setTimeout(r,1000));
}
JS
watcher=$!
echo 'Sekarang pasang autentikator. Ulangi email/password owner saat diminta.'
echo 'Kunci privat akan dibuka di Notepad pada PC. Jangan salin kunci atau kode ke chat.'
runuser -u sosiolab -- "$node" --env-file=/etc/sosiolab/sosiolab.env node_modules/tsx/dist/cli.mjs scripts/owner-mfa.ts enroll
printf '%s\n' 'Owner dan MFA tersimpan. Web tetap tertutup sampai verifikasi backup dan preflight selesai.'
