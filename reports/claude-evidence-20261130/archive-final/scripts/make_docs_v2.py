"""v2 (30/11/2026): adds the fall study (inv/plan-fall.jsonl, inv/fall-models.json, inv/fall-extra.json) and rows nested in packed publisher archives.
Write DANH_MUC_TUNG_TEP.csv (UTF-8 BOM, Excel) and BAO_CAO.html (Vietnamese) from inv/plan.jsonl.
Usage: python -I make_docs.py <archive_dir> <out_dir> <planned_zip_path>"""
import collections, csv, html, json, os, shutil, sys, time

A, OUT, ZIPP = sys.argv[1:4]
os.makedirs(OUT, exist_ok=True)
rows = [json.loads(l) for l in open(os.path.join(A, 'inv', 'plan.jsonl'), encoding='utf-8')]
rows += [json.loads(l) for l in open(os.path.join(A, 'inv', 'plan-fall.jsonl'), encoding='utf-8')]
NESTED = 'Nằm trong tệp nén gốc đã đóng gói'
order = {'Có trong gói': 0, 'Bản trùng (nội dung đã có trong gói)': 1, 'Nằm trong tệp nén gốc đã đóng gói': 1.5}
rows.sort(key=lambda r: (order.get(r['status'], 2 if r['kind'] != 'listed' else 3), r['dataset'] or '', r['src'] or ''))
COLS = [('STT', None), ('Trạng thái', 'status'), ('Tên tệp', 'name'), ('Loại chính xác', 'type'), ('Nhóm', 'cat'),
        ('Nội dung / nhãn', 'content'), ('Bộ dữ liệu', 'dataset'), ('Nguồn gốc', 'origin'),
        ('Giấy phép / quyền dùng', 'license'), ('URL nguồn', 'url'), ('Đường dẫn gốc', 'src'),
        ('Đường dẫn trong ZIP', 'zip'), ('Kích thước (byte)', 'size'), ('SHA-256', 'sha'), ('Bản trùng', 'dups'),
        ('Split', 'split'), ('Split lấy từ', 'split_src'), ('Frame gốc (video)', 'fr_goc'),
        ('Frame đã trích', 'fr_trich'), ('Frame đã gắn nhãn', 'fr_nhan'), ('Frame dùng train', 'fr_train'),
        ('Bằng chứng sử dụng', 'evidence'), ('Ghi chú xác minh', 'verify')]
if len(rows) + 1 > 1_048_576:
    raise SystemExit('too many rows for one Excel sheet')
csvp = os.path.join(OUT, 'DANH_MUC_TUNG_TEP.csv')
with open(csvp, 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f)
    w.writerow([c for c, _ in COLS])
    for i, r in enumerate(rows, 1):
        vals = []
        for c, k in COLS:
            if k is None:
                vals.append(i)
                continue
            v = r.get(k)
            if k in ('fr_goc', 'fr_trich', 'fr_nhan', 'fr_train') and r['kind'] == 'video' and not v:
                v = 'Chưa xác minh'
            vals.append('' if v is None else v)
        w.writerow(vals)

# ---------- aggregates ----------
E = html.escape
real = [r for r in rows if r['kind'] != 'listed']
packed = [r for r in rows if r['status'] == 'Có trong gói']
by_ds = collections.defaultdict(lambda: collections.Counter())
by_ds_b = collections.Counter()
for r in real:
    c = by_ds[r['dataset']]
    c['files'] += 1
    c['cat:' + r['cat']] += 1
    if r['status'] == 'Có trong gói':
        c['packed'] += 1; by_ds_b[r['dataset']] += r['size'] or 0
        if r['split']:
            c['split:' + r['split']] += 1
        if r['kind'] == 'video' and r['fr_goc']:
            try:
                c['frames'] += int(str(r['fr_goc']).lstrip('~').split()[0])
            except ValueError:
                pass
        if r['kind'] == 'video' and r['fr_trich']:
            c['vid_with_extract'] += 1
    elif r['status'].startswith('Bản trùng'):
        c['dup'] += 1
    elif r['status'] == NESTED:
        c['nested'] += 1
        if r['split']:
            c['nsplit:' + r['split']] += 1
    else:
        c['notpacked'] += 1
