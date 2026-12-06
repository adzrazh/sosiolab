"""Stage a small storage/backup repair package. No cleanup, sudo or service changes."""
import hashlib
import io
import json
import pathlib
import shlex
import subprocess
import tarfile

ROOT=pathlib.Path(__file__).resolve().parents[1]
SSH=['ssh','-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','botmoni']
sha=lambda b:hashlib.sha256(b).hexdigest()


def remote(code):
    r=subprocess.run(SSH+['python3 -'],input=code,text=True,capture_output=True,timeout=60)
    if r.returncode:raise RuntimeError('staging_or_baseline_unconfirmed')
    return json.loads(r.stdout)


def main():
    baseline=remote('''import pathlib,json,hashlib,stat
p=pathlib.Path('/opt/sosiolab/current').resolve(strict=True);assert p.parent==pathlib.Path('/opt/sosiolab/releases') and p.stat().st_uid==0
f=p/'release-proof.json';s=f.lstat();assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
raw=f.read_bytes();proof=json.loads(raw)
for name,digest in proof.items():
 q=p/name;assert not pathlib.PurePosixPath(name).is_absolute() and '..' not in pathlib.PurePosixPath(name).parts
 assert q.resolve()==q and q.stat().st_uid==0 and hashlib.sha256(q.read_bytes()).hexdigest()==digest
a=pathlib.Path('/var/lib/sosiolab/operations/invitations-disk-audit.json');s=a.lstat();assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
print(json.dumps({'base':str(p),'base_proof_sha256':hashlib.sha256(raw).hexdigest(),'audit_sha256':hashlib.sha256(a.read_bytes()).hexdigest()}))
''')
    files={name:(ROOT/name).read_bytes() for name in ['deploy/backup-operations.sh','deploy/backup-storage.py']}
    manifest={'kind':'backup-storage-recovery-v1',**baseline,'files':{n:sha(b) for n,b in files.items()}}
    directory=ROOT/'.local/backup-storage-recovery';directory.mkdir(parents=True,exist_ok=True)
    archive=directory/'candidate.tar.gz'
    with tarfile.open(archive,'w:gz') as tar:
        for name,data in [('manifest.json',json.dumps(manifest,sort_keys=True).encode()),*files.items()]:
            item=tarfile.TarInfo(name);item.size=len(data);item.mode=0o644;tar.addfile(item,io.BytesIO(data))
    digest=sha(archive.read_bytes());stage='/home/moni/sosiolab-storage-'+digest[:16]
    helpers={p.name:{'path':str(p.relative_to(ROOT)),'sha256':sha(p.read_bytes())} for p in [ROOT/'deploy/backup-storage-recovery.py',ROOT/'deploy/backup-storage.py',ROOT/'deploy/invitations-release.py']}
    remote('''import pathlib,os,json
p=pathlib.Path(STAGE);assert not p.exists() and not p.is_symlink();p.mkdir(mode=0o700)
assert p.resolve()==p and p.stat().st_uid==os.getuid()
print(json.dumps({'stage_ready':True}))
'''.replace('STAGE',repr(stage)))
    result=subprocess.run(['scp','-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',str(archive),*[str(ROOT/v['path']) for v in helpers.values()],'moni@botmoni:'+stage+'/'],capture_output=True,timeout=60)
    assert result.returncode==0,'staging_failed'
    validation=remote('''import pathlib,hashlib,json,ast,tarfile,subprocess
p=pathlib.Path(STAGE)
for name,digest in EXPECTED.items():assert hashlib.sha256((p/name).read_bytes()).hexdigest()==digest
for name in ['backup-storage-recovery.py','backup-storage.py','invitations-release.py']:ast.parse((p/name).read_text())
with tarfile.open(p/'candidate.tar.gz','r:gz') as tar:
 shell=tar.extractfile('deploy/backup-operations.sh').read();assert subprocess.run(['bash','-n'],input=shell,capture_output=True).returncode==0
print(json.dumps({'linux_python_syntax':True,'shell_syntax':True,'cleanup_performed':False,'runtime_changed':False}))
'''.replace('STAGE',repr(stage)).replace('EXPECTED',repr({'candidate.tar.gz':digest,**{n:v['sha256'] for n,v in helpers.items()}})))
    bootstrap='''import os,pathlib,hashlib,stat
assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and os.isatty(0)
os.umask(0o077);stage=pathlib.Path(STAGE);assert stage.resolve()==stage
data={}
for name,digest in EXPECTED.items():
 p=stage/name;s=p.lstat();assert stat.S_ISREG(s.st_mode) and not p.is_symlink() and s.st_size<300000
 b=p.read_bytes();assert hashlib.sha256(b).hexdigest()==digest;data[name]=b
parent=pathlib.Path('/opt/sosiolab/admin');s=parent.lstat();assert parent.resolve()==parent and s.st_uid==0 and not s.st_mode&0o022
admin=parent/('storage-'+DIGEST[:16]);assert not admin.exists();admin.mkdir(mode=0o755);admin.chmod(0o755)
for name,b in data.items():
 fd=os.open(admin/name,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'wb') as f:f.write(b)
os.execv('/usr/bin/python3',['python3',str(admin/'backup-storage-recovery.py'),str(admin/'candidate.tar.gz'),DIGEST])
'''.replace('STAGE',repr(stage)).replace('EXPECTED',repr({'candidate.tar.gz':digest,**{n:v['sha256'] for n,v in helpers.items()}})).replace('DIGEST',repr(digest))
    config={'archive':'.local/backup-storage-recovery/candidate.tar.gz','archive_sha256':digest,'helpers':helpers,'files':manifest['files'],'base':baseline['base'],'command':'sudo -- /usr/bin/python3 -c '+shlex.quote(bootstrap),'validation':validation}
    (directory/'owner.json').write_text(json.dumps(config,indent=2))
    print(json.dumps({'staged':True,'bytes':archive.stat().st_size,'archive_sha256':digest,'base':baseline['base'],'validation':validation,'sudo_executed':False}))


if __name__=='__main__':
    try:main()
    except Exception:
        print('Paket pemulihan belum terverifikasi. Tidak ada pembersihan, sudo atau perubahan aplikasi dijalankan.');raise SystemExit(1)
