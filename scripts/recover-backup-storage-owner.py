"""Owner approval/TTY boundary for the explicitly bounded temporary-copy cleanup."""
import hashlib
import json
import pathlib
import subprocess
import sys

ROOT=pathlib.Path(__file__).resolve().parents[1]


def main():
    assert sys.argv[1:] in [['--check'],['--apply']]
    config=json.loads((ROOT/'.local/backup-storage-recovery/owner.json').read_text())
    assert hashlib.sha256((ROOT/config['archive']).read_bytes()).hexdigest()==config['archive_sha256']
    for helper in config['helpers'].values():assert hashlib.sha256((ROOT/helper['path']).read_bytes()).hexdigest()==helper['sha256']
    for name,digest in config['files'].items():assert hashlib.sha256((ROOT/name).read_bytes()).hexdigest()==digest
    if sys.argv[1:] == ['--check']:
        print('Paket pemulihan terverifikasi. Tidak ada SSH, sudo atau penghapusan.');return
    assert sys.stdin.isatty(),'owner_terminal_required'
    print('Membersihkan hanya cache duplikat terverifikasi dan snapshot gagal tanpa manifest yang medianya identik dengan media utama.')
    print('Semua dump DB lama, snapshot lengkap, backup valid, vault unik, database dan media utama tetap dipertahankan.')
    print('Memasang perbaikan backup streaming, lalu menguji backup/restore. Tidak ada migrasi atau restart web/worker.')
    print('Masukkan sudo langsung di terminal. Jika gagal, jangan ulang helper; minta agen membaca laporan aman.')
    result=subprocess.run(['ssh','-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',config['command']],timeout=2400)
    assert result.returncode==0,'recovery_unconfirmed'
    print('Helper selesai. Minta agen memverifikasi ruang, backup/offsite dan menyiapkan paket undangan terhadap baseline baru.')


if __name__=='__main__':
    try:main()
    except Exception:
        print('Pemulihan belum terkonfirmasi. Jangan ulang helper; beri tahu agen status terakhir tanpa password/log privat.');raise SystemExit(1)