listed = collections.Counter(r['dataset'] for r in rows if r['kind'] == 'listed')
for r in rows:
    if r['kind'] == 'listed':
        by_ds[r['dataset']]['listed'] += 1
summary = {'packed_by_cat': {c: [sum(1 for r in packed if r['cat'] == c), sum(r['size'] for r in packed if r['cat'] == c)] for c in sorted({r['cat'] for r in packed})},
           'dup_rows': sum(1 for r in rows if r['status'].startswith('Bản trùng')), 'listed_only': sum(1 for r in rows if r['kind'] == 'listed')}
urlchecks = [json.loads(l) for l in open(os.path.join(A, 'online', 'url-checks.jsonl'), encoding='utf-8')]
branches = open(os.path.join(A, 'online', 'github-branches.txt'), encoding='utf-8').read().strip().splitlines()
lfs = open(os.path.join(A, 'online', 'github-lfs-all.txt'), encoding='utf-8').read().strip().splitlines()
extra = json.load(open(os.path.join(A, 'online', 'extra-facts.json'), encoding='utf-8'))
models = json.load(open(os.path.join(A, 'online', 'models.json'), encoding='utf-8')) + json.load(open(os.path.join(A, 'inv', 'fall-models.json'), encoding='utf-8'))
fx = json.load(open(os.path.join(A, 'inv', 'fall-extra.json'), encoding='utf-8'))
extra['scope'] = extra['scope'] + fx['scope']; extra['limits'] = extra['limits'] + fx['limits']
gb = lambda b: f'{(b or 0) / 1e9:,.2f}'.replace(',', ' ').replace('.', ',')
n = lambda x: f'{x:,}'.replace(',', '.')

h = []
h.append('<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>VisionAI – Báo cáo tổng hợp dữ liệu</title>'
         '<style>body{font-family:Segoe UI,Arial,sans-serif;max-width:1200px;margin:24px auto;padding:0 16px;color:#1b2430;line-height:1.5}'
         'h1{font-size:28px}h2{margin-top:36px;border-bottom:2px solid #d9e2ea;padding-bottom:4px}table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0 16px}'
         'th,td{border:1px solid #d5dee6;padding:4px 6px;vertical-align:top;text-align:left}th{background:#1f3a4d;color:#fff}'
         'tr:nth-child(even) td{background:#f3f6f9}.ok{color:#2e8f57;font-weight:600}.warn{color:#b8641a;font-weight:600}.bad{color:#c8423f;font-weight:600}'
         '.box{background:#eef3f6;border-radius:8px;padding:10px 14px;margin:10px 0}code{background:#eef3f6;padding:1px 4px;border-radius:3px}</style></head><body>')
h.append(f'<h1>VisionAI – Báo cáo tổng hợp dữ liệu ảnh, video và nhãn</h1><p>Lập ngày {time.strftime("%d/%m/%Y %H:%M")} trên máy của chủ dự án. '
         f'Gói: <code>{E(ZIPP)}</code>. Danh mục từng tệp: <code>DANH_MUC_TUNG_TEP.csv</code> (mở bằng Excel, UTF-8).</p>')
h.append('<div class="box"><b>Cách đọc.</b> "Có trong gói" là tệp có bản thật trong ZIP, đã băm SHA-256 và mở/giải mã được bằng công cụ cục bộ. '
         '"Bản trùng" là tệp khác đường dẫn nhưng cùng SHA-256 với một tệp đã đóng gói; ZIP chỉ giữ một bản, cột "Đường dẫn trong ZIP" chỉ tới bản đó. '
         '"Chỉ có danh mục" là tệp chỉ còn mã SHA-256 hoặc tên trong manifest/danh sách băm, không có bản trên máy này. '
         'Số liệu không xác minh được ghi rõ "Chưa xác minh".</div>')
