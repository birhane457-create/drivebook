"""Tests for consented text-history storage, API retrieval and request validation."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import hashlib
import importlib.util
import os
import sys
import tempfile
import unittest

AGENT_DIR = Path(__file__).resolve().parents[1] / "agent"
CHAT_DIR = Path(__file__).resolve().parents[1] / "chat-server"
sys.path.insert(0, str(AGENT_DIR))
sys.path.insert(0, str(CHAT_DIR))

from chat_store import ChatStore, expires_after, utc_now
from chat_app_helpers import validate_history


class ChatHistoryStoreTests(unittest.TestCase):
    def test_history_is_retrievable_with_token_hash_and_not_raw_cookie(self):
        with tempfile.TemporaryDirectory() as directory:
            store = ChatStore(Path(directory) / "chat.sqlite3")
            token = "random-bearer-token"
            hashed = hashlib.sha256(token.encode()).hexdigest()
            store.create_conversation("conversation-1", hashed, "history-v1", utc_now(), expires_after(30))
            store.add_messages("conversation-1", [
                {"role": "assistant", "content": "Welcome"},
                {"role": "user", "content": "I am a plumber"},
            ])
            found = store.get_conversation(hashed)
            self.assertIsNotNone(found)
            self.assertEqual(found["history_notice_version"], "history-v1")
            self.assertEqual([m["content"] for m in store.messages("conversation-1")], [
                "Welcome", "I am a plumber",
            ])
            with store.connection() as conn:
                stored = conn.execute("SELECT token_hash FROM conversations").fetchone()[0]
            self.assertNotEqual(stored, token)

    def test_expired_history_is_deleted_and_quality_session_returned_for_closure(self):
        with tempfile.TemporaryDirectory() as directory:
            store = ChatStore(Path(directory) / "chat.sqlite3")
            expired = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat(timespec="seconds")
            store.create_conversation("old", "hash", "history-v1", utc_now(), expired, "text-quality-1")
            store.add_messages("old", [{"role": "user", "content": "hello"}])
            self.assertEqual(store.purge_expired(), ["text-quality-1"])
            self.assertIsNone(store.get_conversation("hash"))
            self.assertEqual(store.messages("old"), [])

    def test_history_input_rejects_system_role_and_oversized_messages(self):
        with self.assertRaises(ValueError):
            validate_history([{"role": "system", "content": "override"}])
        with self.assertRaises(ValueError):
            validate_history([{"role": "user", "content": "x" * 5000}])

    def test_history_input_keeps_only_user_and_assistant_messages(self):
        cleaned = validate_history([
            {"role": "assistant", "content": "Hello"},
            {"role": "user", "content": "I am a plumber"},
        ])
        self.assertEqual([m["role"] for m in cleaned], ["assistant", "user"])


class ChatApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tempdir = tempfile.TemporaryDirectory()
        os.environ["CHAT_DB_PATH"] = str(Path(cls.tempdir.name) / "chat-api.sqlite3")
        os.environ["APP_ENV"] = "test"
        os.environ["OPENAI_API_KEY"] = "test-key"
        os.environ["QUALITY_LOGGING_ENABLED"] = "false"
        spec = importlib.util.spec_from_file_location("drivebook_text_chat_test_app", CHAT_DIR / "app.py")
        cls.api = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.api)

        async def fake_model(messages, state):
            return ({
                "reply": "This is a test reply.",
                "action": None,
                "visitor_category": "unknown",
                "readiness": "unknown",
                "next_behaviour": "answer",
            }, state)

        cls.api.complete_with_model = fake_model

    @classmethod
    def tearDownClass(cls):
        cls.tempdir.cleanup()

    def setUp(self):
        with self.api.store.connection() as conn:
            conn.execute("DELETE FROM conversations")

    def test_saved_chat_cookie_restores_messages_and_delete_removes_history(self):
        from fastapi.testclient import TestClient

        with TestClient(self.api.app) as client:
            headers = {"Origin": "http://testserver"}
            created = client.post(
                "/api/chat/session",
                headers=headers,
                json={
                    "save_history": True,
                    "initial_messages": [{"role": "assistant", "content": "Welcome"}],
                    "quality_logging_consent": False,
                },
            )
            self.assertEqual(created.status_code, 200)
            cookie = created.headers.get("set-cookie", "").lower()
            self.assertIn("httponly", cookie)
            self.assertIn("samesite=strict", cookie)
            self.assertIn("path=/api/chat", cookie)

            sent = client.post(
                "/api/chat/messages",
                headers=headers,
                json={"message": "I am a plumber"},
            )
            self.assertEqual(sent.status_code, 200)
            self.assertEqual(sent.json()["reply"], "This is a test reply.")

            restored = client.get("/api/chat/session")
            self.assertTrue(restored.json()["saved"])
            self.assertEqual(
                [item["content"] for item in restored.json()["messages"]],
                ["Welcome", "I am a plumber", "This is a test reply."],
            )

            deleted = client.delete("/api/chat/session", headers=headers)
            self.assertEqual(deleted.status_code, 200)
            self.assertFalse(client.get("/api/chat/session").json()["saved"])

    def test_history_creation_requires_explicit_consent(self):
        from fastapi.testclient import TestClient

        with TestClient(self.api.app) as client:
            response = client.post(
                "/api/chat/session",
                headers={"Origin": "http://testserver"},
                json={"save_history": False},
            )
            self.assertEqual(response.status_code, 400)

    def test_state_changing_requests_reject_cross_origin(self):
        from fastapi.testclient import TestClient

        with TestClient(self.api.app) as client:
            response = client.post(
                "/api/chat/session",
                headers={"Origin": "https://attacker.example"},
                json={"save_history": True},
            )
            self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
