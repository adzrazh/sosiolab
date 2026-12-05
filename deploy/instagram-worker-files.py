"""Fixed-scope IG overlay with schema/backup-compatible rollback; no DB/service actions."""
import hashlib
import json
import os
import pathlib
import re
import stat
import sys
import tarfile

RELEASE = '/opt/sosiolab/releases/20261024-threads-operations'
MANIFEST = 'instagram-worker-manifest.json'
SOURCES = {'packages/database/migrations/013_instagram_images.sql', 'scripts/instagram-readiness.ts', 'packages/domain/instagram-readiness.ts', 'packages/database/migrations/014_instagram_media_fetch.sql', 'apps/web/server/app.ts', 'apps/worker/instagram.ts', 'packages/domain/instagram-connections.ts', 'packages/database/migrations/015_instagram_worker.sql', 'apps/web/client/InstagramImageReview.tsx', 'packages/domain/editorial.ts', 'packages/domain/editorial-types.ts', 'packages/providers/operation-notification.ts', 'deploy/sosiolab-instagram-worker.service', 'packages/providers/instagram-image.ts', 'packages/providers/instagram-publishing.ts', 'apps/web/server/instagram-publishing-routes.ts', 'packages/domain/scheduler-types.ts', 'scripts/backup.ts', 'scripts/operations-schema.mjs', 'package.json', 'apps/web/client/Panel.tsx', 'apps/web/client/threads-publishing.css', 'apps/web/server/f2-routes.ts', 'apps/web/server/instagram-media-routes.ts', 'apps/worker/threads-maintenance-index.ts', 'packages/domain/connection-access.ts', 'apps/web/client/Editorial.tsx', 'apps/web/client/InstagramPublishing.tsx', 'packages/domain/instagram-media.ts', 'packages/domain/scheduler.ts', 'deploy/backup-operations.sh', 'apps/web/client/InstagramConnections.tsx', 'packages/domain/instagram-media-fetch.ts', 'scripts/operations-schema.d.mts', 'apps/web/client/editorial.css', 'apps/worker/instagram-index.ts', 'packages/domain/instagram-images.ts', 'apps/web/server/index.ts', 'apps/web/server/runtime-config.ts', 'apps/worker/threads-maintenance.ts'}
NEW = {'packages/database/migrations/013_instagram_images.sql', 'scripts/instagram-readiness.ts', 'packages/domain/instagram-media-fetch.ts', 'packages/domain/instagram-readiness.ts', 'deploy/sosiolab-instagram-worker.service', 'packages/database/migrations/014_instagram_media_fetch.sql', 'apps/worker/instagram.ts', 'packages/database/migrations/015_instagram_worker.sql', 'apps/web/server/instagram-media-routes.ts', 'apps/web/client/InstagramImageReview.tsx', 'packages/providers/instagram-image.ts', 'packages/providers/instagram-publishing.ts', 'apps/web/server/instagram-publishing-routes.ts', 'apps/worker/instagram-index.ts', 'packages/domain/instagram-images.ts', 'apps/web/client/InstagramPublishing.tsx', 'packages/domain/instagram-media.ts'}
RETAIN = {'packages/database/migrations/013_instagram_images.sql', 'scripts/operations-schema.mjs', 'deploy/backup-operations.sh', 'scripts/operations-schema.d.mts', 'packages/database/migrations/015_instagram_worker.sql', 'scripts/backup.ts', 'packages/database/migrations/014_instagram_media_fetch.sql'}


def digest(data):
 return hashlib.sha256(data).hexdigest()


def target(root, name):
 assert isinstance(name, str) and name and '\\' not in name
 path = pathlib.PurePosixPath(name)
 assert not path.is_absolute() and '..' not in path.parts and str(path) == name
 current = root
 for part in path.parts:
  current = current / part
  assert not current.is_symlink()
 assert current.resolve().is_relative_to(root.resolve())
 return current