pc = summary['packed_by_cat']
h.append('<h2>1. Tóm tắt</h2><table><tr><th>Mục</th><th>Số lượng</th></tr>')
h.append(f'<tr><td>Dòng trong danh mục</td><td>{n(len(rows))}</td></tr>')
h.append(f'<tr><td>Tệp có bản thật trong gói (duy nhất theo SHA-256)</td><td>{n(len(packed))} tệp, {gb(sum(r["size"] for r in packed))} GB</td></tr>')
for c, (k, b) in sorted(pc.items()):
    h.append(f'<tr><td>&nbsp;&nbsp;{E(c)}</td><td>{n(k)} tệp, {gb(b)} GB</td></tr>')
h.append(f'<tr><td>Bản trùng trên máy (không chép lại)</td><td>{n(summary["dup_rows"])}</td></tr>')
h.append(f'<tr><td>Tệp nằm bên trong tệp nén gốc đã đóng gói (HARE/GATE/IMU, mỗi tệp một dòng, SHA-256 tính lại từ tệp nén)</td><td>{n(sum(1 for r in rows if r["status"] == NESTED))}</td></tr>')
h.append(f'<tr><td>Tệp liên quan nhưng không đóng gói (trọng số, đặc trưng .npy/.npz, tệp tải dở, lỗi giải mã)</td><td>'
         f'{n(sum(1 for r in real if r["status"].startswith("Không đóng gói")))}</td></tr>')
h.append(f'<tr><td>Mục chỉ có trong danh mục/danh sách băm, không có bản trên máy</td><td>{n(summary["listed_only"])}</td></tr></table>')

h.append('<h2>2. Phạm vi kiểm kê trên máy</h2>')
h.append('<table><tr><th>Mục</th><th>Kết quả</th></tr>' + ''.join(f'<tr><td>{E(k)}</td><td>{E(v)}</td></tr>' for k, v in extra['scope']) + '</table>')

h.append('<h2>3. Theo bộ dữ liệu</h2><p>Đếm trên tệp có thật trên máy. "Trong gói" là bản duy nhất theo SHA-256; split lấy từ manifest nếu có, nếu không thì từ tên thư mục.</p>')
h.append('<table><tr><th>Bộ dữ liệu</th><th>Ảnh gốc</th><th>Frame/ảnh trích</th><th>Ảnh/video minh họa</th><th>Video gốc</th><th>Tệp nhãn</th>'
         '<th>Manifest</th><th>Tệp nén</th><th>Trong gói (tệp / GB)</th><th>Bản trùng</th><th>Trong tệp nén đã đóng gói (train/val/test/khác)</th><th>Không đóng gói</th><th>Chỉ danh mục</th>'
         '<th>Split trong gói (train/val/test/khác)</th><th>Tổng frame gốc của video trong gói</th></tr>')
for ds, c in sorted(by_ds.items(), key=lambda kv: -by_ds_b[kv[0]]):
    other = c['packed'] - c['split:train'] - c['split:val'] - c['split:test']
    h.append(f'<tr><td>{E(ds or "")}</td><td>{n(c["cat:Ảnh gốc"])}</td><td>{n(c["cat:Frame/ảnh trích"])}</td>'
             f'<td>{n(c["cat:Ảnh minh họa"] + c["cat:Video minh họa"])}</td><td>{n(c["cat:Video gốc"])}</td><td>{n(c["cat:Tệp nhãn"])}</td>'
             f'<td>{n(c["cat:Manifest/bằng chứng"])}</td><td>{n(c["cat:Tệp nén gốc"])}</td><td>{n(c["packed"])} / {gb(by_ds_b[ds])}</td>'
             f'<td>{n(c["dup"])}</td><td>{n(c["nested"])}' + (f' ({n(c["nsplit:train"])}/{n(c["nsplit:val"])}/{n(c["nsplit:test"])}/{n(c["nested"] - c["nsplit:train"] - c["nsplit:val"] - c["nsplit:test"])})' if c["nested"] else '') + f'</td><td>{n(c["notpacked"])}</td><td>{n(c["listed"])}</td>'
             f'<td>{n(c["split:train"])} / {n(c["split:val"])} / {n(c["split:test"])} / {n(max(other, 0))}</td><td>{n(c["frames"])}</td></tr>')
