"""Pure, bounded release construction. Never invokes services or a database."""
import hashlib
import json
import os
import pathlib
import re
import stat
import subprocess
import tarfile
import uuid

BASE = '/opt/sosiolab/releases/20261024-threads-operations'
NEW = '/opt/sosiolab/releases/20261030-workspace019'
ROLLBACK = '/opt/sosiolab/releases/20261030-rollback017-compat019'
RETAIN = {'scripts/backup.ts', 'scripts/operations-schema.mjs', 'scripts/operations-schema.d.mts',
          'packages/database/migrations/018_instagram_formats.sql', 'packages/database/migrations/019_threads_media.sql'}


def recoverable_dependency_failure(failure, log):
    errors = re.findall(rb'FileNotFoundError: ([^\r\n]+)', log[-65536:])
    return (failure.get('failed_step') == 'dependencies'
            and failure.get('error_type') == 'FileNotFoundError'
            and failure.get('rollback_completed') is True
            and bool(errors) and errors[-1] == b"[Errno 2] No such file or directory: 'runuser'")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def safe(root, name):
    assert re.fullmatch(r'[A-Za-z0-9_./-]+', name) and not name.startswith('/')
    assert '..' not in pathlib.PurePosixPath(name).parts and str(pathlib.PurePosixPath(name)) == name
    p = root
    for part in pathlib.PurePosixPath(name).parts:
        p = p / part
        assert not p.is_symlink()
    assert p.resolve().is_relative_to(root.resolve())
    return p


def data(path):
    s = path.lstat()
    assert stat.S_ISREG(s.st_mode) and not path.is_symlink() and s.st_size <= 5 * 1024 * 1024
    return path.read_bytes()


def write(root, name, value):
    p = safe(root, name)
    parents = []
    d = p.parent
    while d != root:
        parents.append(d)
        d = d.parent
    for d in reversed(parents):
        if not d.exists():
            d.mkdir(mode=0o755)
            d.chmod(0o755)
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as f:
        f.write(value)
        f.flush()
        os.fsync(f.fileno())
        os.fchmod(f.fileno(), 0o644)


def operations_projection(value):
    """Only the two operational scripts need to accept the new symlink targets."""
    text = value.decode().replace('\r\n', '\n')
    needle = '[[ "$(readlink -f /opt/sosiolab/current)" == ' + BASE + ' ]]'
    assert text.count(needle) == 1
    return text.replace(needle, 'case "$(readlink -f /opt/sosiolab/current)" in ' + '|'.join([BASE, NEW, ROLLBACK]) + ') ;; *) exit 1;; esac').encode()


def replace_public(root, name, value):
    p = safe(root, name)
    assert p.is_file() and not p.is_symlink()
    tmp = p.with_name('.release-fix-' + uuid.uuid4().hex)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as f:
        f.write(value)
        f.flush()
        os.fsync(f.fileno())
        os.fchmod(f.fileno(), 0o644)
    tmp.replace(p)


def fix_backup_crlf(root, hashes):
    name = 'deploy/backup-operations.sh'
    before = data(safe(root, name))
    assert sha(before) == hashes[name] and b'\r\n' in before
    assert json.loads(data(safe(root, 'release-proof.json'))) == hashes
    after = before.replace(b'\r\n', b'\n')
    assert b'\r' not in after and subprocess.run(['bash', '-n'], input=after, capture_output=True).returncode == 0
    assert subprocess.run(['bash', '-n'], input=before, capture_output=True).returncode != 0
    updated = {**hashes, name: sha(after)}
    replace_public(root, name, after)
    replace_public(root, 'release-proof.json', json.dumps(updated, sort_keys=True).encode())
    verify(root, updated)
    return updated


def verify_backup_repair(root, original, updated):
    name = 'deploy/backup-operations.sh'
    assert original.keys() == updated.keys()
    assert [n for n in original if original[n] != updated[n]] == [name]
    after = data(safe(root, name))
    assert b'\r' not in after and sha(after) == updated[name]
    assert sha(after.replace(b'\n', b'\r\n')) == original[name]
    assert json.loads(data(safe(root, 'release-proof.json'))) == updated
    assert subprocess.run(['bash', '-n'], input=after, capture_output=True).returncode == 0
    verify(root, updated)


def read_candidate(archive):
    with tarfile.open(archive, 'r:gz') as t:
        members = t.getmembers()
        names = [m.name for m in members]
        assert len(names) == len(set(names)) and 100 < len(names) < 1000
        assert all(m.isfile() and m.size <= 5 * 1024 * 1024 for m in members)
        assert sum(m.size for m in members) < 30 * 1024 * 1024
        manifest = json.load(t.extractfile('production-manifest.json'))
        assert manifest['base_release'] == BASE and manifest['base_schema'] == '017_facebook_connections.sql'
        assert manifest['schema'] == '019_threads_media.sql' and manifest['restore_tables'] == 55
        assert manifest['mcp_remote'] is False and manifest['facebook_publisher'] is False
        hashes = manifest['new_hashes']
        assert set(names) == set(hashes) | {'production-manifest.json'}
        assert len(manifest['base_hashes']) == 182
        payload = {}
        for name, h in hashes.items():
            assert re.fullmatch(r'(?:(?:apps|packages|scripts|deploy|dist/client)/[A-Za-z0-9_./-]+|package(?:-lock)?\.json|tsconfig\.json)', name)
            safe(pathlib.Path('/nonexistent-release-fixture'), name)
            value = t.extractfile(name).read()
            assert sha(value) == h
            payload[name] = value
        for name, h in manifest['base_hashes'].items():
            if name.startswith('packages/database/migrations/'):
                assert hashes[name] == h
        for name in ['deploy/backup-operations.sh', 'deploy/check-operations.sh']:
            payload[name] = operations_projection(payload[name])
        return manifest, payload


def baseline(root, manifest, ownership=True):
    assert not root.is_symlink() and root.resolve() == root
    for name, h in manifest['base_hashes'].items():
        p = safe(root, name)
        assert sha(data(p)) == h
        if ownership:
            s = p.stat()
            assert s.st_uid == 0 and not s.st_mode & 0o022
            parent = p.parent
            while parent != root.parent:
                assert not parent.is_symlink() and parent.stat().st_uid == 0 and not parent.stat().st_mode & 0o022
                parent = parent.parent


def construct(base, target, payload, manifest):
    assert not target.exists() and not target.is_symlink()
    target.mkdir(mode=0o755)
    target.chmod(0o755)
    effective = {}
    # Keep old hashed assets for existing browser tabs, and protected operational scripts.
    for name in manifest['base_hashes']:
        effective[name] = data(safe(base, name))
    for name in ['tsconfig.json']:
        p = safe(base, name)
        if p.exists():
            effective[name] = data(p)
    effective.update(payload)
    for name, value in effective.items():
        write(target, name, value)
    hashes = {name: sha(value) for name, value in effective.items()}
    write(target, 'release-proof.json', json.dumps(hashes, sort_keys=True).encode())
    return hashes


def rollback_payload(base, payload, manifest):
    result = {name: data(safe(base, name)) for name in manifest['base_hashes']}
    p = safe(base, 'tsconfig.json')
    if p.exists():
        result['tsconfig.json'] = data(p)
    for name in RETAIN:
        result[name] = payload[name]
    for name in ['deploy/backup-operations.sh', 'deploy/check-operations.sh']:
        result[name] = operations_projection(data(safe(base, name)))
        if name.endswith('backup-operations.sh'):
            result[name] = payload[name]
    return result


def verify(root, hashes):
    for name, h in hashes.items():
        assert sha(data(safe(root, name))) == h
