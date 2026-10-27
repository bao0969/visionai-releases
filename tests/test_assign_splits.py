import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from training.assign_splits import main


class SplitIntegrityTests(unittest.TestCase):
    def test_assignments_do_not_depend_on_process_hash_seed(self):
        code = """
import json
from training.assign_splits import _assign_splits_session, _assign_splits_video, _assign_splits_near_duplicate
records = [dict(sample_id=str(i), session_id=f's{i}', video_id=f'v{i}', near_duplicate_group=f'g{i}') for i in range(24)]
ratios = dict(development=.5, validation=.25, final_test=.25)
print(json.dumps([[r['split'] for r in f([dict(r) for r in records], ratios, 42)] for f in [_assign_splits_session, _assign_splits_video, _assign_splits_near_duplicate]]))
"""
        outputs = [subprocess.check_output([sys.executable, '-c', code],
                   env={**os.environ, 'PYTHONHASHSEED': seed}, text=True) for seed in ['1', '987']]
        self.assertEqual(outputs[0], outputs[1])

    def test_an_existing_holdout_is_preserved_until_explicit_reassignment(self):
        with tempfile.TemporaryDirectory() as directory:
            source, output = Path(directory) / 'source.jsonl', Path(directory) / 'out.jsonl'
            records = [dict(sample_id=str(i), session_id=f's{i}', video_id=f'v{i}',
                            near_duplicate_group=f'g{i}', split='final_test') for i in range(12)]
            source.write_text('\n'.join(map(json.dumps, records)), encoding='utf-8')
            args = ['assign_splits', '--manifest', str(source), '--out', str(output), '--seed', '999']
            with patch.object(sys, 'argv', args):
                self.assertEqual(main(), 0)
            self.assertEqual([json.loads(line) for line in output.read_text().splitlines()], records)
            with patch.object(sys, 'argv', args + ['--reassign']):
                self.assertEqual(main(), 0)
            self.assertTrue(any(json.loads(line)['split'] != 'final_test' for line in output.read_text().splitlines()))

    def test_partial_existing_assignments_are_not_silently_rewritten(self):
        with tempfile.TemporaryDirectory() as directory:
            source, output = Path(directory) / 'source.jsonl', Path(directory) / 'out.jsonl'
            source.write_text(json.dumps(dict(sample_id='a', session_id='s', video_id='v', near_duplicate_group='g', split='final_test'))
                              + '\n' + json.dumps(dict(sample_id='b', session_id='s2', video_id='v2', near_duplicate_group='g2')),
                              encoding='utf-8')
            with patch.object(sys, 'argv', ['assign_splits', '--manifest', str(source), '--out', str(output)]):
                with self.assertRaisesRegex(SystemExit, '--reassign'):
                    main()
            self.assertFalse(output.exists())
