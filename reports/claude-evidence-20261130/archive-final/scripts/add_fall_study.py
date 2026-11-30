"""Catalogue rows (plan.jsonl schema) for the fall study added on 29-30/11/2026:
E:\\du-an-work\\fall-study-90 (opencode) and E:\\du-an-work\\fall-claude (Claude Code).

Policy, same as the 28/11 package: original media, publisher archives, labels and manifests/reports are packed;
pose/box features (.npz, replay/cache), model weights (incl. model JSON exports) and code are catalogue-only.
Every member of the three publisher archives gets its own row ('Nằm trong tệp nén gốc đã đóng gói') with a
SHA-256 recomputed from the archive; the 3,328 HARE clips extracted on disk are byte-identical to members of
HARE_DAY.zip and are not packed twice. Dedup by SHA-256 against what the package already holds.
Usage: python -I -X utf8 add_fall_study.py <archive_dir>  -> inv/plan-fall.jsonl, inv/plan-fall-summary.json"""
import collections, csv, hashlib, json, os, re, subprocess, sys, time, zipfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np

A = sys.argv[1]
J = lambda *p: os.path.join(A, *p)
STUDY = r'E:\du-an-work\fall-study-90'
CLAUDE = r'E:\du-an-work\fall-claude'
SKIP_DIRS = {'venv', 'ort-dml', '__pycache__', 'node_modules'}
TODAY = time.strftime('%d/%m/%Y')
CAT_DIR = {'Video gốc': '02_video_goc', 'Ảnh minh họa': '04_anh_minh_hoa', 'Tệp nhãn': '05_nhan',
           'Manifest/bằng chứng': '06_manifest_bang_chung', 'Tệp nén gốc': '07_tep_nen_goc'}
SLUG = lambda s: re.sub(r'[^0-9A-Za-z._-]+', '_', s).strip('_')[:60] or 'khac'
NESTED = 'Nằm trong tệp nén gốc đã đóng gói'
DS = {
    'hare': ('HARE Day (Zenodo 10.5281/zenodo.24432867)', 'Công khai', 'CC BY 4.0; tác giả yêu cầu chỉ dùng nghiên cứu', 'https://doi.org/10.5281/zenodo.24432867'),
    'gate': ('GATE fall videos (Zenodo 10.5281/zenodo.17777971)', 'Công khai', 'CC BY 4.0', 'https://doi.org/10.5281/zenodo.17777971'),
    'imu': ('IMU + video fall dataset (Zenodo 10.5281/zenodo.19470960)', 'Công khai', 'MIT (Zenodo); README tác giả: học thuật/nghiên cứu', 'https://doi.org/10.5281/zenodo.19470960'),
    'study': ('Nghiên cứu té ngã fall-study-90 (opencode, 29/11/2026)', 'Dự án tạo', 'Riêng tư của chủ dự án', ''),
    'claude': ('Thử nghiệm té ngã v2/xác minh (Claude Code, 29-30/11/2026)', 'Dự án tạo', 'Riêng tư của chủ dự án', ''),
}


def zip_path(cat, ds_key, src):
    rel = os.path.relpath(src, r'E:\du-an-work').replace('\\', '/')
    return f"{CAT_DIR[cat]}/{SLUG(DS[ds_key][0])}/E_du-an-work/{rel}"


def sha_file(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(1 << 22), b''):
            h.update(b)
    return h.hexdigest()


def probe(p):
    r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries',
                        'format=format_name,duration:stream=codec_name,width,height,avg_frame_rate,nb_read_packets',
                        '-of', 'json', p], capture_output=True, text=True)
    if r.returncode:
        return None
    d = json.loads(r.stdout or '{}'); s = (d.get('streams') or [{}])[0]; f = d.get('format', {})
    num, _, den = (s.get('avg_frame_rate') or '0/1').partition('/')
    fps = float(num) / float(den or 1) if float(den or 1) else 0
    return {'type': f"{f.get('format_name')}/{s.get('codec_name')} {s.get('width')}x{s.get('height')} {fps:.2f}fps",
            'frames': s.get('nb_read_packets'), 'duration': f.get('duration')}


