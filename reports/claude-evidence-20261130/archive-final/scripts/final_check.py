"""Final check after patching: 7-Zip full test, SHA-256 of the package, write zip-result.json.
Usage: python -I -X utf8 final_check.py <archive_dir> <zip>"""
import hashlib, json, os, subprocess, sys, time

A, ZP = sys.argv[1:3]
r = subprocess.run([r'C:\Program Files\7-Zip\7z.exe', 't', ZP], capture_output=True, text=True, errors='ignore')
lines = [l for l in (r.stdout + r.stderr).splitlines() if l.strip()]
print('7z exit', r.returncode, lines[-4:], flush=True)
h = hashlib.sha256()
with open(ZP, 'rb') as f:
    for b in iter(lambda: f.read(16 << 20), b''):
        h.update(b)
prev = json.load(open(os.path.join(A, 'inv', 'zip-result.json'), encoding='utf-8'))
info = {**prev, 'bytes': os.path.getsize(ZP), 'sha256': h.hexdigest(), 'sevenzip_test_exit': r.returncode,
        'sevenzip_test_tail': lines[-4:], 'checked': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'note': 'BAO_CAO.html đặt ở đầu tệp (offset 0) để 7-Zip/Explorer nhận dạng; vùng byte cũ không dùng được ghi số 0'}
json.dump(info, open(os.path.join(A, 'inv', 'zip-result.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('FINAL', json.dumps({k: info[k] for k in ('path', 'bytes', 'sha256', 'members', 'data_members', 'sevenzip_test_exit')}, ensure_ascii=False))