def file_bytes(path):
 info = path.lstat()
 assert stat.S_ISREG(info.st_mode) and not path.is_symlink()
 assert info.st_size <= 5 * 1024 * 1024
 return path.read_bytes()


def atomic(path, data):
 assert not path.is_symlink()
 path.parent.mkdir(parents=True, exist_ok=True)
 temporary = path.with_name(path.name + '.f5g-tmp')
 fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
 try:
  with os.fdopen(fd, 'wb') as stream:
   stream.write(data)
   stream.flush()
   os.fsync(stream.fileno())
  temporary.chmod(0o644)
  temporary.replace(path)
 finally:
  if temporary.exists():
   temporary.unlink()


def prepare(root, archive, private):
 assert root.is_dir() and not root.is_symlink()
 with tarfile.open(archive, 'r:gz') as packed:
  members = packed.getmembers()
  names = [item.name for item in members]
  assert len(names) == len(set(names)) and MANIFEST in names and len(names) == len(SOURCES) + 4
  assert all(item.isfile() and 0 <= item.size <= 5 * 1024 * 1024 for item in members)
  assert sum(item.size for item in members) < 10 * 1024 * 1024
  manifest = json.load(packed.extractfile(MANIFEST))
  assert manifest['base_release'] == RELEASE
  hashes, baseline = manifest['new_hashes'], manifest['base_hashes']
  assert set(hashes) == set(names) - {MANIFEST}
  assert SOURCES | {'dist/client/index.html'} <= set(hashes)
  assets = set(hashes) - SOURCES - {'dist/client/index.html'}
  assert len(assets) == 2 and {pathlib.Path(n).suffix for n in assets} == {'.js', '.css'}
  assert all(re.fullmatch(r'dist/client/assets/index-[A-Za-z0-9_-]+\.(js|css)', n) for n in assets)
  assert set(hashes) <= set(baseline) and len(baseline) < 500
  assert {'package.json', 'package-lock.json', 'packages/domain/scheduler.ts', 'apps/worker/threads-index.ts'} <= set(baseline)
  assert all(baseline[name] is None for name in NEW)
  migration_names = {n for n,v in baseline.items() if v is not None and n.startswith('packages/database/migrations/')}
  assert len(migration_names) == 12 and 'packages/database/migrations/012_instagram_connections.sql' in migration_names
  for name, expected in baseline.items():
   assert name in hashes or name in {'package.json', 'package-lock.json'} or re.fullmatch(r'(?:apps|packages|scripts|deploy)/[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|sql|sh|css|service|timer|py)', name)
   path = target(root, name)
   if expected is None:
    assert name in NEW | assets and not path.exists()
   else:
    assert re.fullmatch(r'[a-f0-9]{64}', expected) and digest(file_bytes(path)) == expected
  for name, expected in hashes.items():
   assert re.fullmatch(r'[a-f0-9]{64}', expected)
   data = packed.extractfile(name).read()
   assert digest(data) == expected
   patch = target(private / 'patch', name)
   patch.parent.mkdir(parents=True, exist_ok=True)
   patch.write_bytes(data)
  # Confirm transitive relative imports against the effective patched release.
  pending, seen = [pathlib.Path(n) for n in ['apps/web/server/index.ts','apps/worker/threads-index.ts','apps/worker/threads-maintenance-index.ts','scripts/operations-backup.ts','scripts/operations-receipt.ts','apps/worker/instagram-index.ts','scripts/instagram-readiness.ts']], set()
  while pending:
   name = pending.pop()
   if name in seen:
    continue
   seen.add(name)
   source = private / 'patch' / name if str(name) in hashes else target(root, str(name))
   for ref in re.findall(r"(?:from\s*|import\s*\(|import\s*)['\"](\.[^'\"]+)['\"]", file_bytes(source).decode()):
    path = (root / name.parent / ref).resolve()
    assert path.is_relative_to(root.resolve())
    candidates = [path.relative_to(root.resolve())]
    if path.suffix == '.js':
     candidates += [path.with_suffix(ext).relative_to(root.resolve()) for ext in ['.ts', '.tsx']]
    dependency = next((p for p in candidates if str(p) in hashes or target(root, str(p)).is_file()), None)
    assert dependency is not None, str(name)+':'+ref
    pending.append(dependency)
  for name in hashes:
   path = target(root, name)
   if path.exists():
    saved = target(private / 'before', name)
    saved.parent.mkdir(parents=True, exist_ok=True)
    saved.write_bytes(file_bytes(path))
  (private / 'manifest.json').write_text(json.dumps(manifest))
  return len(seen)


