"""Persistent, visitor-consented text-chat history, separate from quality logs."""
from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterator


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def expires_after(days: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=max(1, days))).isoformat(timespec="seconds")


class ChatStore:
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
                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    token_hash TEXT NOT NULL UNIQUE,
                    history_notice_version TEXT NOT NULL,
                    history_consented_at TEXT NOT NULL,
                    quality_session_id TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation
                    ON messages(conversation_id, id);
                CREATE INDEX IF NOT EXISTS idx_chat_conversations_expiry
                    ON conversations(expires_at);
                """
            )

    def create_conversation(
        self,
        conversation_id: str,
        token_hash: str,
        notice_version: str,
        consented_at: str,
        expires_at: str,
        quality_session_id: str | None = None,
    ) -> None:
        now = utc_now()
        with self.connection() as conn:
            conn.execute(
                """
                INSERT INTO conversations (
                    id, token_hash, history_notice_version, history_consented_at,
                    quality_session_id, created_at, updated_at, expires_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (conversation_id, token_hash, notice_version, consented_at,
                 quality_session_id, now, now, expires_at),
            )

    def get_conversation(self, token_hash: str) -> dict | None:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT * FROM conversations WHERE token_hash = ? AND expires_at > ?",
                (token_hash, utc_now()),
            ).fetchone()
        return dict(row) if row else None

    def messages(self, conversation_id: str) -> list[dict]:
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT role, content, created_at FROM messages "
                "WHERE conversation_id = ? ORDER BY id",
                (conversation_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def add_messages(self, conversation_id: str, messages: list[dict], retention_days: int = 30) -> None:
        if not messages:
            return
        now = utc_now()
        values = [
            (conversation_id, item["role"], item["content"], now)
            for item in messages
            if item.get("role") in {"user", "assistant"} and item.get("content")
        ]
        with self.connection() as conn:
            conn.executemany(
                "INSERT INTO messages(conversation_id, role, content, created_at) "
                "VALUES (?, ?, ?, ?)",
                values,
            )
            conn.execute(
                "UPDATE conversations SET updated_at = ? WHERE id = ?",
                (now, conversation_id),
            )

    def close_quality_session(self, token_hash: str) -> str | None:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT quality_session_id FROM conversations WHERE token_hash = ?",
                (token_hash,),
            ).fetchone()
            if not row or not row["quality_session_id"]:
                return None
            session_id = row["quality_session_id"]
            conn.execute(
                "UPDATE conversations SET quality_session_id = NULL WHERE token_hash = ?",
                (token_hash,),
            )
        return session_id

    def delete_conversation(self, token_hash: str) -> str | None:
        with self.connection() as conn:
            row = conn.execute(
                "SELECT quality_session_id FROM conversations WHERE token_hash = ?",
                (token_hash,),
            ).fetchone()
            quality_id = row["quality_session_id"] if row else None
            conn.execute("DELETE FROM conversations WHERE token_hash = ?", (token_hash,))
        with self.connection() as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        return quality_id

    def purge_expired(self) -> list[str]:
        with self.connection() as conn:
            rows = conn.execute(
                "SELECT quality_session_id FROM conversations WHERE expires_at <= ?",
                (utc_now(),),
            ).fetchall()
            quality_ids = [row["quality_session_id"] for row in rows if row["quality_session_id"]]
            conn.execute("DELETE FROM conversations WHERE expires_at <= ?", (utc_now(),))
        if rows:
            with self.connection() as conn:
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        return quality_ids

    def backup_to(self, destination: str | Path) -> str:
        target_path = Path(destination)
        target_path.parent.mkdir(parents=True, exist_ok=True)
        if target_path.resolve() == self.path.resolve():
            raise ValueError("Backup destination must differ from the live chat database")
        source = sqlite3.connect(str(self.path), timeout=10)
        target = sqlite3.connect(str(target_path), timeout=10)
        try:
            source.backup(target)
        finally:
            target.close()
            source.close()
        return str(target_path)
