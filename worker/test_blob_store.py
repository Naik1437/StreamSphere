import tempfile
import unittest
from pathlib import Path

from blob_store import VercelBlobStore


class FakeBlobClient:
    def __init__(self):
        self.calls = []
        self.fail_once = True

    def put(self, pathname, body, **options):
        body = b''.join(body) if not isinstance(body, bytes) else body
        self.calls.append(('put', pathname, body, options))
        if self.fail_once:
            self.fail_once = False
            raise OSError('temporary test outage')
        return {'pathname': pathname}

    def get(self, pathname, **options):
        self.calls.append(('get', pathname, options))
        return {'stream': [b'private-', b'media']}

    def delete(self, pathname):
        self.calls.append(('delete', pathname))


class VercelBlobWorkerTests(unittest.TestCase):
    def test_private_put_get_delete_with_bounded_retry(self):
        client = FakeBlobClient()
        store = VercelBlobStore(client)
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'output.mp4'
            source.write_bytes(b'rendition')
            result = store.put_file(source, '12345678-1234-1234-1234-123456789abc.mp4')
            self.assertEqual(result['pathname'], 'streamsphere/12345678-1234-1234-1234-123456789abc.mp4')
            self.assertEqual(client.calls[0][3]['access'], 'private')
            self.assertTrue(client.calls[0][3]['allow_overwrite'])
            target = Path(tmp) / 'download.mp4'
            store.get_file('12345678-1234-1234-1234-123456789abc.mp4', target)
            self.assertEqual(target.read_bytes(), b'private-media')
            self.assertEqual(client.calls[-1][2], {'access': 'private'})
            store.delete('12345678-1234-1234-1234-123456789abc.mp4')
            self.assertEqual(client.calls[-1][0], 'delete')
            self.assertEqual(len([call for call in client.calls if call[0] == 'put']), 2)

    def test_rejects_path_traversal_before_sdk_access(self):
        client = FakeBlobClient()
        store = VercelBlobStore(client)
        with self.assertRaises(ValueError):
            store.delete('../secret.mp4')
        self.assertEqual(client.calls, [])


if __name__ == '__main__':
    unittest.main()