def install(root, private):
 manifest = json.loads((private / 'manifest.json').read_text())
 # HTML last; old hashed assets remain available to already-open browsers.
 for name in sorted(manifest['new_hashes'], key=lambda n: n == 'dist/client/index.html'):
  path = target(root, name)
  expected = manifest['base_hashes'][name]
  assert not path.exists() if expected is None else digest(file_bytes(path)) == expected
  data = file_bytes(target(private / 'patch', name))
  assert digest(data) == manifest['new_hashes'][name]
  atomic(path, data)
 verify(root, private)


def verify(root, private):
 manifest = json.loads((private / 'manifest.json').read_text())
 for name, expected in manifest['new_hashes'].items():
  assert digest(file_bytes(target(root, name))) == expected
 for name, expected in manifest['base_hashes'].items():
  if name not in manifest['new_hashes'] and expected is not None:
   assert digest(file_bytes(target(root, name))) == expected


def restore(root, private):
 manifest = json.loads((private / 'manifest.json').read_text())
 for name in manifest['new_hashes']:
  if name in RETAIN:
   data = file_bytes(target(private / 'patch', name))
   assert digest(data) == manifest['new_hashes'][name]
   atomic(target(root, name), data)
   continue
  path = target(root, name)
  expected = manifest['base_hashes'][name]
  if expected is None:
   # Unreferenced bundle assets are harmless and kept for browser compatibility.
   if name in NEW and path.exists():
    assert digest(file_bytes(path)) == manifest['new_hashes'][name]
    path.unlink()
  else:
   data = file_bytes(target(private / 'before', name))
   assert digest(data) == expected
   atomic(path, data)
 for name, expected in manifest['base_hashes'].items():
  if expected is not None and name not in RETAIN:
   assert digest(file_bytes(target(root, name))) == expected


def immutable_tree(root, private):
 manifest = json.loads((private / 'manifest.json').read_text())
 names = list(manifest['base_hashes'])
 for name in names:
  path = target(root, name)
  while path != root.parent:
   if path.exists():
    info = path.lstat()
    assert info.st_uid == 0 and not info.st_mode & 0o022 and not path.is_symlink()
   path = path.parent


if __name__ == '__main__':
 try:
  mode, release, private_path, *extra = sys.argv[1:]
  root, private = pathlib.Path(release), pathlib.Path(private_path)
  assert os.geteuid() == 0 and str(root) == RELEASE and root.resolve() == root
  assert re.fullmatch(r'/root/sosiolab-instagram-worker\.[A-Za-z0-9]{8}', str(private))
  assert not private.is_symlink() and private.stat().st_uid == 0 and not private.stat().st_mode & 0o077
  if mode == 'prepare':
   assert len(extra) == 1
   prepare(root, pathlib.Path(extra[0]), private)
   immutable_tree(root, private)
  else:
   assert not extra and mode in {'install', 'restore', 'verify'}
   immutable_tree(root, private)
   {'install': install, 'restore': restore, 'verify': verify}[mode](root, private)
 except Exception:
  print('Validasi file koneksi IG belum lulus; detail privat tidak dicetak.', file=sys.stderr)
  sys.exit(1)
