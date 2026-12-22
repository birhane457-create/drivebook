"""Tests for opt-in transcript storage and first-pass evaluation signals."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
import tempfile
import unittest
import sqlite3

AGENT_DIR = Path(__file__).resolve().parents[1] / "agent"
sys.path.insert(0, str(AGENT_DIR))

from quality_evaluator import analyse_messages, generate_recurring_proposals
from quality_store import QualityStore, redact_text


class QualityStorageTests(unittest.TestCase):
    def test_redacts_common_contact_and_payment_identifiers(self):
        value = "Email person@example.com, phone 0412 345 678, card 4242 4242 4242 4242"
        redacted = redact_text(value)
        self.assertNotIn("person@example.com", redacted)
        self.assertNotIn("0412 345 678", redacted)
        self.assertNotIn("4242 4242 4242 4242", redacted)
        self.assertIn("[redacted email]", redacted)

    def test_store_persists_redacted_messages_and_purges_transcript_only(self):
        with tempfile.TemporaryDirectory() as directory:
            store = QualityStore(Path(directory) / "quality.sqlite3")
            store.start_session("session-1", "opaque-room", "test-model", "prompt-hash", "knowledge-hash")
            store.add_message("session-1", "user", "Email me at person@example.com")
            store.add_message("session-1", "assistant", "I can explain the next step.")
            store.close_session("session-1", "user_initiated")

            messages = store.messages_for_session("session-1")
            self.assertEqual(len(messages), 2)
            self.assertNotIn("person@example.com", messages[0]["content"])

            old = (datetime.now(timezone.utc) - timedelta(days=45)).isoformat()
            with store.connection() as conn:
                conn.execute("UPDATE sessions SET ended_at = ? WHERE id = ?", (old, "session-1"))

            self.assertEqual(store.purge_expired_transcripts(30), 1)
            self.assertEqual(store.messages_for_session("session-1"), [])
            with store.connection() as conn:
                row = conn.execute(
                    "SELECT transcript_purged_at, prompt_version FROM sessions WHERE id = ?",
                    ("session-1",),
                ).fetchone()
            self.assertIsNotNone(row["transcript_purged_at"])
            self.assertEqual(row["prompt_version"], "prompt-hash")

    def test_heuristics_flag_uncertainty_policy_and_long_answers(self):
        messages = [
            {"role": "user", "content": "Can you confirm the refund rules?"},
            {
                "role": "assistant",
                "content": "I cannot confirm that. " + ("Please contact the provider. " * 30),
            },
        ]
        flags = analyse_messages(messages)
        self.assertIn("possible_knowledge_gap:cancellation_and_refunds", flags)
        self.assertIn("policy_reference_missing:cancellation_and_refunds", flags)
        self.assertIn("spoken_answer_too_long:cancellation_and_refunds", flags)


    def test_consent_notice_metadata_and_online_backup_are_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            source_path = Path(directory) / "quality.sqlite3"
            backup_path = Path(directory) / "backups" / "quality-copy.sqlite3"
            store = QualityStore(source_path)
            store.start_session(
                "consented-session",
                "opaque-room",
                "test-model",
                "prompt-hash",
                "knowledge-hash",
                consent_notice_version="2026-12-22-v1",
                consented_at="2026-12-22T10:00:00+00:00",
            )
            store.close_session("consented-session")
            store.backup_to(backup_path)

            with sqlite3.connect(backup_path) as conn:
                row = conn.execute(
                    "SELECT consent_notice_version, consented_at FROM sessions WHERE id = ?",
                    ("consented-session",),
                ).fetchone()
            self.assertEqual(row, ("2026-12-22-v1", "2026-12-22T10:00:00+00:00"))

    def test_old_quality_database_is_migrated_in_place(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "old.sqlite3"
            with sqlite3.connect(database) as conn:
                conn.executescript(
                    """
                    CREATE TABLE sessions (
                        id TEXT PRIMARY KEY,
                        room_name TEXT NOT NULL,
                        started_at TEXT NOT NULL,
                        ended_at TEXT,
                        close_reason TEXT,
                        error_type TEXT,
                        model_name TEXT,
                        prompt_version TEXT NOT NULL,
                        knowledge_version TEXT NOT NULL,
                        evaluated_at TEXT,
                        transcript_purged_at TEXT
                    );
                    """
                )
            QualityStore(database)
            with sqlite3.connect(database) as conn:
                columns = {row[1] for row in conn.execute("PRAGMA table_info(sessions)")}
            self.assertIn("consent_notice_version", columns)
            self.assertIn("consented_at", columns)

    def test_stale_sessions_are_recovered_for_evaluation(self):
        with tempfile.TemporaryDirectory() as directory:
            store = QualityStore(Path(directory) / "quality.sqlite3")
            store.start_session("stale", "opaque-room", "model", "p", "k")
            stale = (datetime.now(timezone.utc) - timedelta(hours=7)).isoformat()
            with store.connection() as conn:
                conn.execute("UPDATE sessions SET started_at = ? WHERE id = ?", (stale, "stale"))

            self.assertEqual(store.recover_stale_sessions(max_age_hours=6), 1)
            self.assertEqual([row["id"] for row in store.pending_sessions()], ["stale"])

    def test_recurring_proposal_requires_distinct_sessions(self):
        with tempfile.TemporaryDirectory() as directory:
            store = QualityStore(Path(directory) / "quality.sqlite3")
            for index in range(2):
                session_id = f"session-{index}"
                store.start_session(session_id, f"room-{index}", "model", "p", "k")
                store.close_session(session_id)
                store.save_evaluation(session_id, ["possible_knowledge_gap:pricing_and_subscriptions"], "test-rubric")
            self.assertEqual(generate_recurring_proposals(store, min_sessions=3), 0)
            session_id = "session-3"
            store.start_session(session_id, "room-3", "model", "p", "k")
            store.close_session(session_id)
            store.save_evaluation(session_id, ["possible_knowledge_gap:pricing_and_subscriptions"], "test-rubric")

            self.assertEqual(generate_recurring_proposals(store, min_sessions=3), 1)
            proposals = store.list_proposals()
            self.assertEqual(len(proposals), 1)
            self.assertEqual(proposals[0]["status"], "DRAFT")
            self.assertEqual(proposals[0]["evidence_sessions"], 3)


if __name__ == "__main__":
    unittest.main()
