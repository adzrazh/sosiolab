"""Fixed IG configuration only. Never print environment or credential contents."""
import hashlib
import io
import json
import os
import pathlib
import pwd
import re
import stat
import sys
import tarfile

ENV = pathlib.Path('/etc/sosiolab/sosiolab.env')
VALUES = {
 'SOSIOLAB_INSTAGRAM_OAUTH_ENABLED': 'false',
 'INSTAGRAM_APP_ID': '2189865605278732',
 'INSTAGRAM_APP_SECRET_FILE': '/etc/sosiolab/keys/instagram-app-secret',
 'INSTAGRAM_REDIRECT_URI': 'https://sosial.botmoni.com/oauth/instagram/callback',
}


def transform(text, mode):
 assert mode in {'prepare', 'enable', 'disable', 'verify-off', 'verify-on'}
 lines = text.splitlines(keepends=True)
 found = {}
 for i, line in enumerate(lines):
  match = re.match(r'^\s*(?:export\s+)?([A-Z_]+)\s*=', line)
  if not match or match[1] not in VALUES:
   continue
  key = match[1]
  assert key not in found and line.rstrip('\r\n') == key + '=' + line.rstrip('\r\n').split('=', 1)[1]
  found[key] = (i, line.rstrip('\r\n').split('=', 1)[1])
 if mode == 'prepare':
  assert all(value == VALUES[key] for key, (_, value) in found.items())
 else:
  assert set(found) == set(VALUES)
  for key, (_, value) in found.items():
   assert value == ('true' if key == 'SOSIOLAB_INSTAGRAM_OAUTH_ENABLED' and mode in {'disable', 'verify-on'} else VALUES[key])
 if mode.startswith('verify-'):
  return text
 desired = {**VALUES, 'SOSIOLAB_INSTAGRAM_OAUTH_ENABLED': 'true' if mode == 'enable' else 'false'}
 for key, value in desired.items():
  if key in found:
   i = found[key][0]
   ending = '\r\n' if lines[i].endswith('\r\n') else '\n' if lines[i].endswith('\n') else ''
   lines[i] = key + '=' + value + ending
 result = ''.join(lines)
 missing = [key for key in desired if key not in found]
 if missing:
  result += '' if not result or result.endswith('\n') else '\n'
  result += ''.join(key + '=' + desired[key] + '\n' for key in missing)
 return result


def atomic_env(path, text):
 assert path.is_file() and not path.is_symlink()
 info = path.stat()
 assert stat.S_IMODE(info.st_mode) == 0o600
 temporary = path.with_name(path.name + '.instagram-config-new')
 fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
 try:
  with os.fdopen(fd, 'w', encoding='utf-8', newline='') as stream:
   stream.write(text)
   stream.flush()
   os.fsync(stream.fileno())
   os.fchown(stream.fileno(), info.st_uid, info.st_gid)
  temporary.replace(path)
 finally:
  if temporary.exists():
   temporary.unlink()


def safe_report(path, data):
 assert not path.is_symlink()
 fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o640)
 with os.fdopen(fd, 'w', encoding='utf-8') as stream:
  json.dump(data, stream, indent=2)
  os.fchmod(stream.fileno(), 0o640)
  os.fchown(stream.fileno(), 0, pwd.getpwnam('moni').pw_gid)


def store_secret(path, data, uid, gid):
 assert re.fullmatch(rb'[A-Za-z0-9_-]{16,256}', data) and not path.is_symlink()
 fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
 try:
  with os.fdopen(fd, 'wb') as stream:
   stream.write(data)
   stream.flush()
   os.fsync(stream.fileno())
   os.fchown(stream.fileno(), uid, gid)
 except Exception:
  path.unlink()
  raise


def source_gate(stage):
 archive = stage / 'instagram-connections-20261025.tar.gz'
 assert archive.is_file() and not archive.is_symlink()
 data = archive.read_bytes()
 assert hashlib.sha256(data).hexdigest() == '4b3400351a8a4a098aa42121bf9d4feacc7a31233abcc2939c1e06c65305bfad'
 with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as packed:
  manifest = json.load(packed.extractfile('instagram-connections-manifest.json'))
 root = pathlib.Path('/opt/sosiolab/releases/20261024-threads-operations')
 assert root.resolve() == root and pathlib.Path('/opt/sosiolab/current').resolve() == root
 for name, digest in {**manifest['base_hashes'], **manifest['new_hashes']}.items():
  if digest is None:
   continue
  path = root / name
  assert path.resolve().is_relative_to(root) and not path.is_symlink()
  current = root
  for part in pathlib.PurePosixPath(name).parts:
   current = current / part
   info = current.stat()
   assert not current.is_symlink() and info.st_uid == 0 and not info.st_mode & 0o022
  info = path.stat()
  assert info.st_uid == 0 and not info.st_mode & 0o022
  assert hashlib.sha256(path.read_bytes()).hexdigest() == digest
 report = stage / 'instagram-connections-report.json'
 assert report.stat().st_uid == 0 and stat.S_IMODE(report.stat().st_mode) == 0o640 and not report.is_symlink()
 value = json.loads(report.read_text())
 assert value['installed'] and value['schema'] == '012_instagram_connections.sql' and value['restore_tables'] == 41


if __name__ == '__main__':
 try:
  mode = sys.argv[1]
  assert os.geteuid() == 0
  if mode == 'source':
   assert len(sys.argv) == 2
   source_gate(pathlib.Path('/home/moni/sosiolab-stage-20261023-142739'))
  elif mode == 'secret':
   assert len(sys.argv) == 2
   owner = pwd.getpwnam('sosiolab')
   store_secret(pathlib.Path('/etc/sosiolab/keys/instagram-app-secret'), sys.stdin.buffer.read(257), owner.pw_uid, owner.pw_gid)
  else:
   assert len(sys.argv) == 2 and mode in {'prepare', 'enable', 'disable', 'verify-off', 'verify-on'}
   assert ENV.stat().st_uid == pwd.getpwnam('sosiolab').pw_uid
   with ENV.open('r', encoding='utf-8', newline='') as stream:
    text = stream.read()
   changed = transform(text, mode)
   if changed != text:
    atomic_env(ENV, changed)
 except Exception:
  print('Pemeriksaan konfigurasi IG belum lulus; nilai privat tidak dicetak.', file=sys.stderr)
  sys.exit(1)
