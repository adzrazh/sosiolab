"""Verify root-owned current release and operation scripts; no fixed release-name allowlist."""
import hashlib
import json
import os
import pathlib
import stat
import sys


def verify(script, current=pathlib.Path('/opt/sosiolab/current'), releases=pathlib.Path('/opt/sosiolab/releases')):
    assert os.geteuid() == 0
    assert current.is_symlink() and current.lstat().st_uid == 0
    root = current.resolve(strict=True)
    assert root.parent == releases and releases.resolve() == releases
    for p in [releases, releases.parent, root]:
        s = p.lstat()
        assert stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022
    relative = pathlib.Path('deploy') / pathlib.Path(script).name
    assert str(relative) in ['deploy/backup-operations.sh', 'deploy/check-operations.sh']
    assert pathlib.Path(script).resolve(strict=True) == root / relative
    proof = root / 'release-proof.json'
    s = proof.lstat()
    assert stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022 and not proof.is_symlink()
    files = json.loads(proof.read_bytes())
    required = ['deploy/backup-operations.sh', 'deploy/check-operations.sh', 'deploy/verify-operations-release.py']
    assert all(n in files for n in required)
    for n, digest in files.items():
        name = pathlib.PurePosixPath(n)
        assert not name.is_absolute() and name.parts and all(p not in ('', '.', '..') for p in name.parts)
        p = root.joinpath(*name.parts)
        assert p.resolve() == p and p.is_relative_to(root)
        for parent in p.parents:
            if parent == releases:
                break
            s = parent.lstat()
            assert stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022
        s = p.lstat()
        assert stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022
        assert hashlib.sha256(p.read_bytes()).hexdigest() == digest
    return root


if __name__ == '__main__':
    try:
        assert len(sys.argv) == 2
        verify(sys.argv[1])
    except Exception:
        print('Rilis operasi belum terverifikasi; tidak ada backup atau pemeriksaan yang dijalankan.', file=sys.stderr)
        raise SystemExit(1)