h.append('</table>')
h.append('<p>Số frame theo split đã kiểm bằng ffprobe trên video tải lại từ nhà phát hành (28/11/2026, phiên cloud): '
         + E(extra['frame_counts_note']) + '</p>')

h.append('<h2>4. Theo mô hình</h2><p>Chỉ ghi số đã có nguồn. Số trên VAL dùng lại nhiều lần chỉ là số phát triển.</p>')
h.append('<table><tr><th>Mô hình</th><th>Trạng thái</th><th>Dữ liệu train (ảnh/video/nhãn)</th><th>Split</th><th>Số vòng</th><th>Chỉ số đánh giá</th><th>Nguồn</th></tr>')
for m in models:
    h.append('<tr>' + ''.join(f'<td>{E(str(m.get(k, "")))}</td>' for k in ('model', 'status', 'data', 'split', 'epochs', 'metrics', 'source')) + '</tr>')
h.append('</table>')

h.append(fx['section_html'])
h.append('<h2>5. Nguồn online</h2>')
h.append('<table><tr><th>Nguồn</th><th>Kết quả</th></tr>' + ''.join(f'<tr><td>{E(k)}</td><td>{E(v)}</td></tr>' for k, v in extra['online']) + '</table>')
h.append(f'<p>GitHub <code>bao0969/du-an</code>: {len(branches)} nhánh trên origin; {len(lfs)} đối tượng LFS:</p><table><tr><th>Đối tượng LFS (git lfs ls-files --all)</th></tr>'
         + ''.join(f'<tr><td><code>{E(x)}</code></td></tr>' for x in lfs) + '</table>')
ok = sum(1 for u in urlchecks if u['kind'] == 'dataset' and u['status'] and 200 <= u['status'] < 400)
tot = sum(1 for u in urlchecks if u['kind'] == 'dataset')
pi = [u for u in urlchecks if u['kind'] != 'dataset']
h.append(f'<p>URL cấp bộ dữ liệu ghi trong manifest/báo cáo: {ok}/{tot} trả lời 2xx/3xx. URL từng ảnh (COCO, Flickr): '
         f'{n(extra["per_image_total"])} URL, kiểm mẫu ngẫu nhiên {len(pi)}, còn truy cập {sum(1 for u in pi if u["status"] == 200)}. Chỉ gửi yêu cầu HEAD/1 byte tới URL đã có sẵn trong tệp dự án; không gửi dữ liệu nào.</p>')
h.append('<table><tr><th>URL</th><th>Kiểm lúc</th><th>Kết quả</th><th>Ghi trong</th></tr>')
for u in sorted((u for u in urlchecks if u['kind'] == 'dataset'), key=lambda u: (u['status'] == 200, u['url'])):
    st = u['status']
    cls = 'ok' if st and 200 <= st < 400 else 'bad'
    res = f'{st} ' + (u.get('error') or '') + (f' · {u.get("length")} byte' if u.get('length') else '') + (f' · Last-Modified {u.get("last_modified")}' if u.get('last_modified') else '')
    h.append(f'<tr><td>{E(u["url"])}</td><td>{E(u["checked_at"])}</td><td class="{cls}">{E(res)}</td><td>{E("; ".join(u["found_in"][:2]))}</td></tr>')
h.append('</table>')

h.append('<h2>6. Dữ liệu chỉ tìm thấy danh mục hoặc URL</h2><table><tr><th>Bộ dữ liệu (theo danh mục)</th><th>Số mục chỉ có mã/tên</th></tr>'
         + ''.join(f'<tr><td>{E(k or "")}</td><td>{n(v)}</td></tr>' for k, v in listed.most_common()) + '</table>')
h.append('<h2>7. Giới hạn và phần chưa xác minh</h2><ul>' + ''.join(f'<li>{E(x)}</li>' for x in extra['limits']) + '</ul>')
h.append('</body></html>')
htmlp = os.path.join(OUT, 'BAO_CAO.html')
open(htmlp, 'w', encoding='utf-8').write('\n'.join(h))
print('csv rows', len(rows), 'bytes', os.path.getsize(csvp), 'html bytes', os.path.getsize(htmlp))
