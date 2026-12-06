"""Bounded-memory backup publication; source media and valid generations are never pruned."""
import grp
import hashlib
import json
import os
import pathlib
import re
import shutil
import stat
import sys
import tempfile

BACKUPS=pathlib.Path('/var/lib/sosiolab/backups')
PRIVATE=pathlib.Path('/var/lib/sosiolab/operations/backup-private')
PUBLISHED=pathlib.Path('/var/lib/sosiolab/operations-backups')
MEDIA=pathlib.Path('/var/lib/sosiolab/media')
SCRATCH=pathlib.Path('/var/lib/sosiolab/restore-check/media')
GENERATION=re.compile(r'sosiolab-[\dT-]+')
ARCHIVE=re.compile(r'sosiolab-(data|vault)-\d{8}\.tar\.age')


def regular(path):
    s=path.lstat()
    assert stat.S_ISREG(s.st_mode) and path.resolve()==path and not path.is_symlink()
    return s


def sha_file(path):
    regular(path);h=hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b''):h.update(chunk)
    return h.hexdigest()


def bounded(root,key):
    relative=pathlib.PurePosixPath(key)
    assert not relative.is_absolute() and relative.parts and all(p not in ('','..','.') for p in relative.parts)
    path=root.joinpath(*relative.parts)
    assert root.resolve()==root and path.resolve()==path and path.is_relative_to(root)
    return path


def write_json(path,value,gid):
    assert path.parent.resolve()==path.parent and not path.is_symlink()
    fd,name=tempfile.mkstemp(prefix='.backup-report-',dir=path.parent)
    temporary=pathlib.Path(name)
    try:
        with os.fdopen(fd,'w') as stream:
            json.dump(value,stream,indent=2);stream.flush();os.fsync(stream.fileno())
            os.fchmod(stream.fileno(),0o640);os.fchown(stream.fileno(),0,gid)
        temporary.replace(path)
    except BaseException:
        temporary.unlink(missing_ok=True);raise


def publish(private,generation,base,instagram_secret,facebook_secret,*,published=PUBLISHED,backups=BACKUPS,gid=None):
    assert re.fullmatch(r'\d{8}T\d{6}Z',generation) and GENERATION.fullmatch(base)
    assert private.resolve()==private and private.is_dir() and published.resolve()==published and published.is_dir()
    gid=grp.getgrnam('moni').gr_gid if gid is None else gid
    report=json.loads((private/'summary.json').read_text())
    assert report['manifest']==base+'.manifest.json' and report['main_mfa_after_restore']=='valid'
    sources=sorted(private.glob('*.tar.age'))
    assert len(sources)==2 and {ARCHIVE.fullmatch(p.name).group(1) for p in sources if ARCHIVE.fullmatch(p.name)}=={'data','vault'}
    out=published/generation;assert not out.exists() and not out.is_symlink()
    # Validate both inputs before moving either; cross-device fallback copies are forbidden.
    for source in sources:assert regular(source).st_dev==published.stat().st_dev
    hashes={p.name:sha_file(p) for p in sources}
    out.mkdir(mode=0o750);out.chmod(0o750);os.chown(out,0,gid)
    for source in sources:
        destination=out/source.name;assert not destination.exists()
        source.replace(destination)
        destination.chmod(0o640);os.chown(destination,0,gid)
        assert sha_file(destination)==hashes[source.name]
    report.update(generation=generation,encrypted_files=hashes,instagram_secret_included=instagram_secret,facebook_secret_included=facebook_secret)
    write_json(out/'backup-report.json',report,gid)
    write_json(published/'latest.json',report,gid)
    # Only the current completed plaintext snapshot, now retained in the checked archive.
    assert backups.resolve()==backups
    for suffix in ['.dump','.manifest.json','.media']:
        path=bounded(backups,base+suffix)
        assert path.parent==backups and not path.is_symlink()
        if path.is_dir():shutil.rmtree(path)
        else:path.unlink()
    return {'generation':generation,'archives':2,'streamed':True,'atomic_move':True}


def capacity(media=MEDIA,filesystem=BACKUPS):
    assert media.resolve()==media and filesystem.resolve()==filesystem
    size=0
    for parent,dirs,files in os.walk(media,followlinks=False):
        assert all(not (pathlib.Path(parent)/d).is_symlink() for d in dirs)
        for name in files:size+=regular(pathlib.Path(parent)/name).st_size
    available=os.statvfs(filesystem).f_bavail*os.statvfs(filesystem).f_frsize
    required=2*size+512*1024*1024
    assert available>=required,'insufficient_backup_workspace'
    return {'available_bytes':available,'required_bytes':required}


