"""Single-process scheduler for daily evaluation and three-day proposal batches."""
from __future__ import annotations

import logging
import os
import time
from datetime import datetime, timedelta, timezone

from quality_evaluator import evaluate_pending_sessions, generate_recurring_proposals
from quality_store import QualityStore


logging.basicConfig(
    level=os.getenv("QUALITY_LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("drivebook.quality.scheduler")


def _parse_timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def run_cycle(store: QualityStore) -> dict[str, int]:
    now = datetime.now(timezone.utc)
    eval_hours = max(1, int(os.getenv("QUALITY_EVALUATION_INTERVAL_HOURS", "24")))
    proposal_days = max(1, int(os.getenv("QUALITY_PROPOSAL_INTERVAL_DAYS", "3")))
    retention_days = max(1, int(os.getenv("QUALITY_TRANSCRIPT_RETENTION_DAYS", "30")))
    min_sessions = max(2, int(os.getenv("QUALITY_MIN_SESSIONS_PER_PROPOSAL", "3")))

    recovered = store.recover_stale_sessions(max_age_hours=6)
    evaluated = 0
    proposals = 0

    last_eval = _parse_timestamp(store.get_state("last_evaluation_at"))
    if last_eval is None or now - last_eval >= timedelta(hours=eval_hours):
        evaluated = evaluate_pending_sessions(store)
        store.set_state("last_evaluation_at", now.isoformat(timespec="seconds"))
        logger.info("Daily evaluation completed; sessions_evaluated=%s", evaluated)

    last_proposal = _parse_timestamp(store.get_state("last_proposal_at"))
    if last_proposal is None:
        # Start the first three-day proposal window at deployment, not immediately.
        store.set_state("last_proposal_at", now.isoformat(timespec="seconds"))
    elif now - last_proposal >= timedelta(days=proposal_days):
        proposals = generate_recurring_proposals(
            store,
            min_sessions=min_sessions,
            period_days=max(30, proposal_days),
        )
        store.set_state("last_proposal_at", now.isoformat(timespec="seconds"))
        logger.info("Proposal batch completed; proposals_created_or_updated=%s", proposals)

    purged = store.purge_expired_transcripts(retention_days)
    if purged:
        logger.info("Transcript retention cleanup completed; sessions_purged=%s", purged)

    return {
        "sessions_recovered": recovered,
        "sessions_evaluated": evaluated,
        "proposals_created_or_updated": proposals,
        "sessions_purged": purged,
    }


def main() -> None:
    database_path = os.getenv("QUALITY_DB_PATH", "/data/drivebook-ai-quality.sqlite3")
    store = QualityStore(database_path)
    logger.info("Quality scheduler started; database_path=%s", database_path)

    while True:
        try:
            run_cycle(store)
        except Exception:
            logger.exception("Quality scheduler cycle failed")
        time.sleep(3600)


if __name__ == "__main__":
    main()
