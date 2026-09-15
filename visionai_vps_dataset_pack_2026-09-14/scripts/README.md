# Scripts

- `bootstrap_ubuntu.sh`: Ubuntu setup for dataset tooling.
- `download_datasets.py`: license-gated downloader.
- `verify_duplicates.py`: exact SHA-256 duplicate report.
- `stage_candidates.py`: proposal candidate JSONL generator.
- `run_teacher_examples.sh`: LocateAnything example using custom queries.

Recommended flow:
`download -> dedup -> preserve official labels -> split by source group -> teacher proposals on DEVELOPMENT only -> review -> train -> independent test`.

Do not run LocateAnything over the final/golden test set and then treat its output as truth.
