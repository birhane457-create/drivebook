"""Deterministic first-pass quality signals and batched proposal generation.

These checks are heuristics, not an LLM-as-judge and not a factual-correctness score.
Every proposal remains DRAFT for human review.
"""
from __future__ import annotations

import argparse
import json
import os
import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from quality_store import QualityStore, utc_now


RUBRIC_VERSION = "heuristics-v1"

UNCERTAINTY_RE = re.compile(
    r"\b(i (?:do not|don't|cannot|can't) know|not sure|not confirmed|"
    r"can't confirm|cannot confirm|don't have that information|"
    r"not available in my knowledge|unable to verify|i can't verify)\b",
    re.IGNORECASE,
)
POLICY_RE = re.compile(
    r"\b(cancel(?:lation)?|refund|privacy|dispute|wallet expiry|terms and conditions)\b",
    re.IGNORECASE,
)
POLICY_REFERENCE_RE = re.compile(
    r"\b(official policy|current policy|terms|booking details|official document)\b",
    re.IGNORECASE,
)
TRADIE_RE = re.compile(
    r"\b(tradie|plumber|electrician|builder|painter|cleaner|mechanic|"
    r"landscap(?:er|ing)|service business)\b",
    re.IGNORECASE,
)
INSTRUCTOR_RE = re.compile(
    r"\b(driving instructor|learner driver|driving lesson|instructor marketplace)\b",
    re.IGNORECASE,
)

TOPIC_PATTERNS = [
    ("privacy_and_data", re.compile(r"\b(privacy|personal data|transcript|microphone|stored)\b", re.I)),
    ("cancellation_and_refunds", re.compile(r"\b(cancel(?:lation)?|refund|dispute|wallet expiry|terms and conditions)\b", re.I)),
    ("ai_receptionist", re.compile(r"\b(ai receptionist|voice line|answer calls|phone assistant|phone calls)\b", re.I)),
    ("website_and_branding", re.compile(r"\b(website|web site|custom domain|domain|branding|brand|logo|slug|booking page)\b", re.I)),
    ("pricing_and_subscriptions", re.compile(r"\b(price|pricing|cost|plan|subscription|monthly|annual|yearly)\b", re.I)),
    ("payments_and_payouts", re.compile(r"\b(payment|payout|commission|fee|stripe|transfer)\b", re.I)),
    ("onboarding_and_registration", re.compile(r"\b(register|registration|sign up|signup|apply|application|onboarding|get started)\b", re.I)),
    ("bookings_and_availability", re.compile(r"\b(booking|bookings|calendar|availability|schedule|appointment|time slot)\b", re.I)),
    ("business_model", re.compile(r"\b(tradie|instructor|marketplace|saas|service business)\b", re.I)),
]


def topic_for_question(question: str) -> str:
    for topic, pattern in TOPIC_PATTERNS:
        if pattern.search(question):
            return topic
    return "general"


PROPOSAL_TEMPLATES = {
    "possible_knowledge_gap": (
        "Review a recurring product-knowledge gap",
        "Several answers used uncertainty language. Compare the recurring questions with "
        "the current approved product facts. Add or clarify knowledge only where the source "
        "of truth confirms the answer.",
        "MEDIUM",
    ),
    "policy_reference_missing": (
        "Review policy-answer signposting",
        "Several policy-related answers did not clearly direct the visitor to the current "
        "official policy, terms or booking details. Review the short-answer guidance.",
        "MEDIUM",
    ),
    "spoken_answer_too_long": (
        "Review spoken-answer length",
        "Several spoken answers exceeded the guide's concise-response heuristic. Review "
        "whether the answer can lead with the direct point and use fewer sentences.",
        "LOW",
    ),
    "business_model_mismatch": (
        "Review marketplace versus SaaS routing",
        "Several conversations showed a possible mismatch between a tradie/service-business "
        "question and driving-instructor marketplace language, or the reverse. Review the "
        "business-model identification and separation guidance.",
        "HIGH",
    ),
    "question_without_answer": (
        "Review unanswered visitor questions",
        "Several committed user questions had no subsequent assistant answer in the saved "
        "conversation. Check session interruptions, turn completion and assistant availability.",
        "HIGH",
    ),
}


