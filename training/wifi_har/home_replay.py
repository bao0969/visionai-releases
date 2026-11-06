"""Export matched report windows for the production heuristic, after fixed test.

python -m training.wifi_har.home_replay --root <source> --cache <cache> --run <run>
node --experimental-strip-types scripts/score-wifi-home.ts <run>/replay/manifest.json
"""
import argparse
import json
from pathlib import Path

from .home_data import HASHES, prepare


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--cache", type=Path, required=True)
    p.add_argument("--run", type=Path, required=True)
    args = p.parse_args()
    if not (args.run / "test.json").is_file():
        raise ValueError("freeze and evaluate first")
    output = args.run / "replay"
    output.mkdir(exist_ok=True)
    files = []
    for name in HASHES:
        data = prepare(args.root, name, args.cache)
        target = output / name.replace(".csv", ".log")
        target.write_text("\n".join(data["report_json"].tolist()) + "\n", encoding="utf-8")
        files.append({"name": name, "path": str(target.resolve()), "starts": data["starts"].tolist()})
    manifest = {"calibration": str((output / "empty_1.log").resolve()), "files": files}
    (output / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")


if __name__ == "__main__":
    main()
