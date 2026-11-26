"""Write behavior-dataset/manifests-sealed/: the split used by the sealed fall protocol.

reports/fall-sealed-protocol-20261125.md: every earlier "test" split of the
training sources becomes validation (those clips were looked at repeatedly);
"test" now means only the sealed test (Shreeya test groups, UR Fall, FALL
DATABASE), which nothing is trained or tuned on. Benchmark-only clips keep
their split.
"""
from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

SOURCES = ("sphar", "gmdcsa24", "caucafall", "running-posture", "shreeya", "urfall", "falldb", "ubsuitfall")
SEALED = {"shreeya", "urfall", "falldb", "ubsuitfall"}


def main() -> int:
    src, out = Path("behavior-dataset/manifests"), Path("behavior-dataset/manifests-sealed")
    out.mkdir(parents=True, exist_ok=True)
    summary = {}
    for name in SOURCES:
        path = src / f"{name}.jsonl"
        if not path.exists():
            summary[name] = "missing"
            continue
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
        for row in rows:
            if name not in SEALED and row.get("split") == "test":
                row["split"] = "val"
                row["split_note"] = "earlier test split, validation under the sealed protocol"
        (out / path.name).write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
        summary[name] = dict(Counter(f"{r['split']}:{r['visionai_label']}" for r in rows))
    # The Shreeya train/val onsets live only in the sealed manifest: re-estimate them
    # every time it is rewritten, or windows of those falls lose their labels.
    if (out / "shreeya.jsonl").exists():
        from training.estimate_fall_onset import main as estimate_onsets
        estimate_onsets(["--manifest", str(out / "shreeya.jsonl")])
    print(json.dumps(summary, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
