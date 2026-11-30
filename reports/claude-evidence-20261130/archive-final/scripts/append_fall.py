"""Append the fall-study members to the existing package in place and replace its two documents.

1. Back up the central directory (start_dir..EOF) and the leading region [0, first member after BAO_CAO.html)
   to inv/ (restore = truncate at the old start_dir, write the CD backup back, write the leading backup at 0).
2. ZipFile mode 'a': drop the old DANH_MUC_TUNG_TEP.csv / BAO_CAO.html entries, write the new members
   (STORED for media/archives/images, DEFLATED for text), then the new CSV.
3. Write the new BAO_CAO.html as a real member at offset 0 (7-Zip/Explorer look for 'PK' there).
4. Zero the orphaned bytes (old CSV, rest of the old leading region).
5. Re-open, check names, re-hash every new member against the catalogue.
Usage: python -I -X utf8 append_fall.py <archive_dir> <zip> <csv> <html> [--dry-run]"""
import hashlib, json, os, shutil, sys, time, zipfile, zlib

A, ZP, CSVP, HTMLP = sys.argv[1:5]
DRY = '--dry-run' in sys.argv
DOCS = ('DANH_MUC_TUNG_TEP.csv', 'BAO_CAO.html')
STORE = ('.mp4', '.avi', '.zip', '.jpg', '.png')
log = open(os.path.join(A, 'inv', 'append-fall.log'), 'a', encoding='utf-8')


def say(*a):
    m = time.strftime('%H:%M:%S ') + ' '.join(str(x) for x in a)
    print(m, flush=True); log.write(m + '\n'); log.flush()


rows = [json.loads(l) for l in open(os.path.join(A, 'inv', 'plan-fall.jsonl'), encoding='utf-8')]
new = [r for r in rows if r['status'] == 'Có trong gói']
need = sum(r['size'] for r in new) + os.path.getsize(CSVP) + (1 << 30)
free = shutil.disk_usage(os.path.dirname(ZP)).free
say('new members', len(new), 'bytes', sum(r['size'] for r in new), 'need', need, 'free', free)
if free < need:
    raise SystemExit('not enough space')

with zipfile.ZipFile(ZP) as z:
    infos = z.infolist(); start_dir = z.start_dir
    names = {i.filename for i in infos}
clash = [r['zip'] for r in new if r['zip'] in names]
if clash:
    raise SystemExit(f'name clash: {clash[:3]}')
by_off = sorted(infos, key=lambda i: i.header_offset)
offs = [i.header_offset for i in by_off]
nxt = lambda off: min([o for o in offs if o > off] + [start_dir])
html_old = next(i for i in infos if i.filename == 'BAO_CAO.html')
csv_old = next(i for i in infos if i.filename == 'DANH_MUC_TUNG_TEP.csv')
if html_old.header_offset != 0:
    raise SystemExit('BAO_CAO.html is not at offset 0')
lead_end = nxt(0)
csv_range = (csv_old.header_offset, nxt(csv_old.header_offset))
html = open(HTMLP, 'rb').read()
co = zlib.compressobj(9, zlib.DEFLATED, -15); comp = co.compress(html) + co.flush()
zi_html = zipfile.ZipInfo('BAO_CAO.html', date_time=time.localtime(os.path.getmtime(HTMLP))[:6])
zi_html.compress_type = zipfile.ZIP_DEFLATED; zi_html.CRC = zlib.crc32(html) & 0xFFFFFFFF
zi_html.file_size = len(html); zi_html.compress_size = len(comp); zi_html.header_offset = 0
zi_html.external_attr = 0o644 << 16
hdr = zi_html.FileHeader(False)
say('start_dir', start_dir, 'leading region', lead_end, 'new html needs', len(hdr) + len(comp), 'old csv', csv_range)
if len(hdr) + len(comp) > lead_end:
    raise SystemExit('new BAO_CAO.html does not fit in the leading region')
if DRY:
    raise SystemExit('dry run ok')

size0 = os.path.getsize(ZP)
with open(ZP, 'rb') as f:
    f.seek(start_dir); open(os.path.join(A, 'inv', f'central-directory-backup-{size0}.bin'), 'wb').write(f.read())
    f.seek(0); open(os.path.join(A, 'inv', f'leading-region-backup-{size0}.bin'), 'wb').write(f.read(lead_end))
say('backups written', size0)

t0 = time.time()
RATE = 120e6  # bytes/s ceiling: the USB SSD resets under long full-speed writes
written = [0, time.time()]


def write_member(z, src, arc, ct):
    zinfo = zipfile.ZipInfo.from_file(src, arc)
    zinfo.compress_type = ct
    size = os.path.getsize(src)
    with open(src, 'rb') as fsrc, z.open(zinfo, 'w', force_zip64=size > (1 << 31)) as dest:
        since_sync = 0
        for blk in iter(lambda: fsrc.read(4 << 20), b''):
            dest.write(blk)
            since_sync += len(blk); written[0] += len(blk)
            if since_sync >= 64 << 20:
                z.fp.flush(); os.fsync(z.fp.fileno()); since_sync = 0
                ahead = written[0] / RATE - (time.time() - written[1])
                if ahead > 0:
                    time.sleep(ahead)
    z.fp.flush(); os.fsync(z.fp.fileno())


with zipfile.ZipFile(ZP, 'a', allowZip64=True) as z:
    for name in DOCS:
        zi = z.NameToInfo.pop(name); z.filelist.remove(zi)
    for k, r in enumerate(new, 1):
        ct = zipfile.ZIP_STORED if r['src'].lower().endswith(STORE) else zipfile.ZIP_DEFLATED
        write_member(z, r['src'], r['zip'], ct)
        if k % 20 == 0 or r['size'] > 1 << 30:
            say('written', k, '/', len(new), round(time.time() - t0), 's', r['zip'][-60:])
    write_member(z, CSVP, 'DANH_MUC_TUNG_TEP.csv', zipfile.ZIP_DEFLATED)
    say('csv written', round(time.time() - t0), 's')
    z.fp.seek(0); z.fp.write(hdr); z.fp.write(comp)
    z.filelist.append(zi_html); z.NameToInfo['BAO_CAO.html'] = zi_html
    z._didModify = True
say('members written and central directory rewritten', round(time.time() - t0), 's')

with open(ZP, 'r+b') as f:
    a, b = csv_range
    f.seek(a); f.write(b'\0' * (b - a))
    f.seek(len(hdr) + len(comp)); f.write(b'\0' * (lead_end - len(hdr) - len(comp)))
    f.flush(); os.fsync(f.fileno())
say('orphaned bytes zeroed', csv_range, (len(hdr) + len(comp), lead_end))

with zipfile.ZipFile(ZP) as z:
    got = set(z.namelist())
    want = (names - set(DOCS)) | {r['zip'] for r in new} | set(DOCS)
    say('entries', len(got), 'missing', len(want - got), 'extra', len(got - want))
    bad = 0
    for r in new:
        h = hashlib.sha256()
        with z.open(r['zip']) as f:
            for blk in iter(lambda: f.read(1 << 22), b''):
                h.update(blk)
        bad += h.hexdigest() != r['sha']
    say('new members re-hashed', len(new), 'mismatch', bad, 'html back', z.read('BAO_CAO.html') == html,
        'csv back', hashlib.sha256(z.read('DANH_MUC_TUNG_TEP.csv')).hexdigest() == hashlib.sha256(open(CSVP, 'rb').read()).hexdigest())
