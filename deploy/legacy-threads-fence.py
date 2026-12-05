"""Targeted handover fence. Never imports BotMoni runtime, credentials or financial tables."""
import argparse
import datetime
import hashlib
import json
import os
import pathlib
import sqlite3

ACCOUNT = '28643684488624220'
USERNAME = 'botmoniai'
DATABASE = '/home/moni/botmoni/BotMoni/data/botmoni.db'
PREFIX = 'sosiolab_threads_pilot_'
TRIGGERS = {
 PREFIX+'config_update': "CREATE TRIGGER sosiolab_threads_pilot_config_update BEFORE UPDATE OF paused ON moni_threads_config WHEN NEW.paused<>1 BEGIN SELECT RAISE(ABORT,'sosiolab_threads_fenced'); END",
 PREFIX+'config_insert': "CREATE TRIGGER sosiolab_threads_pilot_config_insert BEFORE INSERT ON moni_threads_config WHEN NEW.paused<>1 BEGIN SELECT RAISE(ABORT,'sosiolab_threads_fenced'); END",
 PREFIX+'config_delete': "CREATE TRIGGER sosiolab_threads_pilot_config_delete BEFORE DELETE ON moni_threads_config BEGIN SELECT RAISE(ABORT,'sosiolab_threads_fenced'); END",
 PREFIX+'publish_update': "CREATE TRIGGER sosiolab_threads_pilot_publish_update BEFORE UPDATE OF status ON moni_threads_posts WHEN NEW.status='publishing' BEGIN SELECT RAISE(ABORT,'sosiolab_threads_fenced'); END",
 PREFIX+'publish_insert': "CREATE TRIGGER sosiolab_threads_pilot_publish_insert BEFORE INSERT ON moni_threads_posts WHEN NEW.status='publishing' BEGIN SELECT RAISE(ABORT,'sosiolab_threads_fenced'); END",
}


class FenceBlocked(Exception):
 def __init__(self, reason):
  self.reason = reason
  super().__init__(reason)


def state(db):
 db.row_factory = sqlite3.Row
 account = db.execute('SELECT account_id,username FROM moni_threads_connection WHERE id=1').fetchone()
 if not account or account['account_id'] != ACCOUNT or account['username'] != USERNAME:
  raise FenceBlocked('legacy_identity_mismatch')
 config = db.execute('SELECT paused,slots,worker_until,worker_status,heartbeat_at FROM moni_threads_config WHERE id=1').fetchone()
 if not config:
  raise FenceBlocked('legacy_configuration_missing')
 pending = db.execute("SELECT count(*) FROM moni_threads_posts WHERE status IN ('scheduled','preparing','publishing','review') OR lease_until IS NOT NULL").fetchone()[0]
 history = [dict(r) for r in db.execute('SELECT id,status,remote_id,published_at FROM moni_threads_posts ORDER BY id')]
 return {'account_id': ACCOUNT, 'username': USERNAME, 'config': dict(config), 'unresolved': pending,
         'published': db.execute("SELECT count(*) FROM moni_threads_posts WHERE status='published'").fetchone()[0],
         'history_sha256': hashlib.sha256(json.dumps(history, sort_keys=True).encode()).hexdigest()}


def existing_triggers(db):
 return dict(db.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name LIKE ?", (PREFIX+'%',)))


def verify(db, ack=False):
 current = state(db)
 if current['config']['paused'] != 1 or existing_triggers(db) != TRIGGERS:
  raise FenceBlocked('legacy_fence_mismatch')
 if current['unresolved']:
  raise FenceBlocked('legacy_unresolved_work')
 if ack and (current['config']['worker_until'] is not None or current['config']['worker_status'] != 'paused'):
  raise FenceBlocked('legacy_ack_pending')
 return {**current, 'fenced': True, 'trigger_count': len(TRIGGERS), 'acknowledged': current['config']['worker_status'] == 'paused', 'publisher_process_stopped': False}


def apply(db):
 db.execute('BEGIN IMMEDIATE')
 try:
  before = state(db)
  found = existing_triggers(db)
  if found:
   result = verify(db)
   db.rollback()
   return {**result, 'already_fenced': True}
  if before['unresolved']:
   raise FenceBlocked('legacy_unresolved_work')
  if before['config']['worker_until'] is not None:
   raise FenceBlocked('legacy_worker_busy')
  for sql in TRIGGERS.values():
   db.execute(sql)
  db.execute('UPDATE moni_threads_config SET paused=1 WHERE id=1')
  after = verify(db)
  if after['history_sha256'] != before['history_sha256'] or after['config']['slots'] != before['config']['slots']:
   raise FenceBlocked('legacy_history_changed')
  db.commit()
  return {**after, 'original_paused': before['config']['paused'], 'already_fenced': False}
 except Exception:
  db.rollback()
  raise


def main():
 parser = argparse.ArgumentParser()
 parser.add_argument('mode', choices=['inspect', 'apply', 'verify', 'verify-ack'])
 args = parser.parse_args()
 path = pathlib.Path(DATABASE)
 if path.is_symlink() or str(path.resolve()) != DATABASE or not path.is_file() or path.stat().st_uid != os.getuid():
  raise FenceBlocked('legacy_path_owner_mismatch')
 db = sqlite3.connect('file:'+DATABASE+'?mode='+('rw' if args.mode == 'apply' else 'ro'), uri=True, timeout=5)
 try:
  if args.mode != 'apply':
   db.execute('PRAGMA query_only=ON')
  result = apply(db) if args.mode == 'apply' else state(db) if args.mode == 'inspect' else verify(db, args.mode == 'verify-ack')
  print(json.dumps({**result, 'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}))
 finally:
  db.close()


if __name__ == '__main__':
 try:
  main()
 except FenceBlocked as error:
  print(json.dumps({'fenced': False, 'reason': error.reason}))
  raise SystemExit(3 if error.reason in ['legacy_worker_busy', 'legacy_ack_pending'] else 1)
 except Exception:
  print(json.dumps({'fenced': False, 'reason': 'legacy_fence_unavailable'}))
  raise SystemExit(1)
