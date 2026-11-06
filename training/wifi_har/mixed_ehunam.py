"""Retrieve a fixed EHUNAM subset and replay frozen V2 models on it."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import time
import urllib.request
import zipfile
import zlib

import numpy as np
from scipy.io import loadmat
import torch

from . import mixed_train as training, mixed_v2 as v2
from .capture_filter import write_json
from .mixed_data import Corpus, bin_power, dense_windows, sha256

URL = "https://ndownloader.figshare.com/files/52814369"
SIZE = 77732935390
MEMBER = re.compile(r"(MC1_0[12]A)_1_(?:HAR_[a-e]_([SW])_#_#_01|(E)_#_#_#_#_\d{2})\.mat")
LABELS = {"E": 0, "S": 1, "W": 2}


def download_range(first, count):
    last = first + count - 1
    if not 0 <= first <= last < SIZE or count > 2_000_000:
        raise ValueError("range exceeds the bounded archive read")
    for attempt in range(3):
        try:
            req = urllib.request.Request(URL, headers={"Range": f"bytes={first}-{last}"})
            with urllib.request.urlopen(req, timeout=20) as r:
                if r.status != 206 or r.headers.get("Content-Range") != f"bytes {first}-{last}/{SIZE}":
                    raise ValueError("archive range response mismatch")
                payload = r.read(count + 1)
            if len(payload) != count:
                raise ValueError("archive range length mismatch")
            return payload
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(.5)


class RangeZip(io.RawIOBase):
    def __init__(self):
        self.pos = 0

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, SIZE)[whence] + offset
        return self.pos

    def tell(self):
        return self.pos

    def seekable(self):
        return True

    def read(self, n=-1):
        count = min(n if n >= 0 else SIZE, SIZE - self.pos)
        if count <= 0:
            return b""
        payload = download_range(self.pos, count)
        self.pos += count
        return payload


def local_record(info):
    if (info.compress_type != 9 or info.flag_bits != 0 or
            max(info.compress_size, info.file_size) > 300_000):
        raise ValueError("unexpected format for the pinned EHUNAM subset")
    data = download_range(info.header_offset, info.compress_size + 1024)
    fields = struct.unpack("<4s5H3I2H", data[:30])
    signature, ver, flag, method, mtime, date, crc, compressed, size, nlen, extra = fields
    name = info.filename.encode("ascii")
    if (signature != b"PK\x03\x04" or (flag, method, crc, compressed, size) !=
            (0, 9, info.CRC, info.compress_size, info.file_size)
            or data[30:30 + nlen] != name or nlen + extra + 30 > 1024):
        raise ValueError("local header differs from the publisher archive directory")
    record = data[:30 + nlen + extra + compressed]
    return name, record, (ver, flag, method, mtime, date, crc, compressed, size)


def retrieve(root):
    root.mkdir(parents=True, exist_ok=True)
    manifest = root / "manifest.json"
    if manifest.exists():
        raise ValueError("EHUNAM subset already has a manifest")
    with zipfile.ZipFile(RangeZip()) as archive:
        infos = sorted((f for f in archive.infolist() if MEMBER.fullmatch(f.filename)), key=lambda f: f.filename)
    if len(infos) != 40:
        raise ValueError("EHUNAM archive does not match the fixed subset")
    with ThreadPoolExecutor(max_workers=8) as pool:
        members = list(pool.map(local_record, infos))
    # Python zipfile cannot decompress method 9. Preserve the publisher's
    # compressed bytes in a bounded local ZIP for .NET's Deflate64 decoder.
    central = []
    target = root / "selected-deflate64.zip"
    with target.open("wb") as out:
        for name, record, fields in members:
            ver, flag, method, mtime, date, crc, compressed, size = fields
            central.append(struct.pack("<4s6H3I5H2I", b"PK\x01\x02", ver, ver, flag, method, mtime,
                                       date, crc, compressed, size, len(name), 0, 0, 0, 0, 0, out.tell()) + name)
            out.write(record)
        offset = out.tell()
        directory = b"".join(central)
        out.write(directory)
        out.write(struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, len(members), len(members),
                              len(directory), offset, 0))
    script = r"""