def clear_verified_scratch(private,*,backups=BACKUPS,scratch=SCRATCH):
    summary=json.loads((private/'summary.json').read_text())
    assert summary['main_mfa_after_restore']=='valid'
    name=summary['manifest'];assert re.fullmatch(r'sosiolab-[\dT-]+\.manifest\.json',name)
    manifest_path=bounded(backups,name);regular(manifest_path)
    manifest=json.loads(manifest_path.read_text());assert manifest['version']==2
    media=bounded(backups,manifest['media_directory']);assert media.name==name.removesuffix('.manifest.json')+'.media'
    assert scratch.resolve()==scratch and scratch.name=='media'
    plan=[]
    for asset in manifest['assets']:
        source=bounded(media,asset['storage_key']);target=bounded(scratch,asset['storage_key'])
        before=regular(target)
        assert before.st_size==int(asset['bytes']) and sha_file(target)==asset['checksum'] and sha_file(source)==asset['checksum']
        plan.append((target,before.st_ino,before.st_size,before.st_mtime_ns))
    assert len({x[0] for x in plan})==len(plan)
    # Validate every file before removing the first. This is disposable restore media only.
    for target,inode,size,mtime in plan:
        now=regular(target);assert (now.st_ino,now.st_size,now.st_mtime_ns)==(inode,size,mtime)
        target.unlink()
    return {'scratch_files_removed':len(plan),'scratch_bytes_released':sum(x[2] for x in plan)}


def tree_files(root):
    assert root.is_dir() and root.resolve()==root and not root.is_symlink()
    result=[]
    for parent,dirs,files in os.walk(root,followlinks=False):
        assert all(not (pathlib.Path(parent)/name).is_symlink() for name in dirs)
        for name in files:
            path=pathlib.Path(parent)/name;regular(path);result.append(path)
    return result


def cleanup_plan(audit,*,backups=BACKUPS,private=PRIVATE,published=PUBLISHED,media=MEDIA):
    """Only redundant caches/failed snapshots. No canonical archive or complete snapshot."""
    assert audit['application_read_only'] is True and audit['deletions_performed']==0
    for root in [backups,private,published,media]:assert root.resolve()==root and root.is_dir()
    plan=[];preserve={};snapshots={};hash_cache={}
    def identity(path):
        s=path.lstat();assert not path.is_symlink() and path.resolve()==path
        return (s.st_ino,s.st_size,s.st_mtime_ns)
    def retain(path):preserve[str(path)]=identity(path)
    def hashed(path):
        key=(str(path),identity(path))
        if key not in hash_cache:hash_cache[key]=sha_file(path)
        return hash_cache[key]
    def add(path,reason):
        files=tree_files(path) if path.is_dir() else [path]
        records={str(p):identity(p) for p in files}
        allocated=sum(getattr(p.stat(),'st_blocks',0)*512 or p.stat().st_size for p in files)
        plan.append({'path':str(path),'reason':reason,'identity':identity(path),'files':records,'bytes':allocated})
    # Published reports are the authority for cache duplicates; check the retained bytes too.
    index={}
    for directory in published.iterdir():
        if not re.fullmatch(r'\d{8}T\d{6}Z',directory.name) or not directory.is_dir() or directory.is_symlink():continue
        report_path=directory/'backup-report.json'
        if not report_path.is_file() or report_path.is_symlink():continue
        report=json.loads(report_path.read_text())
        if report.get('generation')!=directory.name or report.get('main_mfa_after_restore')!='valid':continue
        for name,digest in report.get('encrypted_files',{}).items():
            if not ARCHIVE.fullmatch(name) or not re.fullmatch(r'[a-f0-9]{64}',digest):continue
            target=bounded(directory,name)
            if target.is_file():index.setdefault((name,digest),[]).append((target,report_path))
    def complete_snapshot(name,summary):
        if name in snapshots:return snapshots[name]
        assert re.fullmatch(r'sosiolab-[\dT-]+\.manifest\.json',name)
        path=bounded(backups,name);regular(path);manifest=json.loads(path.read_text())
        base=name.removesuffix('.manifest.json');assert GENERATION.fullmatch(base)
        assert manifest['version']==2 and manifest['database_file']==base+'.dump' and manifest['media_directory']==base+'.media'
        assert len(manifest['tables'])==summary['restore_tables'] and summary['main_mfa_after_restore']=='valid'
        dump=bounded(backups,base+'.dump');regular(dump)
        with dump.open('rb') as stream:assert stream.read(5)==b'PGDMP'
        directory=bounded(backups,base+'.media');assert directory.is_dir()
        retain(path);retain(dump)
        for asset in manifest['assets']:
            p=bounded(directory,asset['storage_key']);assert regular(p).st_size==int(asset['bytes']) and hashed(p)==asset['checksum'];retain(p)
        snapshots[name]=True;return True
    for run in private.iterdir():
        if not run.is_dir() or run.is_symlink() or not re.fullmatch(r'run\.[A-Za-z0-9]+',run.name):continue
        summary_path=run/'summary.json';summary=None
        if summary_path.is_file() and not summary_path.is_symlink():
            try:summary=json.loads(summary_path.read_text())
            except ValueError:pass
        for path in run.glob('*.tar.age'):
            if path.is_symlink() or not ARCHIVE.fullmatch(path.name):continue
            digest=hashed(path);duplicate=False
            for target,report_path in index.get((path.name,digest),[]):
                if hashed(target)==digest:
                    retain(target);retain(report_path);add(path,'published_byte_identical_cache');duplicate=True;break
            if duplicate:continue
            # An unpublished data archive is disposable only while its complete,
            # independently restore-checked plaintext snapshot remains intact.
            # Unique vault archives ALWAYS remain; they may preserve older keys.
            if path.name.startswith('sosiolab-data-') and summary and summary.get('manifest'):
                try:valid=complete_snapshot(summary['manifest'],summary)
                except (AssertionError,KeyError,FileNotFoundError,ValueError):valid=False
                if valid:retain(summary_path);add(path,'data_cache_with_complete_plaintext_retained')
    for item in audit['plaintext_generations']:
        if item['has_manifest']:continue
        base=item['generation'];assert GENERATION.fullmatch(base)
        manifest=bounded(backups,base+'.manifest.json')
        if manifest.exists():continue
        dump=bounded(backups,base+'.dump');directory=bounded(backups,base+'.media')
        if not dump.is_file() or not directory.is_dir() or dump.is_symlink() or directory.is_symlink():continue
        if dump.stat().st_size!=item['dump_bytes']:continue
        with dump.open('rb') as stream:
            if stream.read(5)!=b'PGDMP':continue
        valid=True;retained=[]
        for path in tree_files(directory):
            source=bounded(media,path.relative_to(directory).as_posix())
            if not source.is_file() or regular(source).st_size!=path.stat().st_size or hashed(source)!=hashed(path):valid=False;break
            retained.append(source)
        if valid:
            for path in retained:retain(path)
            # Keep even failed database dumps: they are small and may help diagnosis.
            retain(dump);add(directory,'failed_snapshot_media_identical_to_primary')
    # Defensive separation: nothing retained can be inside a deletion target.
    for name in preserve:
        assert not any(pathlib.Path(name)==pathlib.Path(p['path']) or pathlib.Path(name).is_relative_to(pathlib.Path(p['path'])) for p in plan)
    return {'items':plan,'preserved':preserve,'planned_bytes':sum(p['bytes'] for p in plan),'retained_complete_plaintext':len(snapshots)}


