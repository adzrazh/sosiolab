"""Fixed-scope UX6 schema015 UI/read-model overlay; no database or service actions."""
import hashlib
import json
import os
import pathlib
import re
import stat
import sys
import tarfile

RELEASE = '/opt/sosiolab/releases/20261024-threads-operations'
MANIFEST = 'ui-workspace-manifest.json'
BACKEND = {'apps/web/server/app.ts','packages/domain/dashboard.ts','packages/domain/publishing-calendar.ts','packages/domain/instagram-operations.ts'}
CLIENT = { 'apps/web/client/'+name for name in ['AccountTarget.tsx','Accounts.tsx','BrandContext.tsx','Calendar.tsx','Dashboard.tsx','Delegation.tsx','Dialog.tsx','Editorial.tsx','InstagramConnections.tsx','InstagramImageReview.tsx','InstagramOperations.tsx','LiveConnections.tsx','Panel.tsx','PolicyContent.ts','Public.tsx','Scheduler.tsx','ThreadsGuide.tsx','ThreadsOperations.tsx','ThreadsPublishing.tsx','InstagramPublishing.tsx','api.ts','main.tsx','types.ts','ui.tsx','vite-env.d.ts','accounts.css','calendar.css','delegation.css','editorial.css','instagram-operations.css','scheduler.css','styles.css','threads-publishing.css','workspace.css'] }
SOURCES=BACKEND|CLIENT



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
 temporary = path.with_name(path.name + '.ux6-tmp')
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
  assert len(names) == len(set(names)) and MANIFEST in names and 5 < len(names) < 80
  assert all(item.isfile() and 0 <= item.size <= 5 * 1024 * 1024 for item in members)
  assert sum(item.size for item in members) < 10 * 1024 * 1024
  manifest = json.load(packed.extractfile(MANIFEST))
  assert manifest['base_release'] == RELEASE and manifest['schema']=='015_instagram_worker.sql' and manifest['version']==1
  hashes, baseline = manifest['new_hashes'], manifest['base_hashes']
  assert set(hashes) == set(names) - {MANIFEST}
  assert BACKEND | {'dist/client/index.html'} <= set(hashes)
  assets = set(hashes) - SOURCES - {'dist/client/index.html'}
  assert len(assets) == 3 and sum(n.endswith('.js') for n in assets)==2 and sum(n.endswith('.css') for n in assets)==1
  assert all(re.fullmatch(r'dist/client/assets/(?:index|Calendar)-[A-Za-z0-9_-]+\.(js|css)', n) for n in assets)
  assert set(hashes) <= set(baseline) and len(baseline) < 500
  assert {'package.json', 'package-lock.json', 'packages/domain/scheduler.ts', 'apps/worker/threads-index.ts'} <= set(baseline)
  migration_names = {n for n in baseline if n.startswith('packages/database/migrations/')}
  assert len(migration_names) == 15 and 'packages/database/migrations/015_instagram_worker.sql' in migration_names
  for name, expected in baseline.items():
   assert name in hashes or name in {'package.json', 'package-lock.json'} or re.fullmatch(r'(?:apps|packages|scripts|deploy)/[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|sql|sh|css|service|timer|py)', name)
   path = target(root, name)
   if expected is None:
    assert name in SOURCES | assets and not path.exists()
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
  pending, seen = [pathlib.Path('apps/web/server/index.ts')], set()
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
    assert dependency is not None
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
  if name not in manifest['new_hashes']:
   assert digest(file_bytes(target(root, name))) == expected


def restore(root, private):
 manifest = json.loads((private / 'manifest.json').read_text())
 for name in manifest['new_hashes']:
  path = target(root, name)
  expected = manifest['base_hashes'][name]
  if expected is None:
   # Unreferenced bundle assets are harmless and kept for browser compatibility.
   if name in SOURCES and path.exists():
    assert digest(file_bytes(path)) == manifest['new_hashes'][name]
    path.unlink()
  else:
   data = file_bytes(target(private / 'before', name))
   assert digest(data) == expected
   atomic(path, data)
 for name, expected in manifest['base_hashes'].items():
  if expected is not None:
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
  assert re.fullmatch(r'/root/sosiolab-ui-workspace\.[A-Za-z0-9]{8}', str(private))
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
  print('Validasi file UX6 belum lulus; detail privat tidak dicetak.', file=sys.stderr)
  sys.exit(1)