$ErrorActionPreference = 'Stop'
$target = [IO.Path]::GetFullPath($env:VISIONAI_EHUNAM_ZIP)
$root = [IO.Path]::GetDirectoryName($target)
$archive = [IO.Compression.ZipFile]::OpenRead($target)
try {
    foreach ($entry in $archive.Entries) {
        if ($entry.FullName -cnotmatch '^MC1_0[12]A_1_(HAR_[a-e]_[SW]_#_#_01|E_#_#_#_#_\d{2})\.mat$') {
            throw 'Unexpected ZIP entry'
        }
        $inputStream = $entry.Open()
        try {
            $outputStream = [IO.File]::Create([IO.Path]::Combine($root, $entry.FullName))
            try { $inputStream.CopyTo($outputStream) } finally { $outputStream.Dispose() }
        } finally { $inputStream.Dispose() }
    }
} finally { $archive.Dispose() }
"""
    env = {**os.environ, "VISIONAI_EHUNAM_ZIP": str(target.resolve())}
    subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", script],
                   check=True, env=env, timeout=40)
    rows = []
    for info in infos:
        payload = (root / info.filename).read_bytes()
        if len(payload) != info.file_size or zlib.crc32(payload) != info.CRC:
            raise ValueError("decompressed member fails publisher CRC")
        rows.append({"file": info.filename, "bytes": len(payload), "crc32": f"{info.CRC:08x}",
                     "sha256": hashlib.sha256(payload).hexdigest()})
    write_json(manifest, {"source_url": URL, "archive_bytes": SIZE, "members": rows,
                          "archive_full_hash_verified": False})
    training.log({"archive_members_verified": len(rows), "downloaded_payload_bytes": sum(r["bytes"] for r in rows)})


def input_windows(path, name):
    mat = loadmat(path, squeeze_me=True, variable_names=[
        "CSI", "TimeStamp", "T_Meas", "Activity", "People", "N_People", "BW", "Rx", "Set"])
    match = MEMBER.fullmatch(name)
    code = match[2] or match[3]
    activity = mat["Activity"]
    if code == "E":
        if np.size(mat["People"]) or np.size(mat["N_People"]) or (np.size(activity) and str(activity) != "E"):
            raise ValueError("archive empty marker disagrees with room metadata")
    elif str(activity) != code or not np.size(mat["People"]):
        raise ValueError("archive activity disagrees with room metadata")
    csi = mat["CSI"]
    clock = mat["TimeStamp"]
    duration = float(mat["T_Meas"])
    if (csi.shape != (len(clock), 64) or np.ndim(clock) != 1 or int(mat["Rx"]) != 1 or
            not np.iscomplexobj(csi) or not np.isfinite(csi).all() or not np.isfinite(clock).all() or
            not .8 * duration <= clock[-1] - clock[0] <= 1.2 * duration):
        raise ValueError("unexpected EHUNAM clock or CSI representation")
    # The shipped TimeStamp variable is an increasing cumulative seconds
    # vector: its endpoint agrees with the publisher's 60 s duration.
    ticks = np.rint((clock - clock[0]) * 1e6).astype(np.int64)
    return LABELS[code], dense_windows(ticks, bin_power(np.abs(csi) ** 2))


def evaluate(run, root):
    output = run / "external-ehunam.json"
    if output.exists():
        raise ValueError("EHUNAM holdout was already evaluated")
    audit = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    rows = audit["members"]
    if len(rows) != 40 or len({r["file"] for r in rows}) != 40:
        raise ValueError("need all 40 predeclared EHUNAM recordings")
    corpus = Corpus()
    for row in rows:
        name = row["file"]
        if not MEMBER.fullmatch(name) or sha256(root / name) != row["sha256"]:
            raise ValueError("invalid or altered EHUNAM input")
        label, (x, ticks) = input_windows(root / name, name)
        corpus.add("ehunam", "external", name, label, x, ticks, row["sha256"], phase_start=0)
    data = {k: np.concatenate([b[k] for b in corpus.blocks]) for k in corpus.blocks[0]}
    original, _, _ = training.load_corpus(run)
    known = {hashlib.sha256(row.tobytes()).digest() for row in original["x"]}
    if any(hashlib.sha256(row.tobytes()).digest() in known for row in data["x"]):
        raise ValueError("external CSI duplicates an existing input window")
    x, level = torch.from_numpy(data["x"]), torch.from_numpy(data["level"])
    test = np.arange(len(x))
    results = {}
    predictions = {"truth": data["y"], "recordings": data["group"]}
    for name, row, model in v2.frozen_models(run):
        p = training.predict(model, v2.view_input(x, row["view"]), level, test)
        predictions[name.replace("/", "_")] = p
        results[name] = {
            "all": training.score_sources(data, test, p)["ehunam"],
            "by_set": {prefix: training.score_sources(data, test[keep], p[keep])["ehunam"]
                       for prefix in ("MC1_01A", "MC1_02A")
                       if (keep := np.char.startswith(data["group"], prefix)).any()},
        }
    np.savez_compressed(run / "predictions-ehunam.npz", **predictions)
    write_json(output, {"selection_sha256": sha256(run / "selection.json"), "evaluated_utc": training.now(),
               "code_sha256": sha256(Path(__file__)),
               "manifest_sha256": sha256(root / "manifest.json"), "inventory": corpus.inventory,
               "predictions_sha256": sha256(run / "predictions-ehunam.npz"),
               "truth": {"0": "empty", "1": "standing still", "2": "walking"},
               "runtime_parity": False, "models": results})
    training.log({"windows": len(x), "recordings": len(np.unique(data["group"]))})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("fetch", "evaluate"))
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--run", type=Path)
    args = parser.parse_args()
    if args.action == "fetch":
        retrieve(args.data)
    elif args.run:
        torch.set_num_threads(2)
        evaluate(args.run, args.data)
    else:
        parser.error("evaluation requires --run")


if __name__ == "__main__":
    main()
