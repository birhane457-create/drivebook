"""Token-server readiness and per-client rate-limit tests."""
from pathlib import Path
import sys
import unittest

from starlette.requests import Request

TOKEN_SERVER_DIR = Path(__file__).resolve().parents[1] / "token-server"
sys.path.insert(0, str(TOKEN_SERVER_DIR))

from app import client_ip, configuration_errors, is_rate_limited, requests_by_ip


class TokenServerConfigurationTests(unittest.TestCase):
    def test_local_development_configuration_is_accepted(self):
        errors = configuration_errors(
            "development",
            "devkey",
            "local-development-secret-at-least-32-characters",
            "ws://localhost:7880",
        )
        self.assertEqual(errors, [])

    def test_production_rejects_local_credentials_and_insecure_browser_url(self):
        errors = configuration_errors(
            "production",
            "devkey",
            "local-development-secret-at-least-32-characters",
            "ws://localhost:7880",
        )
        self.assertTrue(any("development LiveKit credentials" in item for item in errors))
        self.assertTrue(any("wss://" in item for item in errors))

    def test_production_requires_secure_worker_livekit_url(self):
        errors = configuration_errors(
            "production",
            "production-key",
            "production-secret",
            "wss://browser.example.livekit.cloud",
            worker_livekit_url="ws://livekit:7880",
        )
        self.assertTrue(any("LIVEKIT_WS_URL must use wss://" in item for item in errors))

    def test_quality_logging_requires_a_consent_notice_version(self):
        errors = configuration_errors(
            "development", "devkey", "secret", "ws://localhost:7880",
            quality_enabled=True, notice_version="",
        )
        self.assertTrue(any("QUALITY_CONSENT_NOTICE_VERSION" in item for item in errors))

    def test_client_ip_uses_proxy_overwritten_real_ip_not_untrusted_forwarded_chain(self):
        request = Request({
            "type": "http",
            "method": "POST",
            "path": "/api/token",
            "headers": [
                (b"x-real-ip", b"192.0.2.10"),
                (b"x-forwarded-for", b"198.51.100.99, 192.0.2.10"),
            ],
            "client": ("172.20.0.5", 12345),
            "server": ("token-server", 8081),
        })
        self.assertEqual(client_ip(request), "192.0.2.10")


class TokenRateLimitTests(unittest.TestCase):
    def setUp(self):
        requests_by_ip.clear()

    def test_limit_is_enforced_per_ip_and_window_expires(self):
        import app

        old_max = app.max_sessions
        old_window = app.window_seconds
        try:
            app.max_sessions = 2
            app.window_seconds = 60
            self.assertFalse(is_rate_limited("192.0.2.1", now=100.0))
            self.assertFalse(is_rate_limited("192.0.2.1", now=101.0))
            self.assertTrue(is_rate_limited("192.0.2.1", now=102.0))
            self.assertFalse(is_rate_limited("192.0.2.1", now=162.0))
            self.assertFalse(is_rate_limited("192.0.2.2", now=102.0))
        finally:
            app.max_sessions = old_max
            app.window_seconds = old_window
            requests_by_ip.clear()


if __name__ == "__main__":
    unittest.main()
