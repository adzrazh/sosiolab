import importlib.util
import pathlib
import sqlite3
import unittest

spec = importlib.util.spec_from_file_location('legacy_fence', pathlib.Path(__file__).parents[1]/'deploy'/'legacy-threads-fence.py')
fence = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fence)


class FenceTests(unittest.TestCase):
 def setUp(self):
  self.db = sqlite3.connect(':memory:')
  self.db.row_factory = sqlite3.Row
  self.db.executescript("""CREATE TABLE moni_threads_config(id INTEGER PRIMARY KEY,paused INTEGER DEFAULT 1,slots TEXT,worker_until TEXT,worker_status TEXT,heartbeat_at TEXT);
   CREATE TABLE moni_threads_connection(id INTEGER PRIMARY KEY,account_id TEXT,username TEXT,encrypted_token TEXT);
   CREATE TABLE moni_threads_posts(id INTEGER PRIMARY KEY,status TEXT,remote_id TEXT,published_at TEXT,lease_until TEXT,text TEXT);
   CREATE TABLE unrelated_finance(id INTEGER PRIMARY KEY,private_value TEXT);
   INSERT INTO moni_threads_config VALUES(1,0,'08:00,19:00',NULL,'idle','fixture');
   INSERT INTO moni_threads_connection VALUES(1,'28643684488624220','botmoniai','private-credential-fixture');
   INSERT INTO moni_threads_posts VALUES(1,'published','123','fixture',NULL,'private-content-fixture');
   INSERT INTO unrelated_finance VALUES(1,'private-finance-fixture');""")

 def tearDown(self):
  self.db.close()

 def test_atomic_fence_preserves_history_credentials_finance_and_heartbeat(self):
  before = self.db.execute('SELECT * FROM unrelated_finance').fetchall(), self.db.execute('SELECT * FROM moni_threads_posts').fetchall(), self.db.execute('SELECT * FROM moni_threads_connection').fetchall()
  result = fence.apply(self.db)
  self.assertTrue(result['fenced'])
  self.assertEqual(result['original_paused'], 0)
  self.assertEqual(result['trigger_count'], 5)
  self.assertEqual(before, (self.db.execute('SELECT * FROM unrelated_finance').fetchall(), self.db.execute('SELECT * FROM moni_threads_posts').fetchall(), self.db.execute('SELECT * FROM moni_threads_connection').fetchall()))
  self.db.execute("UPDATE moni_threads_config SET heartbeat_at='next',worker_status='paused',worker_until=NULL WHERE id=1")
  self.assertTrue(fence.verify(self.db, True)['acknowledged'])

 def test_stale_worker_cannot_commit_send_boundary_or_unpause_replace_delete(self):
  fence.apply(self.db)
  for sql in ["UPDATE moni_threads_config SET paused=0", "INSERT OR REPLACE INTO moni_threads_config(id,paused) VALUES(1,0)", 'DELETE FROM moni_threads_config', "UPDATE moni_threads_posts SET status='publishing' WHERE id=1", "INSERT INTO moni_threads_posts(id,status) VALUES(2,'publishing')"]:
   with self.assertRaises(sqlite3.IntegrityError):
    self.db.execute(sql)
  self.assertEqual(self.db.execute('SELECT paused FROM moni_threads_config').fetchone()[0], 1)
  self.db.execute('INSERT OR IGNORE INTO moni_threads_config(id) VALUES(1)')
  self.assertEqual(self.db.execute('SELECT count(*) FROM moni_threads_config').fetchone()[0], 1)

 def test_pending_review_and_live_lease_abort_without_fence_or_pause(self):
  for status in ['scheduled','preparing','publishing','review']:
   self.db.execute('UPDATE moni_threads_posts SET status=?', (status,));self.db.commit()
   with self.assertRaises(fence.FenceBlocked):
    fence.apply(self.db)
   self.assertFalse(fence.existing_triggers(self.db));self.assertEqual(self.db.execute('SELECT paused FROM moni_threads_config').fetchone()[0], 0)
  self.db.execute("UPDATE moni_threads_posts SET status='published',lease_until='future'");self.db.commit()
  with self.assertRaises(fence.FenceBlocked):
   fence.apply(self.db)
  self.db.execute('UPDATE moni_threads_posts SET lease_until=NULL');self.db.execute("UPDATE moni_threads_config SET worker_until='future'");self.db.commit()
  with self.assertRaises(fence.FenceBlocked):
   fence.apply(self.db)
  self.assertFalse(fence.existing_triggers(self.db))

 def test_identity_or_partial_fence_is_rejected_and_replay_stays_fenced(self):
  self.db.execute("UPDATE moni_threads_connection SET account_id='999'");self.db.commit()
  with self.assertRaises(fence.FenceBlocked):
   fence.apply(self.db)
  self.db.execute("UPDATE moni_threads_connection SET account_id='28643684488624220'");self.db.commit()
  result = fence.apply(self.db);repeated = fence.apply(self.db)
  self.assertEqual(result['history_sha256'], repeated['history_sha256']);self.assertTrue(repeated['already_fenced'])
  self.db.execute('DROP TRIGGER sosiolab_threads_pilot_publish_update');self.db.commit()
  with self.assertRaises(fence.FenceBlocked):
   fence.apply(self.db)


if __name__ == '__main__':
 unittest.main()