def main():
    t0 = time.time()
    files = []
    for root in (STUDY, CLAUDE):
        for d, dirs, fs in os.walk(root):
            dirs[:] = [x for x in dirs if x not in SKIP_DIRS]
            files += [os.path.join(d, f) for f in fs]
    with ThreadPoolExecutor(12) as ex:
        shas = dict(zip(files, ex.map(sha_file, files)))
    print('hashed', len(files), round(time.time() - t0), 's', flush=True)

    packed_sha = {}
    for l in open(J('inv', 'plan.jsonl'), encoding='utf-8'):
        r = json.loads(l)
        if r['status'] == 'Có trong gói':
            packed_sha[r['sha']] = r['zip']

    # publisher archives: every member hashed from the archive itself
    members = {}
    for key, name in (('hare', 'HARE_DAY.zip'), ('gate', 'GATE-videos.zip'), ('imu', 'IMU-DATASET.zip')):
        p = os.path.join(STUDY, name)
        with zipfile.ZipFile(p) as z:
            rows = []
            for zi in z.infolist():
                if zi.is_dir():
                    continue
                h = hashlib.sha256()
                with z.open(zi) as f:
                    for b in iter(lambda: f.read(1 << 22), b''):
                        h.update(b)
                rows.append((zi.filename, zi.file_size, h.hexdigest()))
        members[key] = (p, rows)
        print('archive', name, len(rows), 'members', round(time.time() - t0), 's', flush=True)
    member_by_sha = {sha: (key, name) for key, (p, rows) in members.items() for name, _, sha in rows}

    # HARE labels and usage
    hare_csv = {r['rel_path']: r for r in csv.DictReader(open(os.path.join(STUDY, 'HARE-hare_day_split.csv'), encoding='utf-8-sig'))}
    sums = dict((pth.strip(), dg) for dg, pth in (l.split(maxsplit=1) for l in open(os.path.join(STUDY, 'HARE-SHA256SUMS_DAY.txt'), encoding='utf-8-sig') if l.strip()))
    dev = {json.loads(l)['sample_id']: json.loads(l) for l in open(os.path.join(STUDY, 'hare-study', 'development.jsonl'), encoding='utf-8')}
    clip_of_rel = {'hare-' + hashlib.sha256(rel.encode()).hexdigest()[:24]: rel for rel in hare_csv}
    gate_lab = {r['filename']: r['label'] for r in csv.DictReader(open(os.path.join(STUDY, 'GATE-labels.csv'), encoding='utf-8-sig'))}
    imu_man = {json.loads(l)['checksum']: json.loads(l) for l in open(os.path.join(STUDY, 'imu-manifest.jsonl'), encoding='utf-8')}

    def pose_count(sid):
        p = os.path.join(STUDY, 'hare-study', 'poses', sid + '.npz')
        return int(len(np.load(p)['t'])) if os.path.exists(p) else None

    def hare_usage(split):
        return {'train': 'Dùng train: hare-study/development.jsonl → hare-training-*-status.json (opencode), fall-claude runs (v2-tw4 = ứng viên chốt)',
                'val': 'Dùng validation (chọn ngưỡng/mô hình): hare-study/*/validation-replay.jsonl',
                'test': 'Không dùng: test của tác giả, khóa chưa mở', 'excluded': 'Không dùng: tác giả loại khỏi split'}.get(split, '')

    out = []

    def row(status, name, typ, cat, content, ds_key, src, zp, size, sha, kind, **kw):
        ds, origin, lic, url = DS[ds_key]
        r = {'status': status, 'name': name, 'type': typ, 'cat': cat, 'content': content, 'dataset': ds, 'origin': origin,
             'license': lic, 'url': url, 'src': src, 'zip': zp, 'size': size, 'sha': sha, 'dups': '', 'primary': status == 'Có trong gói',
             'split': None, 'split_src': None, 'fr_goc': None, 'fr_trich': None, 'fr_nhan': None, 'fr_train': None,
             'evidence': '', 'verify': f'SHA-256 tính lại {TODAY}', 'kind': kind}
        r.update(kw)
        out.append(r)
        return r

    # archive members
    for key, (p, rows) in members.items():
        archive_zip = zip_path('Tệp nén gốc', key, p)
        for name, size, sha in rows:
            kw = {}
            content = None
            if key == 'hare':
                c = hare_csv.get(name, {})
                content = f"Lớp {c.get('class')} (nhãn cấp clip), người {c.get('participant') or 'không gán'}"
                kw = {'split': c.get('split'), 'split_src': 'HARE-hare_day_split.csv', 'evidence': hare_usage(c.get('split')),
                      'fr_nhan': 'nhãn cấp clip, không có mốc thời gian',
                      'verify': f"SHA-256 tính lại từ HARE_DAY.zip {TODAY}; {'khớp' if sums.get(name) == sha else 'KHÔNG khớp'} HARE-SHA256SUMS_DAY.txt"}
            elif key == 'gate':
                content = f"Nhãn {gate_lab.get(os.path.basename(name), '?')} (nhãn cấp clip, GATE-labels.csv)"
                kw = {'evidence': 'Không dùng train/chỉnh ngưỡng (giữ làm tập đánh giá)'}
            else:
                m = imu_man.get(sha)
                if m:
                    content = f"Lớp {m['source_label']} → {m['visionai_label']}"
                    kw = {'split': m['split'], 'split_src': 'imu-manifest.jsonl', 'evidence': f"Dùng {m['split']} (imu-manifest.jsonl, BAO_CAO.md)"}
                else:
                    content = 'Dữ liệu cảm biến/khác trong gói IMU'
            ext = os.path.splitext(name)[1].lower()
            kind = 'video' if ext in ('.mp4', '.avi') else 'label' if ext == '.csv' else 'manifest'
            row(NESTED, os.path.basename(name), f'Thành viên ZIP ({ext or "?"})', 'Video gốc' if kind == 'video' else 'Tệp nhãn',
                content, key, f'{p}!/{name}', f'{archive_zip}!/{name}', size, sha, kind, **kw)

    # files on disk
    feats = ('.npz', '.npy', '.pkl')
    code = ('.py', '.ps1', '.mjs', '.ts', '.cfg')
    probes = {}
    vids = [f for f in files if f.lower().endswith(('.mp4', '.avi'))]
    with ThreadPoolExecutor(8) as ex:
        for f, pr in zip(vids, ex.map(probe, vids)):
            probes[f] = pr
    print('probed', len(vids), round(time.time() - t0), 's', flush=True)
    for f in files:
        sha, size, name = shas[f], os.path.getsize(f), os.path.basename(f)
        low = f.lower(); ext = os.path.splitext(low)[1]
        key = 'claude' if low.startswith(CLAUDE.lower()) else 'study'
        if low.endswith('.zip') and os.path.dirname(f) == STUDY:
            k = {'hare_day.zip': 'hare', 'gate-videos.zip': 'gate', 'imu-dataset.zip': 'imu'}[name.lower()]
            n = len(members[k][1])
            extra = {'hare': 'MD5 khớp Zenodo 0cb1fbab3f7d1c292dd8cd3de803ae55 (run_hare_study.py)',
                     'gate': 'SHA-256 khớp BAO_CAO.md 10153EB0…', 'imu': 'MD5 khớp Zenodo d6c89459cb10ce313504e35ef01f626c (BAO_CAO.md)'}[k]
            row('Có trong gói', name, f'ZIP, {n} tệp', 'Tệp nén gốc', f'ZIP, {n} tệp', k, f, zip_path('Tệp nén gốc', k, f), size, sha, 'archive',
                verify=f'SHA-256 tính lại {TODAY}; đọc được toàn bộ {n} thành viên; {extra}')
            continue
        if ext in ('.mp4', '.avi'):
            pr = probes.get(f)
            if sha in member_by_sha:
                k, mname = member_by_sha[sha]
                sid = name[:-4]
                rel = clip_of_rel.get(sid)
                kw = {'fr_goc': str(pr['frames']) if pr else None,
                      'verify': f"SHA-256 tính lại {TODAY}; trùng byte với {members[k][0]}!/{mname}; ffprobe {'đọc được' if pr else 'LỖI'}"}
                if k == 'hare' and rel:
                    c = hare_csv[rel]; pc = pose_count(sid)
                    kw.update(split=c['split'], split_src='HARE-hare_day_split.csv', evidence=hare_usage(c['split']),
                              fr_trich=f'{pc} mẫu pose (6 Hz, hare-study/poses)' if pc else None, fr_nhan='nhãn cấp clip',
                              fr_train=(f'{pc} mẫu pose' if c['split'] == 'train' and pc else '0'))
                    content = f"Lớp {c['class']} (giải nén từ HARE_DAY.zip)"
                else:
                    m = imu_man.get(sha)
                    content = f"Lớp {m['source_label']} → {m['visionai_label']}" if m else 'giải nén từ tệp nén gốc'
                    if m:
                        kw.update(split=m['split'], split_src='imu-manifest.jsonl', evidence=f"Dùng {m['split']} (imu-manifest.jsonl)")
                row(NESTED, name, pr['type'] if pr else 'video (ffprobe lỗi)', 'Video gốc', content, k, f,
                    f"{zip_path('Tệp nén gốc', k, members[k][0])}!/{mname}", size, sha, 'video', **kw)
                continue
            st = 'Có trong gói' if pr else 'Không đóng gói: tệp không đọc/giải mã được'
            row(st, name, pr['type'] if pr else 'video', 'Video gốc', None, key, f, zip_path('Video gốc', key, f), size, sha, 'video',
                fr_goc=str(pr['frames']) if pr else None)
            continue
        if ext in ('.jpg', '.png'):
            row('Có trong gói', name, ext[1:].upper(), 'Ảnh minh họa',
                'Khung hình trích từ video công khai (HARE/GMDCSA/OCCU) để xem báo nhầm/mất pose', key, f,
                zip_path('Ảnh minh họa', key, f), size, sha, 'image')
            continue
        if ext in feats or name.endswith('validation-replay.jsonl') or name.startswith('cache-'):
            row('Không đóng gói: đặc trưng trích xuất (.npy/.npz), không phải media/nhãn', name, ext[1:] or 'jsonl', 'Đặc trưng',
                'Pose/hộp người/đặc trưng trích từ video' if ext != '.pkl' or 'cache' in name else 'Model/đặc trưng pickle',
                key, f, '', size, sha, 'feature')
            continue
        is_model = False
        if ext == '.json' and size > 20000:
            try:
                is_model = str(json.load(open(f, encoding='utf-8')).get('schema', '')).startswith('visionai.action_model')
            except Exception:
                pass
        if is_model:
            row('Không đóng gói: trọng số mô hình (chỉ ghi mã)', name, 'Model JSON (visionai.action_model)', 'Trọng số mô hình',
                'Ứng viên v2 đã chốt (ngưỡng 0,975)' if 'candidate-v2' in low else 'Model thử nghiệm', key, f, '', size, sha, 'model')
            continue
        if ext in code:
            row('Không đóng gói: tệp cấu hình mã/công cụ, không phải dữ liệu', name, ext[1:], 'Mã nguồn', 'Script thử nghiệm', key, f, '', size, sha, 'manifest')
            continue
        is_label = name in ('GATE-labels.csv', 'HARE-hare_day_split.csv', 'HARE-hare_night_split.csv', 'imu-manifest.jsonl') \
            or name in ('development.jsonl', 'development-mixed.jsonl')
        cat = 'Tệp nhãn' if is_label else 'Manifest/bằng chứng'
        row('Có trong gói', name, ext[1:] or 'text', cat, None, key, f, zip_path(cat, key, f), size, sha, 'label' if is_label else 'manifest')

    # dedup: against the package, then within the new rows
    seen = {}
    for r in out:
        if r['status'] != 'Có trong gói':
            continue
        if r['sha'] in packed_sha:
            r.update(status='Bản trùng (nội dung đã có trong gói)', zip=packed_sha[r['sha']], primary=False)
        elif r['sha'] in seen:
            r.update(status='Bản trùng (nội dung đã có trong gói)', zip=seen[r['sha']]['zip'], primary=False)
            seen[r['sha']]['dups'] = (seen[r['sha']]['dups'] + '; ' if seen[r['sha']]['dups'] else '') + r['src']
        else:
            seen[r['sha']] = r
    with open(J('inv', 'plan-fall.jsonl'), 'w', encoding='utf-8') as f:
        for r in out:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    summ = {'rows': len(out), 'status': dict(collections.Counter(r['status'] for r in out)),
            'packed_bytes': sum(r['size'] for r in out if r['status'] == 'Có trong gói'),
            'hare_members_sha_match_publisher': sum(1 for n, _, s in members['hare'][1] if sums.get(n) == s),
            'hare_members': len(members['hare'][1]), 'videos_probe_failed': sum(1 for v in probes.values() if v is None),
            'seconds': round(time.time() - t0)}
    json.dump(summ, open(J('inv', 'plan-fall-summary.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(json.dumps(summ, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
