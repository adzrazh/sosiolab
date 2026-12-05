#!/usr/bin/env bash
# Root systemd job, installed from the verified SosioLab release only.
set -euo pipefail
umask 077
[[ "$EUID" == 0 ]]
/usr/bin/python3 /opt/sosiolab/current/deploy/verify-operations-release.py "${BASH_SOURCE[0]}"
exec 9>/var/lib/sosiolab/private/operations-backup.lock
flock -n 9 || exit 0
generation="$(date -u +%Y%m%dT%H%M%SZ)"
step=workspace
private=''
failed(){
 trap - ERR
 python3 - "$step" "$private" <<'PY'
import json,pathlib,sys
phase,private=sys.argv[1:];allowed=['workspace','snapshot_restore','summary','encrypt_data','encrypt_vault','publish_report','receipt']
r={'completed':False,'phase':phase if phase in allowed else 'unconfirmed','reason':'unconfirmed'}
if private:
 p=pathlib.Path(private)/'private-errors.txt'
 if p.is_file() and not p.is_symlink():
  for line in p.read_text(errors='replace')[-8192:].splitlines():
   try:v=json.loads(line)
   except ValueError:continue
   if not isinstance(v,dict):continue
   if v.get('backup_phase') in ['runtime','snapshot','restore','primary_auth','summary']:r['backup_phase']=v['backup_phase']
   if v.get('reason') in ['permission_denied','already_exists','missing_object','unconfirmed']:r['reason']=v['reason']
p=pathlib.Path('/var/lib/sosiolab/operations/backup-status.json');assert not p.is_symlink()
t=p.with_suffix('.tmp');assert not t.is_symlink();t.write_text(json.dumps(r));t.chmod(0o644);t.replace(p)
PY
 echo 'Backup SosioLab belum lulus; kategori aman tersedia. Detail privat tidak dicetak.'
 exit 1
}
trap failed ERR
install -d -m 0700 -o root -g root /var/lib/sosiolab/operations/backup-private
private="$(mktemp -d /var/lib/sosiolab/operations/backup-private/run.XXXXXXXX)"
cd /opt/sosiolab/current
step=snapshot_restore
/usr/sbin/runuser -u sosiolab -- /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/operations-backup.ts > "$private/summary.json" 2> "$private/private-errors.txt"
step=summary
base="$(python3 - "$private/summary.json" <<'PY'
import json,re,sys
r=json.load(open(sys.argv[1]));assert (r['restore_tables'],r['schema']) in [(39,'011_threads_operations.sql'),(41,'012_instagram_connections.sql'),(42,'013_instagram_images.sql'),(43,'014_instagram_media_fetch.sql'),(46,'015_instagram_worker.sql'),(49,'016_instagram_routine.sql'),(52,'017_facebook_connections.sql'),(53,'018_instagram_formats.sql'),(55,'019_threads_media.sql'),(55,'020_owner_scheduled_publishing.sql'),(55,'021_facebook_reels.sql'),(55,'022_resumable_video_upload.sql'),(57,'023_invited_workspaces.sql')] and r['main_mfa_after_restore']=='valid'
assert re.fullmatch(r'sosiolab-[\dT-]+\.manifest\.json',r['manifest'])
print(r['manifest'].removesuffix('.manifest.json'))
PY
)"
age=/opt/sosiolab/backup-tools/age/age
day="$(date -u +%Y%m%d)"
step=encrypt_data
tar -cf - -C /var/lib/sosiolab/backups -- "$base.dump" "$base.manifest.json" "$base.media" | "$age" -R /etc/sosiolab/backup-recipients/data.txt -o "$private/sosiolab-data-$day.tar.age" 2>> "$private/private-errors.txt"
vault_files=(sosiolab.env keys/provider-keyring.json keys/threads-app-secret)
if [[ -f /etc/sosiolab/keys/operation-notification.json ]];then vault_files+=(keys/operation-notification.json);fi
instagram_secret=false
if [[ -e /etc/sosiolab/keys/instagram-app-secret ]];then
 [[ -f /etc/sosiolab/keys/instagram-app-secret && ! -L /etc/sosiolab/keys/instagram-app-secret ]]
 vault_files+=(keys/instagram-app-secret);instagram_secret=true
