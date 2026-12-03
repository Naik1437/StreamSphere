"""Run one leased media job per authenticated QStash delivery."""
import base64
import hashlib
import hmac
import json
import os
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock

import psycopg

from worker import ROOT, claim, handle


def decode(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def valid_delivery(signature, body, endpoint, keys):
    try:
        header, payload, supplied = signature.split(".")
        if json.loads(decode(header))["alg"] != "HS256":
            return False
        signed = f"{header}.{payload}".encode("ascii")
        mac = decode(supplied)
        if not any(hmac.compare_digest(hmac.digest(key.encode(), signed, "sha256"), mac) for key in keys):
            return False
        claims = json.loads(decode(payload))
        now = time.time()
        return (
            claims["iss"] == "Upstash"
            and claims["sub"] == endpoint
            and claims["nbf"] <= now < claims["exp"]
            and hmac.compare_digest(decode(claims["body"]), hashlib.sha256(body).digest())
        )
    except (ValueError, KeyError, TypeError, UnicodeError):
        return False


def process_delivery(job_id, database_url):
    with psycopg.connect(database_url, connect_timeout=5, autocommit=True) as conn:
        job = claim(conn, job_id)
        if job:
            handle(conn, job)
        row = conn.execute("SELECT state FROM jobs WHERE id=%s", (job_id,)).fetchone()
        return 204 if row and row[0] in ("ready", "failed") else 503


def main():
    ROOT.mkdir(parents=True, exist_ok=True)
    keys = (os.environ["QSTASH_CURRENT_SIGNING_KEY"], os.environ["QSTASH_NEXT_SIGNING_KEY"])
    endpoint = os.environ["MEDIA_WORKER_URL"]
    database_url = os.environ["DATABASE_URL"]
    if not all(keys) or not endpoint.startswith("https://") or not endpoint.endswith("/process"):
        raise RuntimeError("Configure QStash signing keys and the HTTPS /process URL")
    processing = Lock()

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def respond(self, status):
            self.send_response(status)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            self.respond(200 if self.path == "/health" else 404)

        def do_POST(self):
            if self.path != "/process":
                return self.respond(404)
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 256:
                    return self.respond(413)
                body = self.rfile.read(size)
            except (OSError, ValueError):
                return self.respond(400)
            if not valid_delivery(self.headers.get("Upstash-Signature", ""), body, endpoint, keys):
                return self.respond(401)
            try:
                job_id = uuid.UUID(json.loads(body)["id"])
            except (ValueError, TypeError, AttributeError, KeyError):
                return self.respond(400)
            if not processing.acquire(blocking=False):
                return self.respond(503)
            try:
                status = process_delivery(job_id, database_url)
            except Exception as error:
                print(json.dumps({"event": "delivery_error", "job": str(job_id), "type": type(error).__name__}))
                status = 503
            finally:
                processing.release()
            return self.respond(status)

        def log_message(self, *_args):
            pass

    ThreadingHTTPServer(("0.0.0.0", int(os.getenv("PORT", "10000"))), Handler).serve_forever()


if __name__ == "__main__":
    main()
