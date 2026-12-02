import time
from pathlib import Path


class VercelBlobStore:
    """Private Vercel Blob adapter; the sync SDK reads BLOB_READ_WRITE_TOKEN from env."""
    def __init__(self, client=None):
        if client is None:
            from vercel.blob import sync
            client = sync
        self.client = client

    @staticmethod
    def pathname(key):
        name = Path(key).name
        if name != key or not name.endswith(('.source', '.mp4', '.jpg')):
            raise ValueError('Invalid private media object key')
        return 'streamsphere/' + name

    def get_file(self, key, destination):
        last_error = None
        for attempt in range(3):
            try:
                blob_key = self.pathname(key)
                with Path(destination).open('wb') as output:
                    if hasattr(self.client, 'stream_blob'):
                        with self.client.stream_blob(blob_key, access='private') as stream:
                            for chunk in stream:
                                output.write(chunk)
                    else:
                        result = self.client.get(blob_key, access='private')
                        stream = result.get('stream') if isinstance(result, dict) else getattr(result, 'stream', None)
                        if stream is None:
                            stream = result.get('body') if isinstance(result, dict) else getattr(result, 'body', None)
                        if stream is None:
                            raise FileNotFoundError(key)
                        if isinstance(stream, bytes):
                            output.write(stream)
                        elif hasattr(stream, 'read'):
                            while chunk := stream.read(1024 * 1024):
                                output.write(chunk)
                        else:
                            for chunk in stream:
                                output.write(chunk)
                return
            except Exception as error:
                last_error = error
                if attempt == 2:
                    raise
                time.sleep(0.2 * (2 ** attempt))
        raise last_error

    def put_file(self, source, key):
        source = Path(source)
        content_length = source.stat().st_size
        def chunks():
            with source.open('rb') as handle:
                while chunk := handle.read(1024 * 1024):
                    yield chunk
        last_error = None
        for attempt in range(3):
            try:
                put = getattr(self.client, 'put', None) or self.client.put_blob
                return put(self.pathname(key), chunks(), access='private', content_length=content_length,
                           content_type='video/mp4' if key.endswith('.mp4') else 'image/jpeg' if key.endswith('.jpg') else 'application/octet-stream',
                           add_random_suffix=False, allow_overwrite=True)
            except Exception as error:
                last_error = error
                if attempt == 2:
                    raise
                time.sleep(0.2 * (2 ** attempt))
        raise last_error

    def delete(self, key):
        delete = getattr(self.client, 'delete', None) or self.client.delete_blob
        return delete(self.pathname(key))
