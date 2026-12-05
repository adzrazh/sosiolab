// Build a hash-bound owner handoff from the exact tested candidate and installer.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve,basename} from 'node:path';
import console from 'node:console';
import process from 'node:process';
const root=resolve(import.meta.dirname,'..'),sha=b=>createHash('sha256').update(b).digest('hex');
const flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>!['--resume-dependencies','--repair-backup55','--resume-backup55'].includes(f)))throw Error('flags');const resume=flags[0]==='--resume-dependencies',repair=flags[0]==='--repair-backup55',resumeBackup=flags[0]==='--resume-backup55';
const verified=JSON.parse(await readFile(resolve(root,'.local/production-installer-verified.json'),'utf8'));
const native=JSON.parse(await readFile(resolve(root,'.local/production-candidate-linux.json'),'utf8'));
const archive=resolve(root,'.local/production-20261030-candidate.tar.gz'),archiveHash=sha(await readFile(archive));
if(verified.archive_sha256!==archiveHash||native.candidate_sha256!==archiveHash||verified.linux_file_control_tests<21||!verified.rollback_import||!verified.rollback_backup_schema55||!verified.edge_fixture_jpeg_png_mp4||!verified.mp4_range_fixture||!verified.upload49m_fixture||native.worker_units_verified!==3||!native.video_probe)throw Error('validated_candidate_required');
const files={};
for(const [name,h] of Object.entries(verified.admin_hashes)){
 if(sha(await readFile(resolve(root,name)))!==h)throw Error('installer_changed_after_validation');
 if(name.startsWith('deploy/'))files[basename(name)]={path:name,sha256:h};
}
const video='.local/production-probe.mp4';if(sha(await readFile(resolve(root,video)))!==verified.video_sha256)throw Error('video_changed');files['probe.mp4']={path:video,sha256:verified.video_sha256};
const binding=sha(JSON.stringify({archiveHash,files})).slice(0,16),stage='/home/moni/sosiolab-rollout-20261030-'+binding,admin='/opt/sosiolab/admin/rollout-'+binding;
const hashes=Object.fromEntries(Object.entries(files).map(([n,v])=>[n,v.sha256]));
const bootstrap=`import hashlib,os,pathlib,pwd,stat,sys
assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and sys.stdin.isatty()
os.umask(0o077)
stage=pathlib.Path(${JSON.stringify(stage)});admin=pathlib.Path(${JSON.stringify(admin)});expected=${JSON.stringify(hashes)}
assert stage.resolve()==stage and stage.stat().st_uid==pwd.getpwnam('moni').pw_uid and stat.S_IMODE(stage.stat().st_mode)==0o700
assert admin.parent.resolve()==admin.parent and admin.parent.stat().st_uid==0 and not admin.parent.stat().st_mode&0o022
admin.mkdir(mode=0o755,exist_ok=True);assert admin.resolve()==admin and admin.stat().st_uid==0;admin.chmod(0o755)
for name,h in expected.items():
 p=stage/name;s=p.lstat();assert stat.S_ISREG(s.st_mode) and not p.is_symlink() and s.st_size<5*1024*1024
 data=p.read_bytes();assert hashlib.sha256(data).hexdigest()==h
 out=admin/name
 if out.exists():assert out.resolve()==out and out.stat().st_uid==0 and hashlib.sha256(out.read_bytes()).hexdigest()==h
 else:
  fd=os.open(out,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o644)
  with os.fdopen(fd,'wb') as f:f.write(data);os.fchmod(f.fileno(),0o644)
archive=stage/'candidate.tar.gz';assert archive.resolve()==archive and archive.stat().st_size<30*1024*1024 and hashlib.sha256(archive.read_bytes()).hexdigest()==${JSON.stringify(archiveHash)}
phase=sys.argv[1];assert phase in ['prebackup','prepare','activate','resume-dependencies','repair-backup55','resume-backup55']
os.execv('/usr/bin/python3',['python3',str(admin/'release-controller.py'),phase,str(admin),str(stage),${JSON.stringify(archiveHash)}])
`;
const q=s=>"'"+s.replaceAll("'","'\\''")+"'";
const command='sudo -- /usr/bin/python3 -c '+q(bootstrap);
const ssh=['-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','botmoni'];
const r=spawnSync('ssh',[...ssh,'umask 077; mkdir '+q(stage)],{encoding:'utf8',windowsHide:true,timeout:30000});if(r.status!==0)throw Error('new_stage_required');
for(const [name,item] of Object.entries({...files,'candidate.tar.gz':{path:'.local/production-20261030-candidate.tar.gz',sha256:archiveHash}})){
 if(spawnSync('scp',['-q','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',resolve(root,item.path),'moni@botmoni:'+stage+'/'+name],{stdio:'ignore',windowsHide:true,timeout:60000}).status!==0)throw Error('stage_copy_failed');
}
const check=`import hashlib,pathlib;root=pathlib.Path(${JSON.stringify(stage)});expected=${JSON.stringify({...hashes,'candidate.tar.gz':archiveHash})};assert all((root/n).resolve()==root/n and hashlib.sha256((root/n).read_bytes()).hexdigest()==h for n,h in expected.items());print('Hash staging installer dan kandidat cocok. Tidak ada installer dijalankan.')`;
const checked=spawnSync('ssh',[...ssh,'python3 -c '+q(check)],{encoding:'utf8',windowsHide:true,timeout:30000});if(checked.status!==0)throw Error('stage_hash_mismatch');
await writeFile(resolve(root,'.local/production-release-owner.json'),JSON.stringify({stage,admin,archive_hash:archiveHash,files,command,resume_dependencies:resume,repair_backup55:repair,resume_backup55:resumeBackup},null,2),{mode:0o600});
console.log(checked.stdout.trim());
