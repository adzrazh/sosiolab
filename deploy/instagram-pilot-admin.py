"""Owner TTY controller. Never prints provider responses, env values or capability URLs."""
import hashlib
import datetime
import json
import os
import pathlib
import pwd
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import time

STAGE = pathlib.Path('/home/moni/sosiolab-stage-20261023-142739')
CURRENT = pathlib.Path('/opt/sosiolab/releases/20261024-threads-operations')
CURRENT_LINK = pathlib.Path('/opt/sosiolab/current')
PILOT = pathlib.Path('/opt/sosiolab/pilot/instagram-20261026')
ENV = pathlib.Path('/etc/sosiolab/sosiolab.env')
UNIT = pathlib.Path('/etc/systemd/system/sosiolab-instagram-worker.service')
NODE = '/opt/sosiolab/runtime/bin/node'
BACKUPS = pathlib.Path('/var/lib/sosiolab/operations-backups')
OPERATIONS = pathlib.Path('/var/lib/sosiolab/operations')
SITE = pathlib.Path('/etc/nginx/sites-available/sosial.botmoni.com')
PRIVATE_ROOT = pathlib.Path('/root')
PAYLOAD = {'apps/worker/instagram.ts', 'packages/providers/instagram-media-edge.ts', 'packages/domain/instagram-pilot-activation.ts', 'scripts/instagram-pilot.ts', 'target.json'}
RUNTIME_FILES = ['apps/worker/instagram.ts', 'packages/providers/instagram-media-edge.ts']
EXPECTED_TARGET = {'brand_id': '548dfdfd-6d8c-46fe-aa65-0e1fea4fa0b8', 'content_id': '4d34dda2-18eb-4f91-9d6c-69d535bd4d55', 'account_id': '81cd9cfd-f7a8-42cc-a824-4f48a2f23232', 'provider_account_id': '17841456222140616', 'subject_id': '29013552911600872', 'app_id': '2189865605278732', 'binding_version': 1, 'revision': 1, 'image_id': 'd0876a77-e944-4811-a8c9-3940708ff894', 'image_sha256': 'dd776c13dc5e86a1ff3ea7bd0692cb31d91064f3f97cb1c9c7e64687c27e1635', 'transform_hash': '3e635edbd49f2f5a2e5a0d70610181d9c06423bac291370bdd08ec366917f1b8', 'text_sha256': '711b042bffc79b4b60daaf4ac5132e264e57a2430cfbe6d08b5b8f1fddda134f', 'delay_minutes': 15}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def root_file(path, mode):
    metadata = path.lstat()
    assert stat.S_ISREG(metadata.st_mode) and metadata.st_uid == 0 and stat.S_IMODE(metadata.st_mode) == mode


def unpack(archive, destination):
    with tarfile.open(archive) as bundle:
        members = bundle.getmembers()
        assert len(members) == len(PAYLOAD) + 1
        assert {m.name for m in members} == PAYLOAD | {'manifest.json'}
        assert all(m.isfile() and 0 < m.size < 200000 for m in members)
        manifest = json.load(bundle.extractfile('manifest.json'))
        assert set(manifest['payload']) == PAYLOAD
        for member in members:
            data = bundle.extractfile(member).read()
            if member.name != 'manifest.json':
                assert sha(data) == manifest['payload'][member.name]
            path = destination / member.name
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as stream:
                stream.write(data)
    return manifest


def verify_tree(root, expected):
    assert root.is_dir() and not root.is_symlink()
    for name, digest in expected.items():
        assert name and not name.startswith('/') and '..' not in pathlib.PurePosixPath(name).parts
        path = root / name
        parent = path.parent
        while parent != root:
            assert parent.is_dir() and not parent.is_symlink()
            parent = parent.parent
        if digest is None:
            assert not path.exists() and not path.is_symlink()
        else:
            assert path.is_file() and not path.is_symlink() and sha(path.read_bytes()) == digest


