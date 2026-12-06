"""Owner-TTY disk/failed-backup audit; no restart, backup, migration or deletion."""
import ast
import shlex
import subprocess
import sys

AUDIT = r'''
import os,pathlib,stat,json,subprocess,re,grp
assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and os.isatty(0)
filesystem=os.statvfs('/var/lib/sosiolab')
report={'application_read_only':True,'disk_available_bytes':filesystem.f_bavail*filesystem.f_frsize,'disk_free_bytes_including_reserved':filesystem.f_bfree*filesystem.f_frsize,'current':str(pathlib.Path('/opt/sosiolab/current').resolve()),'usage':[],'backup_failures':[]}
roots=['/var/lib/sosiolab','/opt/sosiolab','/home/moni/sosiolab-invitations']
p=subprocess.run(['du','-x','-B1','--max-depth=1',*roots],capture_output=True,text=True,timeout=180)
for line in p.stdout.splitlines():
 parts=line.split('\t',1)
 if len(parts)==2 and parts[0].isdigit():report['usage'].append({'path':parts[1],'bytes':int(parts[0])})
report['usage_complete']=p.returncode==0
private=pathlib.Path('/var/lib/sosiolab/operations/backup-private')
for run in sorted(private.glob('run.*'),key=lambda p:p.stat().st_mtime,reverse=True)[:5]:
 item={'run':run.name,'mtime':run.stat().st_mtime,'categories':[]}
 error=run/'private-errors.txt'
 if error.is_file() and not error.is_symlink():
  with error.open('rb') as stream:
   stream.seek(max(0,error.stat().st_size-16384));text=stream.read(16384).decode('utf-8',errors='replace')
  for label,needle in [('disk_full','No space left'),('disk_full_code','ENOSPC'),('permission_denied','Permission denied'),('missing_file','No such file')]:
   if needle.lower() in text.lower():item['categories'].append(label)
  for line in text.splitlines():
   try:v=json.loads(line)
   except ValueError:continue
   if not isinstance(v,dict):continue
   if v.get('backup_phase') in ['runtime','snapshot','restore','primary_auth','summary']:item['backup_phase']=v['backup_phase']
   if v.get('reason') in ['permission_denied','already_exists','missing_object','unconfirmed']:item['reason']=v['reason']
 report['backup_failures'].append(item)
j=subprocess.run(['journalctl','-u','sosiolab-operations-backup.service','-n','80','--no-pager','-o','cat'],capture_output=True,text=True,timeout=20)
report['journal_categories']=[]
for label,needle in [('disk_full','No space left'),('permission_denied','Permission denied'),('missing_file','No such file'),('assertion','AssertionError')]:
 if needle.lower() in j.stdout.lower():report['journal_categories'].append(label)
# Inventory artifacts only. No bytes from media, dumps, credentials or DB are read.
backup=pathlib.Path('/var/lib/sosiolab/backups')
generations={}
for p in backup.iterdir():
 if p.is_symlink():continue
 match=re.fullmatch(r'(sosiolab-[\dT-]+)(\.dump|\.manifest\.json|\.media)',p.name)
 if not match:continue
 name,suffix=match.groups();item=generations.setdefault(name,{'generation':name,'has_manifest':False,'dump_bytes':0,'media_bytes':0,'mtime':p.stat().st_mtime})
 if suffix=='.manifest.json':item['has_manifest']=True
 if suffix=='.dump':item['dump_bytes']=p.stat().st_size
 if suffix=='.media':
  d=subprocess.run(['du','-x','-B1','-s',str(p)],capture_output=True,text=True,timeout=120)
  if d.returncode==0:item['media_bytes']=int(d.stdout.split()[0])
report['plaintext_generations']=sorted(generations.values(),key=lambda r:r['mtime'])
report['deletions_performed']=0
destination=pathlib.Path('/var/lib/sosiolab/operations/invitations-disk-audit.json')
assert destination.parent.resolve()==destination.parent and not destination.is_symlink()
temporary=destination.with_suffix('.audit-tmp');assert not temporary.exists() and not temporary.is_symlink()
fd=os.open(temporary,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o640)
with os.fdopen(fd,'w') as f:json.dump(report,f,indent=2);os.fchmod(f.fileno(),0o640);os.fchown(f.fileno(),0,grp.getgrnam('moni').gr_gid)
temporary.replace(destination)
print('Audit disk selesai. Tidak ada file aplikasi/data yang dihapus, layanan direstart, backup dibuat atau migrasi dijalankan. Minta agen membaca laporan aman.')
'''


def main():
    assert sys.argv[1:] in [[],['--check']]
    ast.parse(AUDIT)
    if sys.argv[1:]:
        print('Audit root terverifikasi sintaksnya. Tidak ada SSH/sudo atau perubahan produksi.');return
    assert sys.stdin.isatty(),'owner_terminal_required'
    print('Audit ini hanya membaca pemakaian ruang dan kategori kegagalan backup; hasil aman ditulis sebagai laporan kecil.')
    print('Masukkan sudo langsung di terminal. Tidak ada penghapusan, restart atau pemasangan ulang.')
    command='sudo -- /usr/bin/python3 -c '+shlex.quote(AUDIT)
    result=subprocess.run(['ssh','-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',command],timeout=600)
    if result.returncode:raise RuntimeError('audit_unconfirmed')


if __name__=='__main__':
    try:main()
    except Exception:
        print('Audit belum terkonfirmasi. Jangan kirim password atau log privat; beri tahu agen status terminal.');raise SystemExit(1)
