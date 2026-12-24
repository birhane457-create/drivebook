"""Tests for consented text-history storage and request validation."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import hashlib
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


if __name__ == "__main__":
    unittest.main()