def enabled_env(data):
    lines = data.decode().splitlines()
    for key in ['SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED', 'SOSIOLAB_INSTAGRAM_MEDIA_EDGE_VERIFIED']:
        found = [i for i, line in enumerate(lines) if line.startswith(key + '=')]
        assert len(found) <= 1
        if found:
            assert lines[found[0]].split('=', 1)[1] in ['false', 'true']
            lines[found[0]] = key + '=true'
        else:
            lines.append(key + '=true')
    return ('\n'.join(lines) + '\n').encode()


def write_env(data, owner):
    temporary = ENV.with_name('instagram-pilot.env.tmp')
    assert not temporary.exists() and not temporary.is_symlink()
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
        os.fchown(stream.fileno(), owner[0], owner[1])
    temporary.replace(ENV)


def safe_report(name, value):
    path = STAGE / name
    assert not path.is_symlink()
    temporary = path.with_suffix('.tmp')
    assert not temporary.exists() and not temporary.is_symlink()
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o640)
    with os.fdopen(fd, 'w') as stream:
        json.dump(value, stream, indent=2)
        os.fchown(stream.fileno(), 0, pwd.getpwnam('moni').pw_gid)
        os.fchmod(stream.fileno(), 0o640)
    temporary.replace(path)


def controller(mode, archive, private, executor=None, host_probe=None, error_observer=None):
    log = private / 'private-errors.txt'

    def command(args, *, timeout=180, input_data=None):
        if executor is not None:
            return executor(args, input_data)
        result = subprocess.run(args, input=input_data, capture_output=True, timeout=timeout, cwd=CURRENT)
        with log.open('ab') as stream:
            stream.write(result.stderr)
        assert result.returncode == 0
        return result.stdout

    def system(*args):
        return command(['systemctl', *args])

    def host():
        if host_probe is not None:
            return host_probe()
        files = {}
        audit = json.loads((STAGE / 'root-audit-report.json').read_text())
        for entry in audit['nginx_configs']:
            if 'sha256' in entry:
                p = pathlib.Path(entry['path'])
                assert p.resolve().is_relative_to(pathlib.Path('/etc/nginx'))
                assert sha(p.read_bytes()) == entry['sha256']
                files[str(p)] = entry['sha256']
        for name in ['web.service', 'postgres.service', 'threads-worker.service', 'threads-maintenance.service', 'threads-maintenance.timer', 'operations-check.service', 'operations-check.timer', 'operations-backup.service', 'operations-backup.timer']:
            p = pathlib.Path('/etc/systemd/system') / ('sosiolab-' + name)
            assert not p.is_symlink() and p.stat().st_uid == 0
            files[str(p)] = sha(p.read_bytes())
        pids = {}
        for name in ['sosiolab-web', 'sosiolab-postgres', 'sosiolab-threads-worker', 'nginx', 'pm2-moni']:
            system('is-active', '--quiet', name)
            pids[name] = system('show', '-p', 'MainPID', '--value', name).decode().strip()
            assert pids[name].isdigit() and int(pids[name]) > 0
        for name in ['threads-maintenance', 'operations-check', 'operations-backup']:
            unit = 'sosiolab-' + name + '.timer'
            system('is-active', '--quiet', unit)
            assert system('is-enabled', unit).strip() == b'enabled'
        children = {}
        for p in pathlib.Path('/proc').glob('[0-9]*/stat'):
            try:
                fields = p.read_text().split(') ', 1)[1].split()
                if fields[1] == pids['pm2-moni']:
                    children[p.parent.name] = fields[19]
            except (FileNotFoundError, PermissionError):
                continue
        main = pathlib.Path('/home/moni/.pm2/pids/botmoni-2.pid').read_text().strip()
        assert main in children
        return {'files': files, 'protected': {n: p for n, p in pids.items() if n not in ['sosiolab-web', 'sosiolab-threads-worker']}, 'pm2_children': children}

    def cli(action, path='plan.json', proof=None):
        args = ['runuser', '-u', 'sosiolab', '--', NODE, '--env-file=' + str(ENV), '--import', str(CURRENT / 'node_modules/tsx/dist/loader.mjs'), str(PILOT / 'scripts/instagram-pilot.ts'), action, str(PILOT / path)]
        if proof:
            args.append(str(PILOT / proof))
        return json.loads(command(args, timeout=45))

    def store(name, value, mode_bits=0o644):
        p = PILOT / name
        assert not p.exists() and not p.is_symlink()
        p.write_text(json.dumps(value, indent=2))
        p.chmod(mode_bits)

    def edge_policy(manifest):
        raw = command(['curl', '--silent', '--head', '--max-time', '10', '--proto', '=https', 'https://sosial.botmoni.com/provider-media/instagram/' + 'A' * 43 + '.jpg'])
        status = [line for line in raw.splitlines() if line.startswith(b'HTTP/')]
        assert status and status[-1].split()[1] == b'404'
        headers = dict(line.decode().lower().split(':', 1) for line in raw.splitlines() if b':' in line)
        assert 'no-store' in headers.get('cache-control', '') and headers.get('cf-cache-status', '').strip() in ['bypass', 'dynamic']
        return sha(json.dumps({'nginx_sha256': manifest['nginx_sha256'], 'worker_sha256': manifest['payload']['apps/worker/instagram.ts'], 'media_edge_sha256': manifest['payload']['packages/providers/instagram-media-edge.ts'], 'cache_control': 'no-store', 'cf_cache_status': headers['cf-cache-status'].strip()}).encode())

    def web_health():
        for attempt in range(25):
            try:
                status = command(['curl', '--silent', '--output', '/dev/null', '--write-out', '%{http_code}', '--connect-timeout', '2', '--max-time', '3', '-H', 'Host: sosial.botmoni.com', 'http://127.0.0.1:4310/health'], timeout=5)
                if status == b'200':
                    return
            except Exception:
                pass
            time.sleep(1)
        raise AssertionError()

    phase = 'preflight'
    owned = False
    try:
        payload = private / 'payload'
        payload.mkdir()
        manifest = unpack(archive, payload)
        assert CURRENT_LINK.resolve() == CURRENT
        assert sha(SITE.read_bytes()) == manifest['nginx_sha256']
        assert manifest['nginx_sha256'] == '9d0c45b3f5fc12d5b8a19d2bbdcab9ca5dd945ded4bb29edfcb61fe739830fb7'
        root_file(STAGE / 'instagram-worker-report.json', 0o640)
        previous = json.loads((STAGE / 'instagram-worker-report.json').read_text())
        assert previous['installed'] and previous['schema'] == '015_instagram_worker.sql' and previous['restore_tables'] == 46
        old_archive = STAGE / 'instagram-worker-20261025.tar.gz'
        assert not old_archive.is_symlink() and sha(old_archive.read_bytes()) == previous['archive_sha256'] == '300f5f6296db45eb2f69fd7021358c431445e87debc1449beefd9f7af324e98e'
        with tarfile.open(old_archive) as bundle:
            names = [n for n in bundle.getnames() if n.endswith('instagram-worker-manifest.json')]
            assert len(names) == 1
            old = json.load(bundle.extractfile(names[0]))
        assert manifest['base'] == {**old['base_hashes'], **old['new_hashes'], 'packages/providers/instagram-media-edge.ts': None}
        assert json.loads((payload / 'target.json').read_text()) == EXPECTED_TARGET
        if mode == 'prepare':
            assert not PILOT.is_symlink() and not UNIT.exists() and not UNIT.is_symlink()
            verify_tree(CURRENT, manifest['base'])
            before = host()
            if PILOT.exists():
                # Only the known pre-schedule permission failure can be recovered.
                failed = STAGE / 'instagram-pilot-status.json'
                root_file(failed, stat.S_IMODE(failed.stat().st_mode))
                assert stat.S_IMODE(failed.stat().st_mode) in [0o600, 0o640]
                prior = json.loads(failed.read_text())
                assert prior.get('completed') is False and prior.get('failed_step') == 'paused_guard' and prior.get('rollback_attempted') is True
                assert not (PILOT / 'plan.json').exists()
                assert not (STAGE / 'instagram-pilot-prepared.json').exists() and not (STAGE / 'instagram-pilot-activated.json').exists()
                root_file(PILOT / 'state.json', 0o600)
                saved = json.loads((PILOT / 'state.json').read_text())
                original = pathlib.Path(saved['private'])
                assert original.parent == PRIVATE_ROOT and original.name.startswith('sosiolab-instagram-pilot.') and not original.is_symlink()
                root_file(original / 'environment.before', 0o600)
                assert ENV.read_bytes() == (original / 'environment.before').read_bytes() and before == saved['host']
                assert not (private / 'failed-preparation').exists()
                PILOT.rename(private / 'failed-preparation')
                # Publish only the already safe status, never private stderr/env.
                safe_report('instagram-pilot-status.json', prior)
            owner = ENV.stat()
            assert not ENV.is_symlink() and stat.S_IMODE(owner.st_mode) == 0o600
            shutil.copyfile(ENV, private / 'environment.before')
            (private / 'environment.before').chmod(0o600)
            for name in RUNTIME_FILES:
                p = CURRENT / name
                if p.exists():
                    backup = private / ('before-' + p.name)
                    backup.write_bytes(p.read_bytes())
            PILOT.mkdir(parents=True, mode=0o755)
            PILOT.chmod(0o755)
            store('state.json', {'private': str(private), 'owner': [owner.st_uid, owner.st_gid], 'host': before}, 0o600)
            owned = True
            for name in ['packages/domain/instagram-pilot-activation.ts', 'scripts/instagram-pilot.ts', 'target.json']:
                p = PILOT / name
                p.parent.mkdir(parents=True, exist_ok=True)
                parent = p.parent
                while parent != PILOT:
                    assert not parent.is_symlink()
                    parent.chmod(0o755)
                    parent = parent.parent
                p.write_bytes((payload / name).read_bytes())
                p.chmod(0o644)
            for p in (CURRENT / 'packages').iterdir():
                if p.name == 'domain':
                    for item in p.iterdir():
                        target = PILOT / 'packages/domain' / item.name
                        if not target.exists():
                            target.symlink_to(item)
                else:
                    (PILOT / 'packages' / p.name).symlink_to(p, target_is_directory=p.is_dir())
            for name in ['apps', 'node_modules']:
                (PILOT / name).symlink_to(CURRENT / name, target_is_directory=True)
            (PILOT / 'package.json').write_text('{"type":"module"}')
            (PILOT / 'package.json').chmod(0o644)
            phase = 'paused_guard'
            cli('guard', 'target.json')
            phase = 'source'
            for name in RUNTIME_FILES:
                p = CURRENT / name
                p.write_bytes((payload / name).read_bytes())
                p.chmod(0o644)
            phase = 'edge_preflight'
            edge_policy(manifest)
            phase = 'runtime'
            write_env(enabled_env((private / 'environment.before').read_bytes()), [owner.st_uid, owner.st_gid])
            system('restart', 'sosiolab-threads-worker')
            system('restart', 'sosiolab-web')
            web_health()
            UNIT.write_bytes((CURRENT / 'deploy/sosiolab-instagram-worker.service').read_bytes())
            UNIT.chmod(0o644)
            system('daemon-reload')
            system('start', 'sosiolab-instagram-worker')
            assert system('is-enabled', 'sosiolab-instagram-worker').strip() == b'static'
            phase = 'heartbeat'
            for attempt in range(30):
                if cli('ready', 'target.json')['ready']:
                    break
                time.sleep(1)
            else:
                raise AssertionError()
            phase = 'schedule'
            plan = cli('prepare', 'target.json')
            store('plan.json', plan)
            phase = 'backup46'
            system('start', 'sosiolab-operations-backup')
            backup = json.loads((BACKUPS / 'latest.json').read_text())
            assert backup['restore_tables'] == 46 and backup['main_mfa_after_restore'] == 'valid'
            store('backup.json', backup)
            assert host() == before
            verify_tree(CURRENT, {**manifest['base'], **{n: manifest['payload'][n] for n in RUNTIME_FILES}})
            safe_report('instagram-pilot-prepared.json', {'prepared': True, 'accounts_paused': True, 'runtime_enabled': True, 'backup_generation': backup['generation'], 'restore_tables': 46, **plan})
            scheduled = datetime.datetime.fromisoformat(plan['scheduled_at'].replace('Z', '+00:00')).astimezone(datetime.timezone(datetime.timedelta(hours=7)))
            print('Jadwal pilot @terbitwebid: ' + scheduled.strftime('%d-%m-%Y %H:%M WIB') + ' (belum dilepas dari jeda).')
            print('Persiapan pilot IG dan backup/restore46 selesai; semua akun masih dijeda, offsite harus diverifikasi sebelum aktivasi.')
        else:
            state = json.loads((PILOT / 'state.json').read_text())
            root_file(PILOT / 'state.json', 0o600)
            assert not (STAGE / 'instagram-pilot-activated.json').exists()
            owned = True
            verify_tree(CURRENT, {**manifest['base'], **{n: manifest['payload'][n] for n in RUNTIME_FILES}})
            assert host() == state['host']
            cli('inspect')
            phase = 'receipt'
            command(['/bin/bash', str(CURRENT / 'deploy/check-operations.sh')])
            backup = json.loads((PILOT / 'backup.json').read_text())
            latest = json.loads((BACKUPS / 'latest.json').read_text())
            assert latest == backup
            receipt = OPERATIONS / ('receipt-' + backup['generation'] + '.json')
            root_file(receipt, 0o600)
            phase = 'edge'
            web_health()
            edge_sha = edge_policy(manifest)
            data_name = [n for n in backup['encrypted_files'] if n.startswith('sosiolab-data-')][0]
            store('proof.json', {'backup_sha256': backup['encrypted_files'][data_name], 'backup_created_at': backup['created_at'], 'offsite_verified': True, 'source_verified': True, 'edge_verified': True, 'edge_sha256': edge_sha})
            phase = 'activate'
            activated = cli('activate', proof='proof.json')
            safe_report('instagram-pilot-activated.json', {**activated, 'offsite_verified': True, 'restore_tables': 46, 'backup_generation': backup['generation'], 'protected_apps_unchanged': host() == state['host'], 'unit_enabled_at_boot': False, 'public_result_verified': False})
            print('Pilot Instagram teraktivasi sesuai snapshot; waktu dan hasil akan diverifikasi agen. Tidak ada izin akun lain.')
        safe_report('instagram-pilot-status.json', {'completed': mode == 'activate', 'phase_completed': True, 'phase': mode, 'publishing_not_confirmed': mode != 'activate'})
    except Exception as error:
        if error_observer is not None:
            error_observer(error)
        # Best effort pause before process/config rollback. Never erase provider evidence.
        if owned:
            try:
                if (PILOT / 'plan.json').is_file():
                    cli('stop')
            except Exception:
                pass
            try:
                command(['systemctl', 'stop', 'sosiolab-instagram-worker'], timeout=350)
            except Exception:
                pass
            state = json.loads((PILOT / 'state.json').read_text())
            original = pathlib.Path(state['private'])
            assert original.parent == PRIVATE_ROOT and original.name.startswith('sosiolab-instagram-pilot.')
            write_env((original / 'environment.before').read_bytes(), state['owner'])
            for name in RUNTIME_FILES:
                backup = original / ('before-' + pathlib.Path(name).name)
                target = CURRENT / name
                if backup.is_file():
                    target.write_bytes(backup.read_bytes())
                elif target.exists():
                    target.unlink()
            try:
                command(['systemctl', 'restart', 'sosiolab-web'], timeout=60)
            except Exception:
                pass
        safe_report('instagram-pilot-status.json', {'completed': False, 'failed_step': phase, 'publishing_not_confirmed': True, 'rollback_attempted': owned})
        print('Tahap pilot IG belum selesai. Akun belum boleh mengirim; kategori aman tersedia. Jangan kirim log privat.')
        return 1
    return 0


if __name__ == '__main__':
    assert os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'moni' and os.isatty(0)
    mode, archive, private = sys.argv[1:]
    assert mode in ['prepare', 'activate']
    def interrupted(_number, _frame):
        raise RuntimeError('owner_terminal_interrupted')
    for number in [signal.SIGHUP, signal.SIGINT, signal.SIGTERM]:
        signal.signal(number, interrupted)
    sys.exit(controller(mode, pathlib.Path(archive), pathlib.Path(private)))
