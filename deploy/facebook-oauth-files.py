"""Fixed Facebook configuration only. Never print environment or credential contents."""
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
 'SOSIOLAB_FACEBOOK_OAUTH_ENABLED': 'false',
 'FACEBOOK_APP_ID': '2021883725189492',
 'FACEBOOK_APP_SECRET_FILE': '/etc/sosiolab/keys/facebook-app-secret',
 'FACEBOOK_REDIRECT_URI': 'https://sosial.botmoni.com/oauth/facebook/callback',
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
   assert value == ('true' if key == 'SOSIOLAB_FACEBOOK_OAUTH_ENABLED' and mode in {'disable', 'verify-on'} else VALUES[key])
 if mode.startswith('verify-'):
  return text
 desired = {**VALUES, 'SOSIOLAB_FACEBOOK_OAUTH_ENABLED': 'true' if mode == 'enable' else 'false'}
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
 temporary = path.with_name(path.name + '.facebook-config-new')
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


def environment_fingerprint(text):
 import hashlib
 remaining=[]
 for line in text.splitlines(keepends=True):
  match=re.match(r'^\s*(?:export\s+)?([A-Z_]+)\s*=',line)
  if not match or match[1] not in VALUES:remaining.append(line)
 return hashlib.sha256(''.join(remaining).rstrip('\r\n').encode()).hexdigest()


def reuse_existing(text, root, uid, gid):
 values={}
 for line in text.splitlines():
  match=re.fullmatch(r'([A-Z_]+)=(.*)',line)
  if match:
   assert match[1] not in values
   values[match[1]]=match[2]
 for prefix in ['THREADS','INSTAGRAM']:
  if values.get(prefix+'_APP_ID')!=VALUES['FACEBOOK_APP_ID']:continue
  source=pathlib.Path(values.get(prefix+'_APP_SECRET_FILE',''))
  assert source==root/(prefix.lower()+'-app-secret')
  info=source.lstat();assert stat.S_ISREG(info.st_mode) and not source.is_symlink() and stat.S_IMODE(info.st_mode)==0o600 and info.st_uid==uid
  store_secret(root/'facebook-app-secret',source.read_bytes().strip(),uid,gid)
  return True
 return False


if __name__=='__main__':
 try:
  assert os.geteuid()==0 and len(sys.argv)==2
  mode=sys.argv[1];owner=pwd.getpwnam('sosiolab');secret=pathlib.Path('/etc/sosiolab/keys/facebook-app-secret')
  if mode=='secret':store_secret(secret,sys.stdin.buffer.read(257),owner.pw_uid,owner.pw_gid)
  elif mode=='reuse':
   if not reuse_existing(ENV.read_text(),secret.parent,owner.pw_uid,owner.pw_gid):sys.exit(20)
  else:
   assert mode in {'prepare','enable','disable','verify-off','verify-on','fingerprint'}
   assert ENV.is_file() and not ENV.is_symlink() and ENV.stat().st_uid==owner.pw_uid and stat.S_IMODE(ENV.stat().st_mode)==0o600
   with ENV.open('r',encoding='utf-8',newline='') as stream:text=stream.read()
   if mode=='fingerprint':print(environment_fingerprint(text))
   else:
    changed=transform(text,mode)
    if changed!=text:atomic_env(ENV,changed)
 except Exception:
  print('Konfigurasi Facebook belum lulus; nilai privat tidak dicetak.',file=sys.stderr);sys.exit(1)
