import base64
import hashlib
import hmac
import json
import time
import unittest

from http_worker import valid_delivery


class QStashDeliveryTests(unittest.TestCase):
    endpoint = "https://worker.example.test/process"
    keys = ("current-test-key", "next-test-key")
    body = b'{"id": "00000000-0000-0000-0000-000000000001"}'

    def sign(self, **overrides):
        def encode(value):
            return base64.urlsafe_b64encode(value).rstrip(b"=")

        now = int(time.time())
        claims = dict(iss="Upstash", sub=self.endpoint, nbf=now - 10, exp=now + 10,
                      body=encode(hashlib.sha256(self.body).digest()).decode())
        claims.update(overrides)
        data = encode(b'{"alg":"HS256"}') + b"." + encode(json.dumps(claims).encode())
        return (data + b"." + encode(hmac.digest(self.keys[1].encode(), data, "sha256"))).decode()

    def test_accepts_exact_payload_signed_with_next_key(self):
        self.assertTrue(valid_delivery(self.sign(), self.body, self.endpoint, self.keys))

    def test_rejects_changed_body_wrong_endpoint_expired_and_invalid_signature(self):
        self.assertFalse(valid_delivery(self.sign(), self.body + b" ", self.endpoint, self.keys))
        self.assertFalse(valid_delivery(self.sign(sub="https://elsewhere.example.test/process"),
                                        self.body, self.endpoint, self.keys))
        self.assertFalse(valid_delivery(self.sign(exp=0), self.body, self.endpoint, self.keys))
        self.assertFalse(valid_delivery(self.sign(), self.body, self.endpoint, ("wrong-key",)))