fi
facebook_secret=false
if [[ -e /etc/sosiolab/keys/facebook-app-secret ]];then
 [[ -f /etc/sosiolab/keys/facebook-app-secret && ! -L /etc/sosiolab/keys/facebook-app-secret ]]
 python3 - "$private/summary.json" <<'PY'
import json,pathlib,pwd,stat,sys
r=json.load(open(sys.argv[1]));assert (r['restore_tables'],r['schema']) in [(52,'017_facebook_connections.sql'),(53,'018_instagram_formats.sql'),(55,'019_threads_media.sql'),(55,'020_owner_scheduled_publishing.sql'),(55,'021_facebook_reels.sql'),(55,'022_resumable_video_upload.sql'),(57,'023_invited_workspaces.sql')]
p=pathlib.Path('/etc/sosiolab/keys/facebook-app-secret');s=p.lstat();assert stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode)==0o600 and s.st_uid==pwd.getpwnam('sosiolab').pw_uid
PY
 vault_files+=(keys/facebook-app-secret);facebook_secret=true
fi
step=encrypt_vault
tar -cf - -C /etc/sosiolab -- "${vault_files[@]}" | "$age" -R /etc/sosiolab/backup-recipients/vault.txt -o "$private/sosiolab-vault-$day.tar.age" 2>> "$private/private-errors.txt"
step=publish_report
python3 - "$private" "$generation" "$base" "$instagram_secret" "$facebook_secret" <<'PY'
import grp,hashlib,json,os,pathlib,re,shutil,sys
p=pathlib.Path(sys.argv[1]);generation,base,instagram_secret,facebook_secret=sys.argv[2:];assert re.fullmatch(r'\d{8}T\d{6}Z',generation)
root=pathlib.Path('/var/lib/sosiolab/operations-backups');assert root.is_dir() and not root.is_symlink() and root.stat().st_uid==0
out=root/generation;out.mkdir(mode=0o750);out.chmod(0o750);gid=grp.getgrnam('moni').gr_gid;os.chown(out,0,gid)
r=json.loads((p/'summary.json').read_text());r['generation']=generation;r['encrypted_files']={}
r['instagram_secret_included']=instagram_secret=='true'
r['facebook_secret_included']=facebook_secret=='true'
for src in p.glob('*.tar.age'):
 assert src.is_file() and not src.is_symlink();dest=out/src.name
 data=src.read_bytes();r['encrypted_files'][src.name]=hashlib.sha256(data).hexdigest();dest.write_bytes(data);dest.chmod(0o640);os.chown(dest,0,gid)
assert len(r['encrypted_files'])==2
(out/'backup-report.json').write_text(json.dumps(r,indent=2));(out/'backup-report.json').chmod(0o640);os.chown(out/'backup-report.json',0,gid)
latest=root/'latest.json.tmp';latest.write_text(json.dumps(r,indent=2));latest.chmod(0o640);os.chown(latest,0,gid);latest.replace(root/'latest.json')
# Remove only this completed plaintext generation inside the dedicated backup root.
broot=pathlib.Path('/var/lib/sosiolab/backups');assert broot.is_dir() and not broot.is_symlink()
for suffix in ['.dump','.manifest.json','.media']:
 f=broot/(base+suffix);assert f.parent.resolve()==broot.resolve() and not f.is_symlink()
 if f.is_dir():shutil.rmtree(f)
 else:f.unlink()
PY
# Root reads the report, then passes only non-secret metadata to the DB helper via stdin.
step=receipt
python3 - "/var/lib/sosiolab/operations-backups/$generation/backup-report.json" <<'PY' | /opt/sosiolab/runtime/bin/node --env-file=/etc/sosiolab/sosiolab.env --import tsx scripts/operations-receipt.ts backup
import json,sys
r=json.load(open(sys.argv[1]));print(json.dumps(r))
PY
python3 - "$generation" <<'PY'
import json,pathlib,sys
p=pathlib.Path('/var/lib/sosiolab/operations/backup-status.json');assert not p.is_symlink();t=p.with_suffix('.tmp');assert not t.is_symlink()
t.write_text(json.dumps({'completed':True,'generation':sys.argv[1]}));t.chmod(0o644);t.replace(p)
PY
echo 'Backup terenkripsi dan restore scratch sesuai schema lulus. Salinan offsite menunggu verifikasi PC.'
