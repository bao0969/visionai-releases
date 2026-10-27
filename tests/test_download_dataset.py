import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from training.download_dataset import download_one, load_state, save_state


class Response(io.BytesIO):
    status = 200

    def __init__(self, payload, headers=None, status=200):
        super().__init__(payload)
        self.headers = headers or {}
        self.status = status


class DownloadIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dest = Path(self.temp.name) / 'data.zip'
        self.payload = b'verified-source'
        self.sha = hashlib.sha256(self.payload).hexdigest()
        self.addCleanup(patch.stopall)
        patch('training.download_dataset.free_disk_bytes', return_value=10**12).start()
        patch('training.download_dataset.time.sleep').start()
        patch('training.download_dataset.MAX_RETRIES', 1).start()

    def test_checksum_failure_never_overwrites_a_previous_destination(self):
        self.dest.write_bytes(b'previous-data')
        with patch('training.download_dataset.head_content_length', return_value=3), \
             patch('training.download_dataset.urllib.request.urlopen', return_value=Response(b'bad')):
            result = download_one('https://example.invalid/data', self.dest, self.sha)
        self.assertEqual(result.status, 'FAILED_DOWNLOAD')
        self.assertEqual(self.dest.read_bytes(), b'previous-data')

    def test_complete_verified_part_is_published_without_an_http_range_retry(self):
        self.dest.with_suffix('.zip.part').write_bytes(self.payload)
        with patch('training.download_dataset.head_content_length', return_value=len(self.payload)), \
             patch('training.download_dataset.urllib.request.urlopen') as fetch:
            result = download_one('https://example.invalid/data', self.dest, self.sha)
        self.assertEqual(result.status, 'DONE')
        fetch.assert_not_called()
        self.assertEqual(self.dest.read_bytes(), self.payload)

    def test_unpinned_or_unknown_length_bytes_are_never_reported_as_verified(self):
        with patch('training.download_dataset.head_content_length', return_value=None), \
             patch('training.download_dataset.urllib.request.urlopen', return_value=Response(b'possibly-truncated')):
            result = download_one('https://example.invalid/data', self.dest)
        self.assertEqual(result.status, 'UNVERIFIED')
        self.assertIsNotNone(result.sha256)
        with patch('training.download_dataset.head_content_length', return_value=None):
            self.assertEqual(download_one('https://example.invalid/data', self.dest).status, 'UNVERIFIED')

    def test_oversized_response_and_wrong_resume_range_are_rejected(self):
        with patch('training.download_dataset.head_content_length', return_value=2), \
             patch('training.download_dataset.urllib.request.urlopen', return_value=Response(b'123')):
            self.assertEqual(download_one('https://example.invalid/data', self.dest, self.sha).status, 'FAILED_DOWNLOAD')
        self.assertFalse(self.dest.exists())
        self.dest.with_suffix('.zip.part').write_bytes(self.payload[:3])
        with patch('training.download_dataset.head_content_length', return_value=len(self.payload)), \
             patch('training.download_dataset.urllib.request.urlopen',
                   return_value=Response(self.payload[3:], {'Content-Range': 'bytes 0-14/15'}, 206)):
            self.assertEqual(download_one('https://example.invalid/data', self.dest, self.sha).status, 'FAILED_DOWNLOAD')
        self.assertFalse(self.dest.exists())

    def test_state_is_atomic_and_corrupt_state_is_not_silently_reset(self):
        state = Path(self.temp.name) / 'state.json'
        save_state(state, {'sources': {'old': {'status': 'DONE'}}})
        before = state.read_bytes()
        with patch('training.download_dataset.os.replace', side_effect=OSError('simulated interrupted publication')):
            with self.assertRaises(OSError):
                save_state(state, {'sources': {}})
        self.assertEqual(state.read_bytes(), before)
        self.assertEqual(list(state.parent.glob('*.tmp')), [])
        state.write_text('{broken', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'corrupt'):
            load_state(state)