def apply_cleanup(plan,*,backups=BACKUPS,private=PRIVATE):
    # Revalidate every target and retained copy before deleting anything.
    def same(path,expected):
        p=pathlib.Path(path);s=p.lstat();assert not p.is_symlink() and p.resolve()==p
        assert (s.st_ino,s.st_size,s.st_mtime_ns)==tuple(expected)
    for name,expected in plan['preserved'].items():same(name,expected)
    for item in plan['items']:
        path=pathlib.Path(item['path']);same(path,item['identity'])
        assert path.resolve()==path and (path.parent==backups or path.parent.parent==private)
        assert path.is_relative_to(backups) or path.is_relative_to(private)
        if path.parent==backups:
            assert path.is_dir();suffix='.media';assert path.name.endswith(suffix)
            base=path.name.removesuffix(suffix);assert GENERATION.fullmatch(base)
            assert not (backups/(base+'.manifest.json')).exists()
        else:assert re.fullmatch(r'run\.[A-Za-z0-9]+',path.parent.name) and ARCHIVE.fullmatch(path.name)
        for name,expected in item['files'].items():same(name,expected)
        if path.is_dir():assert {str(p) for p in tree_files(path)}==set(item['files'])
    for item in plan['items']:
        path=pathlib.Path(item['path'])
        if path.is_dir():shutil.rmtree(path)
        else:path.unlink()
    return {'removed_targets':len(plan['items']),'planned_bytes':plan['planned_bytes']}


def main():
    assert os.geteuid()==0
    action=sys.argv[1]
    if action=='capacity':capacity();return
    if action=='clear-scratch':
        private=pathlib.Path(sys.argv[2]);assert private.parent==PRIVATE and private.resolve()==private
        clear_verified_scratch(private);return
    action,private,generation,base,instagram,facebook=sys.argv[1:]
    assert action=='publish' and instagram in ['true','false'] and facebook in ['true','false']
    private=pathlib.Path(private)
    assert private.parent==PRIVATE and private.resolve()==private and re.fullmatch(r'run\.[A-Za-z0-9]+',private.name)
    publish(private,generation,base,instagram=='true',facebook=='true')


if __name__=='__main__':main()
