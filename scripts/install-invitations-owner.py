"""Run only in the owner's terminal; sudo password goes directly to SSH/TTY."""
import hashlib
import json
import pathlib
import subprocess
import sys

ROOT=pathlib.Path(__file__).resolve().parents[1]


def main():
 assert sys.argv[1:] in [[],['--check']]
 config=json.loads((ROOT/'.local/invitations-release/owner.json').read_text())
 assert hashlib.sha256((ROOT/config['archive']).read_bytes()).hexdigest()==config['archive_sha256']
 assert hashlib.sha256((ROOT/'deploy/invitations-release.py').read_bytes()).hexdigest()==config['installer_sha256']
 for name,digest in config['files'].items():
  relative=pathlib.PurePosixPath(name)
  assert not relative.is_absolute() and '..' not in relative.parts
  assert hashlib.sha256((ROOT/name).read_bytes()).hexdigest()==digest,'source_changed_since_pack'
 if sys.argv[1:]:
  print('Paket undangan dan installer terverifikasi. Tidak ada SSH, sudo atau perubahan produksi.');return
 assert sys.stdin.isatty(),'owner_terminal_required'
 print('Memasang undangan dan ruang kerja terpisah dengan migrasi023 serta backup57.')
 print('Web/worker SosioLab direstart hanya pada jendela tanpa pengiriman aktif/jadwal dekat.')
 print('Masukkan sudo langsung di terminal. Jika gagal, jangan ulang helper; minta agen memeriksa laporan.')
 result=subprocess.run(['ssh','-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',config['command']],cwd=ROOT,timeout=1800)
 assert result.returncode==0,'installation_unconfirmed'
 print('Helper selesai. Minta agen memverifikasi produksi dan backup/offsite sebelum menyatakan semuanya terverifikasi.')


if __name__=='__main__':
 try:main()
 except Exception:
  print('Pemasangan belum terkonfirmasi. Jangan ulang helper; beri tahu agen pesan terakhir tanpa password/log privat.');raise SystemExit(1)
