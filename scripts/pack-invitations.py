"""Freeze and stage the invitation overlay; never runs sudo or changes production."""
import hashlib
import io
import json
import pathlib
import shlex
import subprocess
import tarfile

ROOT=pathlib.Path(__file__).resolve().parents[1]
SSH=['ssh','-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','botmoni']
SOURCES=[
 'apps/web/client/Panel.tsx','apps/web/client/main.tsx','apps/web/client/types.ts','apps/web/client/Public.tsx','apps/web/client/PolicyContent.ts',
 'apps/web/client/Invitations.tsx','apps/web/client/invitations.css','apps/web/client/video-upload.ts',
 'apps/web/server/app.ts','apps/web/server/auth.ts','apps/web/server/runtime-config.ts','apps/web/server/invitation-routes.ts',
 'apps/worker/threads-maintenance-index.ts','scripts/operation-notification-setup.ts',
 'packages/domain/invitations.ts','packages/domain/uploads.ts','packages/security/password.ts','packages/database/migrations/023_invited_workspaces.sql',
 'scripts/backup.ts','scripts/owner-service.ts','scripts/operations-schema.mjs','scripts/operations-schema.d.mts',
 'deploy/backup-operations.sh','deploy/invitations-guard.mjs',
]
sha=lambda data:hashlib.sha256(data).hexdigest()


def remote(code,timeout=90):
 r=subprocess.run(SSH+['python3 -'],input=code,text=True,capture_output=True,timeout=timeout)
 if r.returncode:raise RuntimeError('read_only_or_staging_check_failed')
 return json.loads(r.stdout)


