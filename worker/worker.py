import hashlib
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import subprocess
import tempfile
import time
import uuid
import boto3
from botocore.config import Config
from blob_store import VercelBlobStore

import psycopg

ROOT = Path(os.environ.get("MEDIA_ROOT", "/media"))
S3_ENDPOINT = os.getenv("BLOB_S3_ENDPOINT")
S3_BUCKET = os.getenv("BLOB_BUCKET")
configured_provider = os.getenv("BLOB_PROVIDER")
has_s3_credentials = bool(S3_ENDPOINT and S3_BUCKET and os.getenv("BLOB_ACCESS_KEY") and os.getenv("BLOB_SECRET_KEY"))
if configured_provider == "vercel":
    object_store = VercelBlobStore()
    storage_kind = "vercel"
elif configured_provider == "s3" or (configured_provider is None and has_s3_credentials):
    if not has_s3_credentials:
        raise RuntimeError("S3 media storage configuration is incomplete")
    object_store = boto3.client("s3", endpoint_url=S3_ENDPOINT, region_name=os.getenv("BLOB_REGION", "auto"),
                                aws_access_key_id=os.environ["BLOB_ACCESS_KEY"],
                                aws_secret_access_key=os.environ["BLOB_SECRET_KEY"],
                                config=Config(connect_timeout=3, read_timeout=12, retries={"max_attempts": 3, "mode": "standard"}))
    storage_kind = "s3"
elif configured_provider in (None, "local"):
    object_store = None
    storage_kind = "local"
else:
    raise RuntimeError("BLOB_PROVIDER must be local, s3, or vercel")

def object_path(key):
    name = Path(key).name
    if name != key or not name.endswith(('.source', '.mp4', '.jpg')):
        raise ValueError('Invalid private media object key')
    return ROOT / name

def fetch_source(key, path):
    if storage_kind == "vercel":
        object_store.get_file(key, path)
    elif object_store:
        response = object_store.get_object(Bucket=S3_BUCKET, Key=key)
        with path.open("wb") as output:
            for chunk in response["Body"].iter_chunks(1024 * 1024):
                output.write(chunk)
    else:
        import shutil
        shutil.copyfile(object_path(key), path)

def store_file(local_path, key):
    if storage_kind == "vercel":
        object_store.put_file(local_path, key)
    elif object_store:
        object_store.upload_file(str(local_path), S3_BUCKET, key, ExtraArgs={"ServerSideEncryption": "AES256"})
    else:
        import shutil
        target = object_path(key)
        staged = target.with_suffix(target.suffix + ".tmp")
        shutil.copyfile(local_path, staged)
        staged.replace(target)

def run(*args, timeout=30):
    return subprocess.run(args, timeout=timeout, check=True, capture_output=True).stdout

def process(source, work):
    with source.open("rb") as handle:
        signature = handle.read(12)
    if signature[4:8] == b"ftyp":
        container = "mov"
    elif signature[:4] == bytes.fromhex("1a45dfa3"):
        container = "matroska"
    else:
        raise ValueError("Unsupported media container")
    info = json.loads(run("ffprobe", "-v", "error", "-protocol_whitelist", "file", "-f", container, "-show_format",
                          "-show_streams", "-of", "json", str(source)))
    duration = float(info["format"]["duration"])
    streams = [stream for stream in info["streams"] if stream["codec_type"] == "video"]
    if not 0 < duration <= 120 or not streams or streams[0]["width"] * streams[0]["height"] > 3840 * 2160:
        raise ValueError("Media duration or resolution is outside the supported bounds")
    output = work / "video.mp4"
    thumb = work / "thumb.jpg"
    base = ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", container, "-threads", "1", "-i", str(source)]
    run(*base, "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=-2:480", "-filter_threads", "1",
        "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", "-preset", "veryfast",
        "-c:a", "aac", "-movflags", "+faststart", str(output), timeout=75)
    run(*base, "-frames:v", "1", "-vf", "scale=480:-2", "-filter_threads", "1", str(thumb))
    return duration, {"width": streams[0]["width"], "height": streams[0]["height"]}

