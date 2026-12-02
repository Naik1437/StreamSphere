import subprocess
import tempfile
import time
import unittest
from pathlib import Path

from worker import process, run


class MediaProcessingTests(unittest.TestCase):
    def test_original_fixture_produces_playable_rendition_and_thumbnail(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "fixture.mp4"
            run("ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                "testsrc2=size=160x90:rate=12:duration=2", "-threads", "1",
                "-c:v", "libx264", str(source))
            start = time.perf_counter()
            duration, metadata = process(source, root)
            print(f"2 s fixture transcode and thumbnail: {time.perf_counter() - start:.3f} s")
            self.assertAlmostEqual(duration, 2.0, places=1)
            self.assertEqual(metadata, {"width": 160, "height": 90})
            codec = run("ffprobe", "-v", "error", "-select_streams", "v:0",
                        "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(root / "video.mp4"))
            self.assertEqual(codec.strip(), b"h264")
            self.assertTrue((root / "thumb.jpg").read_bytes().startswith(b"\xff\xd8"))

    def test_corrupt_mp4_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "corrupt.mp4"
            source.write_bytes(b"\x00\x00\x00\x0cftypisom")
            with self.assertRaises(subprocess.CalledProcessError):
                process(source, root)
            self.assertFalse((root / "video.mp4").exists())


if __name__ == "__main__":
    unittest.main()