def main():
 baseline=remote('''import pathlib,hashlib,json,stat
r=pathlib.Path('/opt/sosiolab/current').resolve(strict=True)
assert r.parent==pathlib.Path('/opt/sosiolab/releases') and r.stat().st_uid==0 and not r.stat().st_mode&0o022
p=r/'release-proof.json';s=p.lstat();assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
raw=p.read_bytes();proof=json.loads(raw)
for n,h in proof.items():
 p=r/n;assert not pathlib.PurePosixPath(n).is_absolute() and '..' not in pathlib.PurePosixPath(n).parts
 assert p.resolve()==p and p.is_file() and p.stat().st_uid==0 and hashlib.sha256(p.read_bytes()).hexdigest()==h
deps={n:hashlib.sha256((r/n).read_bytes()).hexdigest() for n in ['package.json','package-lock.json','tsconfig.json']}
print(json.dumps({'base':str(r),'base_proof_sha256':hashlib.sha256(raw).hexdigest(),'dependencies':deps}))
''')
 payload={n:(ROOT/n).read_bytes() for n in SOURCES}
 assets=list((ROOT/'dist/client').rglob('*'))
 assert any(p.name=='index.html' for p in assets),'build_required'
 payload.update({p.relative_to(ROOT).as_posix():p.read_bytes() for p in assets if p.is_file() and p.suffix in ['.js','.css','.html']})
 for name,digest in baseline['dependencies'].items():
  assert sha((ROOT/name).read_bytes().replace(b'\r\n',b'\n'))==digest,'dependency_baseline_changed'
 manifest={'kind':'invited-workspaces-v1',**baseline,'files':{n:sha(b) for n,b in payload.items()}}
 out=ROOT/'.local/invitations-release';out.mkdir(parents=True,exist_ok=True)
 archive=out/'candidate.tar.gz'
 with tarfile.open(archive,'w:gz') as tar:
  for name,data in [('manifest.json',json.dumps(manifest,sort_keys=True).encode()),*[('payload/'+n,b) for n,b in payload.items()]]:
   item=tarfile.TarInfo(name);item.size=len(data);item.mode=0o644;tar.addfile(item,io.BytesIO(data))
 digest=sha(archive.read_bytes());stage='/home/moni/sosiolab-invitations/'+digest
 installer=ROOT/'deploy/invitations-release.py';installer_hash=sha(installer.read_bytes())
 remote('''import pathlib,os,json
p=pathlib.Path(STAGE);p.parent.mkdir(exist_ok=True,mode=0o700);p.mkdir(exist_ok=True,mode=0o700)
assert p.resolve()==p and p.stat().st_uid==os.getuid() and p.stat().st_mode&0o777==0o700
print(json.dumps({'stage_ready':True}))
'''.replace('STAGE',repr(stage)))
 result=subprocess.run(['scp','-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',str(archive),str(installer),'moni@botmoni:'+stage+'/'],capture_output=True,timeout=90)
 assert result.returncode==0,'staging_upload_failed'
 # Import the real candidate under the Linux runtime without reading env, DB or provider APIs.
 validation=remote('''import pathlib,json,tarfile,hashlib,subprocess,os,shutil
stage=pathlib.Path(STAGE);archive=stage/'candidate.tar.gz'
assert hashlib.sha256(archive.read_bytes()).hexdigest()==DIGEST
root=stage/'preview';assert not root.exists();root.mkdir(mode=0o700)
with tarfile.open(archive,'r:gz') as tar:
 m=json.load(tar.extractfile('manifest.json'));base=pathlib.Path(m['base'])
 for folder in ['apps','packages','scripts','deploy']:shutil.copytree(base/folder,root/folder,symlinks=True)
 for name in ['package.json','package-lock.json','tsconfig.json']:shutil.copyfile(base/name,root/name)
 for name,h in m['files'].items():
  assert not pathlib.PurePosixPath(name).is_absolute() and '..' not in pathlib.PurePosixPath(name).parts
  data=tar.extractfile('payload/'+name).read();assert hashlib.sha256(data).hexdigest()==h
  p=root/name;p.parent.mkdir(exist_ok=True,parents=True);p.write_bytes(data)
(root/'node_modules').symlink_to(base/'node_modules',target_is_directory=True)
code="globalThis.fetch=()=>{throw Error('network_forbidden')};await import('./apps/web/server/app.ts');await import('./packages/domain/invitations.ts');await import('./apps/web/server/runtime-config.ts');const {hashPassword,verifyPassword}=await import('./packages/security/password.ts');const p='Candidate-only-password';if(!await verifyPassword(p,await hashPassword(p)))throw Error('password_check');"
r=subprocess.run(['/opt/sosiolab/runtime/bin/node','--import','tsx','--input-type=module','-e',code],cwd=root,env={'PATH':'/usr/bin:/bin','NODE_ENV':'development'},capture_output=True,timeout=90)
assert r.returncode==0,'candidate_linux_import_failed'
assert subprocess.run(['bash','-n',str(root/'deploy/backup-operations.sh')],capture_output=True).returncode==0
print(json.dumps({'linux_import':True,'password_roundtrip':True,'backup_shell_syntax':True,'database_requests':0,'provider_requests':0,'runtime_mutated':False}))
'''.replace('STAGE',repr(stage)).replace('DIGEST',repr(digest)),timeout=120)
 bootstrap='''import os,pathlib,hashlib,stat
assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and os.isatty(0)
os.umask(0o077)
stage=pathlib.Path(STAGE);assert stage.resolve()==stage
payload={}
for name,h in EXPECTED.items():
 p=stage/name;s=p.lstat();assert stat.S_ISREG(s.st_mode) and not p.is_symlink() and s.st_size<8*1024*1024
 data=p.read_bytes();assert hashlib.sha256(data).hexdigest()==h;payload[name]=data
admin=pathlib.Path('/opt/sosiolab/admin/invitations-'+DIGEST[:16]);parent=admin.parent
assert parent.resolve()==parent and parent.stat().st_uid==0 and not parent.stat().st_mode&0o022
assert not admin.exists();admin.mkdir(mode=0o755);admin.chmod(0o755)
for name,data in payload.items():
 p=admin/name;fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'wb') as f:f.write(data)
os.execv('/usr/bin/python3',['python3',str(admin/'invitations-release.py'),str(admin/'candidate.tar.gz'),DIGEST])
'''.replace('STAGE',repr(stage)).replace('EXPECTED',repr({'invitations-release.py':installer_hash,'candidate.tar.gz':digest})).replace('DIGEST',repr(digest))
 config={'archive':'.local/invitations-release/candidate.tar.gz','archive_sha256':digest,'installer_sha256':installer_hash,'stage':stage,'base':baseline['base'],'files':manifest['files'],'command':'sudo -- /usr/bin/python3 -c '+shlex.quote(bootstrap),'validation':validation}
 (out/'owner.json').write_text(json.dumps(config,indent=2));(out/'manifest.json').write_text(json.dumps(manifest,indent=2))
 print(json.dumps({'staged':True,'payload_files':len(payload),'archive_sha256':digest,'base':baseline['base'],'validation':validation,'sudo_executed':False}))


if __name__=='__main__':
 try:main()
 except Exception:
  print('Paket undangan belum siap. Periksa baseline/build/staging; tidak ada sudo atau cutover dijalankan.');raise SystemExit(1)