def seed(conn):
    for slug, hue in (("blue-hour", "0"), ("afterlight", "56"), ("night-signal", "115")):
        with conn.transaction():
            item = conn.execute("SELECT id FROM content WHERE slug=%s", (slug,)).fetchone()
            if item is None:
                continue
            source = ROOT / (slug + "-original.mp4")
            if not source.exists():
                with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
                    target = Path(tmp) / "sample.mp4"
                    run("ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                        "testsrc2=size=640x360:rate=24:duration=12", "-vf", "hue=h=" + hue,
                        "-filter_threads", "1", "-threads", "2", "-c:v", "libx264", str(target))
                    target.replace(source)
            sha = hashlib.sha256(source.read_bytes()).hexdigest()
            conn.execute("INSERT INTO assets(content_id,source_key,checksum) VALUES(%s,%s,%s) ON CONFLICT DO NOTHING",
                         (item[0], source.name, sha))
            conn.execute("INSERT INTO jobs(asset_id) SELECT id FROM assets WHERE source_key=%s ON CONFLICT DO NOTHING",
                         (source.name,))

def claim(conn, job_id=None):
    claim_id = uuid.uuid4()
    with conn.transaction():
        conn.execute("""UPDATE jobs SET state='failed',error='Processing lease expired'
            WHERE state='running' AND lease_until<=now() AND attempts>=3
            AND (%s::uuid IS NULL OR id=%s)""", (job_id, job_id))
        return conn.execute("""WITH candidate AS (
            SELECT id FROM jobs WHERE attempts<3 AND (%s::uuid IS NULL OR id=%s) AND
            ((state IN ('queued','retry') AND available_at<=now()) OR (state='running' AND lease_until<=now()))
            ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
            UPDATE jobs j SET state='running',attempts=attempts+1,claim=%s,lease_until=now()+interval '3 minutes'
            FROM candidate c, assets a WHERE j.id=c.id AND j.asset_id=a.id
            RETURNING j.id,j.asset_id,j.attempts,j.claim,a.source_key""", (job_id, job_id, claim_id)).fetchone()

def handle(conn, job):
    job_id, asset_id, attempts, claim_id, source_key = job
    try:
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            work = Path(tmp)
            source = work / "source"
            fetch_source(source_key, source)
            duration, meta = process(source, work)
            video = f"{asset_id}-{claim_id}.mp4"
            thumb = f"{asset_id}-{claim_id}.jpg"
            store_file(work / "video.mp4", video)
            store_file(work / "thumb.jpg", thumb)
            with conn.transaction():
                changed = conn.execute("UPDATE jobs SET state='ready',error=NULL WHERE id=%s AND claim=%s AND state='running'",
                                       (job_id, claim_id)).rowcount
                if changed:
                    conn.execute("""INSERT INTO renditions VALUES(%s,%s,%s,%s,%s)
                        ON CONFLICT(asset_id) DO UPDATE SET media_key=excluded.media_key,
                        thumbnail_key=excluded.thumbnail_key,duration=excluded.duration,metadata=excluded.metadata""",
                                 (asset_id, video, thumb, duration, json.dumps(meta)))
        print(json.dumps({"event": "job_processed", "job": str(job_id)}))
    except (subprocess.SubprocessError, OSError, ValueError, KeyError):
        state = "failed" if attempts >= 3 else "retry"
        with conn.transaction():
            conn.execute("""UPDATE jobs SET state=%s,error='Media could not be decoded or processed',
                available_at=now()+make_interval(secs=>%s) WHERE id=%s AND claim=%s AND state='running'""",
                         (state, 2 ** attempts, job_id, claim_id))
        print(json.dumps({"event": "job_processing_error", "job": str(job_id), "state": state}))

def main():
    ROOT.mkdir(parents=True, exist_ok=True)
    if os.getenv("HEALTHCHECK_ENABLED") == "1":
        def serve_health():
            class Handler(BaseHTTPRequestHandler):
                def do_GET(self):
                    if self.path == "/health":
                        self.send_response(200)
                        self.end_headers()
                        self.wfile.write(b"ok")
                    else:
                        self.send_error(404)
                def log_message(self, *_args):
                    pass
            HTTPServer(("0.0.0.0", 8090), Handler).serve_forever()
        threading.Thread(target=serve_health,daemon=True).start()
    while True:
        try:
            with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=4, autocommit=True) as conn:
                if os.getenv("SEED_MEDIA") == "1":
                    seed(conn)
                while True:
                    job = claim(conn)
                    if job:
                        handle(conn, job)
                    else:
                        time.sleep(1)
        except psycopg.Error:
            print(json.dumps({"event": "database_unavailable"}))
            time.sleep(3)

if __name__ == "__main__":
    main()