def analyse_messages(messages: list[dict]) -> list[str]:
    """Return conservative review signals, grouped by issue type and question theme."""
    flags: set[str] = set()
    pending_user: str | None = None

    for message in messages:
        role = message.get("role")
        text = str(message.get("content") or "")
        if role == "user":
            if pending_user:
                flags.add(f"question_without_answer:{topic_for_question(pending_user)}")
            pending_user = text
            continue

        if role != "assistant" or pending_user is None:
            continue

        topic = topic_for_question(pending_user)
        if UNCERTAINTY_RE.search(text):
            flags.add(f"possible_knowledge_gap:{topic}")
        if POLICY_RE.search(pending_user) and not POLICY_REFERENCE_RE.search(text):
            flags.add(f"policy_reference_missing:{topic}")
        sentence_count = len(re.findall(r"[.!?]+", text))
        if len(text) > 650 or sentence_count > 5:
            flags.add(f"spoken_answer_too_long:{topic}")
        if TRADIE_RE.search(pending_user) and INSTRUCTOR_RE.search(text):
            flags.add("business_model_mismatch:business_model")
        elif INSTRUCTOR_RE.search(pending_user) and TRADIE_RE.search(text):
            flags.add("business_model_mismatch:business_model")
        pending_user = None

    if pending_user:
        flags.add(f"question_without_answer:{topic_for_question(pending_user)}")
    return sorted(flags)


def evaluate_pending_sessions(store: QualityStore) -> int:
    run_id = uuid4().hex
    started = utc_now()
    with store.connection() as conn:
        conn.execute(
            """
            INSERT INTO evaluation_runs(id, started_at, status)
            VALUES (?, ?, 'RUNNING')
            """,
            (run_id, started),
        )

    evaluated = 0
    try:
        for session in store.pending_sessions():
            messages = store.messages_for_session(session["id"])
            flags = analyse_messages(messages)
            store.save_evaluation(session["id"], flags, RUBRIC_VERSION)
            evaluated += 1

        with store.connection() as conn:
            conn.execute(
                """
                UPDATE evaluation_runs
                SET completed_at = ?, sessions_evaluated = ?, status = 'COMPLETED'
                WHERE id = ?
                """,
                (utc_now(), evaluated, run_id),
            )
    except Exception:
        with store.connection() as conn:
            conn.execute(
                """
                UPDATE evaluation_runs SET completed_at = ?, status = 'FAILED'
                WHERE id = ?
                """,
                (utc_now(), run_id),
            )
        raise
    return evaluated


def generate_recurring_proposals(
    store: QualityStore,
    min_sessions: int = 3,
    period_days: int = 30,
) -> int:
    since = (datetime.now(timezone.utc) - timedelta(days=max(1, period_days))).isoformat(
        timespec="seconds"
    )
    evaluations = store.recent_evaluations(since)
    evidence: dict[str, dict] = defaultdict(lambda: {"sessions": set(), "times": []})

    for evaluation in evaluations:
        try:
            flags = json.loads(evaluation["flags_json"])
        except (TypeError, json.JSONDecodeError):
            continue
        for flag in flags:
            evidence[flag]["sessions"].add(evaluation["session_id"])
            evidence[flag]["times"].append(evaluation["evaluated_at"])

    updated = 0
    for issue_key, details in evidence.items():
        category, separator, topic = issue_key.partition(":")
        if not separator:
            topic = "general"
        count = len(details["sessions"])
        if count < max(2, min_sessions) or category not in PROPOSAL_TEMPLATES:
            continue
        base_title, guidance, priority = PROPOSAL_TEMPLATES[category]
        topic_label = topic.replace("_", " ")
        title = f"{base_title}: {topic_label.title()}"
        summary = (
            f"{count} distinct opted-in sessions raised this signal about {topic_label} "
            f"in the last {period_days} days. This is a review signal, not proof that an "
            f"answer was incorrect. {guidance}"
        )
        if store.upsert_proposal(
            proposal_key=issue_key,
            category=category,
            title=title,
            summary=summary,
            priority=priority,
            evidence_sessions=count,
            first_observed_at=min(details["times"]),
            last_observed_at=max(details["times"]),
        ):
            updated += 1
    return updated


def main() -> None:
    parser = argparse.ArgumentParser(description="Inspect or run DriveBook guide quality evaluation.")
    parser.add_argument(
        "command", choices=("report", "evaluate", "propose", "backup"), nargs="?", default="report"
    )
    parser.add_argument(
        "--db",
        default=os.getenv("QUALITY_DB_PATH", "/data/drivebook-ai-quality.sqlite3"),
    )
    parser.add_argument("--to", help="Destination path for a consistent SQLite backup")
    args = parser.parse_args()
    store = QualityStore(args.db)

    if args.command == "backup":
        if not args.to:
            parser.error("backup requires --to DESTINATION")
        print(json.dumps({"backup_path": store.backup_to(args.to)}))
    elif args.command == "evaluate":
        print(json.dumps({"sessions_evaluated": evaluate_pending_sessions(store)}))
    elif args.command == "propose":
        count = generate_recurring_proposals(
            store,
            min_sessions=int(os.getenv("QUALITY_MIN_SESSIONS_PER_PROPOSAL", "3")),
        )
        print(json.dumps({"proposals_created_or_updated": count}))
    else:
        print(json.dumps(store.list_proposals(), indent=2))


if __name__ == "__main__":
    main()
