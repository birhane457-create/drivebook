"""Private SQLite persistence for opt-in DriveBook guide quality evaluation.

Only committed text messages are stored. Audio is never written by this module.
Raw redacted transcript text is deleted by the scheduled retention task.
"""
from __future__ import annotations

import json
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterator
from uuid import uuid4


EMAIL_RE = re.compile(r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b")
CARD_RE = re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)")
PHONE_RE = re.compile(r"(?<!\w)(?:\+?\d[\d\s().-]{7,}\d)(?!\w)")
MAX_MESSAGE_CHARS = 10000


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def redact_text(value: str) -> str:
    """Redact common contact/payment identifiers before text reaches SQLite."""
    text = str(value or "")[:MAX_MESSAGE_CHARS]
    text = EMAIL_RE.sub("[redacted email]", text)
    text = CARD_RE.sub("[redacted number]", text)
    text = PHONE_RE.sub("[redacted phone]", text)
    return text


class QualityStore:
    def __init__(self, database_path: str | Path):
        self.path = Path(database_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.path), timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=10000")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA secure_delete=ON")
        conn.execute("PRAGMA synchronous=NORMAL")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def initialize(self) -> None:
        with self.connection() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS sessions (
                    id TEXT PRIMARY KEY,
                    room_name TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    ended_at TEXT,
                    close_reason TEXT,
                    error_type TEXT,
                    model_name TEXT,
                    prompt_version TEXT NOT NULL,
                    knowledge_version TEXT NOT NULL,
                    consent_notice_version TEXT NOT NULL DEFAULT '',
                    consented_at TEXT,
                    evaluated_at TEXT,
                    transcript_purged_at TEXT
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    interrupted INTEGER NOT NULL DEFAULT 0
                );

                CREATE INDEX IF NOT EXISTS idx_messages_session
                    ON messages(session_id, id);
                CREATE INDEX IF NOT EXISTS idx_sessions_pending
                    ON sessions(ended_at, evaluated_at);

                CREATE TABLE IF NOT EXISTS evaluations (
                    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
                    evaluated_at TEXT NOT NULL,
                    rubric_version TEXT NOT NULL,
                    flags_json TEXT NOT NULL,
                    needs_review INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS improvement_proposals (
                    id TEXT PRIMARY KEY,
                    proposal_key TEXT NOT NULL UNIQUE,
                    category TEXT NOT NULL,
                    title TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    priority TEXT NOT NULL,
                    evidence_sessions INTEGER NOT NULL,
                    status TEXT NOT NULL DEFAULT 'DRAFT',
                    first_observed_at TEXT NOT NULL,
                    last_observed_at TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS evaluation_runs (
                    id TEXT PRIMARY KEY,
                    started_at TEXT NOT NULL,
                    completed_at TEXT,
                    sessions_evaluated INTEGER NOT NULL DEFAULT 0,
                    proposals_updated INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS scheduler_state (
                    state_key TEXT PRIMARY KEY,
                    state_value TEXT NOT NULL
                );
                """
            )
            # Upgrade databases created by an earlier version without discarding history.
            columns = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(sessions)").fetchall()
            }
            if "consent_notice_version" not in columns:
                conn.execute(
                    "ALTER TABLE sessions ADD COLUMN consent_notice_version TEXT NOT NULL DEFAULT ''"
                )
            if "consented_at" not in columns:
                conn.execute("ALTER TABLE sessions ADD COLUMN consented_at TEXT")

    def start_session(
        self,
        session_id: str,
        room_name: str,
        model_name: str,
        prompt_version: str,
        knowledge_version: str,
        consent_notice_version: str = "",
        consented_at: str = "",
    ) -> None:
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO sessions
                    (id, room_name, started_at, model_name, prompt_version, knowledge_version,
                     consent_notice_version, consented_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    session_id,
                    room_name[:256],
                    utc_now(),
                    model_name[:128],
                    prompt_version,
                    knowledge_version,
                    consent_notice_version[:128],
                    consented_at[:64],
                ),
            )

    def add_message(
        self,
        session_id: str,
        role: str,
        content: str,
        interrupted: bool = False,
    ) -> None:
        if role not in {"user", "assistant"}:
            return
        safe_content = redact_text(content).strip()
        if not safe_content:
            return
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO messages(session_id, role, content, created_at, interrupted)
                VALUES (?, ?, ?, ?, ?)
                """,
                (session_id, role, safe_content, utc_now(), int(bool(interrupted))),
            )

    def close_session(self, session_id: str, reason: str = "", error_type: str = "") -> None:
        with self.connection() as conn:
            conn.execute(
                """
                UPDATE sessions
                SET ended_at = COALESCE(ended_at, ?),
                    close_reason = COALESCE(close_reason, ?),
                    error_type = COALESCE(error_type, ?)
                WHERE id = ?
                """,
                (utc_now(), str(reason)[:100], str(error_type)[:160], session_id),
            )

    def recover_stale_sessions(self, max_age_hours: int = 6) -> int:
        cutoff = (
            datetime.now(timezone.utc) - timedelta(hours=max(1, max_age_hours))
        ).isoformat(timespec="seconds")
        with self.connection() as conn:
            cursor = conn.execute(
                """
                UPDATE sessions
                SET ended_at = ?, close_reason = 'worker_timeout',
                    error_type = COALESCE(error_type, 'Worker session did not close cleanly')
                WHERE ended_at IS NULL AND started_at < ?
                """,
                (utc_now(), cutoff),
            )
            return cursor.rowcount

    def pending_sessions(self) -> list[sqlite3.Row]:
        with self.connection() as conn:
            return conn.execute(
                """
                SELECT id, started_at, ended_at
                FROM sessions
                WHERE ended_at IS NOT NULL AND evaluated_at IS NULL
                ORDER BY ended_at
                """
            ).fetchall()

    def messages_for_session(self, session_id: str) -> list[dict]:
        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT role, content, interrupted, created_at
                FROM messages WHERE session_id = ? ORDER BY id
                """,
                (session_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def save_evaluation(self, session_id: str, flags: list[str], rubric_version: str) -> None:
        evaluated_at = utc_now()
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO evaluations(session_id, evaluated_at, rubric_version, flags_json, needs_review)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET
                    evaluated_at=excluded.evaluated_at,
                    rubric_version=excluded.rubric_version,
                    flags_json=excluded.flags_json,
                    needs_review=excluded.needs_review
                """,
                (
                    session_id,
                    evaluated_at,
                    rubric_version,
                    json.dumps(sorted(set(flags))),
                    int(bool(flags)),
                ),
            )
            conn.execute(
                "UPDATE sessions SET evaluated_at = ? WHERE id = ?",
                (evaluated_at, session_id),
            )

    def get_state(self, key: str) -> str | None:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT state_value FROM scheduler_state WHERE state_key = ?", (key,)
            ).fetchone()
        return row["state_value"] if row else None

    def set_state(self, key: str, value: str) -> None:
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO scheduler_state(state_key, state_value) VALUES (?, ?)
                ON CONFLICT(state_key) DO UPDATE SET state_value=excluded.state_value
                """,
                (key, value),
            )

    def recent_evaluations(self, since: str) -> list[dict]:
        with self.connection() as conn:
            rows = conn.execute(
                """
                SELECT e.session_id, e.evaluated_at, e.flags_json
                FROM evaluations e
                WHERE e.evaluated_at >= ?
                """,
                (since,),
            ).fetchall()
        return [dict(row) for row in rows]

    def upsert_proposal(
        self,
        proposal_key: str,
        category: str,
        title: str,
        summary: str,
        priority: str,
        evidence_sessions: int,
        first_observed_at: str,
        last_observed_at: str,
    ) -> bool:
        now = utc_now()
        with self.connection() as conn:
            existing = conn.execute(
                "SELECT status FROM improvement_proposals WHERE proposal_key = ?",
                (proposal_key,),
            ).fetchone()
            if existing and existing["status"] != "DRAFT":
                return False
            conn.execute(
                """
                INSERT INTO improvement_proposals (
                    id, proposal_key, category, title, summary, priority,
                    evidence_sessions, status, first_observed_at, last_observed_at,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?)
                ON CONFLICT(proposal_key) DO UPDATE SET
                    evidence_sessions=excluded.evidence_sessions,
                    last_observed_at=excluded.last_observed_at,
                    summary=excluded.summary,
                    priority=excluded.priority,
                    updated_at=excluded.updated_at
                WHERE improvement_proposals.status = 'DRAFT'
                """,
                (
                    uuid4().hex,
                    proposal_key,
                    category,
                    title,
                    summary,
                    priority,
                    evidence_sessions,
                    first_observed_at,
                    last_observed_at,
                    now,
                    now,
                ),
            )
        return True

    def list_proposals(self, status: str | None = "DRAFT") -> list[dict]:
        with self.connection() as conn:
            if status:
                rows = conn.execute(
                    """
                    SELECT * FROM improvement_proposals
                    WHERE status = ? ORDER BY
                        CASE priority WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END,
                        evidence_sessions DESC, updated_at DESC
                    """,
                    (status,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM improvement_proposals ORDER BY updated_at DESC"
                ).fetchall()
        return [dict(row) for row in rows]

    def backup_to(self, destination: str | Path) -> str:
        target_path = Path(destination)
        target_path.parent.mkdir(parents=True, exist_ok=True)
        if target_path.resolve() == self.path.resolve():
            raise ValueError("Backup destination must differ from the live SQLite database")
        source = sqlite3.connect(str(self.path), timeout=10)
        target = sqlite3.connect(str(target_path), timeout=10)
        try:
            source.backup(target)
        finally:
            target.close()
            source.close()
        return str(target_path)

    def purge_expired_transcripts(self, retention_days: int = 30) -> int:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=max(1, retention_days))).isoformat(
            timespec="seconds"
        )
        now = utc_now()
        with self.connection() as conn:
            expired = conn.execute(
                """
                SELECT id FROM sessions
                WHERE ended_at IS NOT NULL AND ended_at < ? AND transcript_purged_at IS NULL
                """,
                (cutoff,),
            ).fetchall()
            ids = [row["id"] for row in expired]
            if ids:
                conn.executemany("DELETE FROM messages WHERE session_id = ?", [(item,) for item in ids])
                conn.executemany(
                    "UPDATE sessions SET transcript_purged_at = ? WHERE id = ?",
                    [(now, item) for item in ids],
                )
        if ids:
            # Checkpoint and truncate the WAL after deletion so expired transcript
            # pages are not left indefinitely in the write-ahead log.
            with self.connection() as conn:
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        return len(ids)
