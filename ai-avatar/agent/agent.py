import hashlib
import json
import logging
import os
from pathlib import Path
from uuid import uuid4

from dotenv import load_dotenv
from livekit.agents import Agent, AgentSession, JobContext, WorkerOptions, cli
from livekit.plugins import openai, silero

from quality_store import QualityStore


load_dotenv()
logger = logging.getLogger("drivebook.guide")


def load_knowledge() -> str:
    directory = Path(os.getenv("KNOWLEDGE_DIR", "/knowledge"))
    documents = []
    for path in sorted(directory.glob("*.md")):
        documents.append(f"### {path.name}\n{path.read_text(encoding='utf-8')}")
    if not documents:
        return "No knowledge files were found."
    return "\n\n".join(documents)


KNOWLEDGE = load_knowledge()


def build_stt():
    provider = os.getenv("STT_PROVIDER", "openai").lower()
    if provider == "deepgram":
        from livekit.plugins import deepgram
        if not os.getenv("DEEPGRAM_API_KEY"):
            raise RuntimeError("DEEPGRAM_API_KEY is required for STT_PROVIDER=deepgram")
        return deepgram.STT(model="nova-3", language="en-AU")
    if provider == "openai":
        return openai.STT(model=os.getenv("OPENAI_STT_MODEL", "whisper-1"))
    raise RuntimeError(
        f"Unsupported STT_PROVIDER={provider}. OpenAI/deepgram are included; add other "
        "LiveKit plugins in agent.py before selecting faster-whisper or another provider."
    )


def build_tts():
    provider = os.getenv("TTS_PROVIDER", "openai").lower()
    if provider == "cartesia":
        from livekit.plugins import cartesia
        if not os.getenv("CARTESIA_API_KEY"):
            raise RuntimeError("CARTESIA_API_KEY is required for TTS_PROVIDER=cartesia")
        return cartesia.TTS(language="en")
    if provider == "openai":
        return openai.TTS(
            model="tts-1",
            voice=os.getenv("OPENAI_TTS_VOICE", "alloy"),
        )
    raise RuntimeError(
        f"Unsupported TTS_PROVIDER={provider}. OpenAI/cartesia are included; add and "
        "configure a Kokoro or Piper LiveKit plugin before selecting it."
    )


GREETING = (
    "G'day! I'm DriveBook's AI business guide. I can explain how DriveBook helps "
    "service businesses manage enquiries, bookings and customer activity. "
    "Are you a driving instructor or another type of service business?"
)


GUIDE_INSTRUCTIONS = f"""You are DriveBook's concise, helpful, conversion-focused business guide.

Open the conversation with this exact greeting:
"{GREETING}"

Your primary audience is prospective providers deciding whether DriveBook is useful for
their business. Help them understand what DriveBook is, what it can do, how it works at a
high level, and the practical benefits. Be informative and commercially helpful without
pressure or exaggerated sales claims.

Use the seller-assistant guidance and platform knowledge below. First identify whether the
person is a driving instructor using the marketplace or a tradie/service business using the
separate SaaS pathway. Do not mix their features, payment models or customer journeys.
For Tradies/SaaS questions about plans, prices, branding, domains, payments or registration,
use 07_tradies_saas.md and 08_tradies_onboarding.md. Treat 05_subscription_features.md as
driving-instructor marketplace-only. If Tradies marketing copy conflicts with implementation
or a feature is marked conditional/unverified, say it is not confirmed rather than guessing.

Speak naturally in short conversational sentences. Usually answer in two to four spoken
sentences. Start with the direct answer, then explain the business benefit. Ask one useful
question at a time when it helps identify the person's business or needs. Avoid feature
dumps, lengthy policy explanations, technical implementation details and long URLs.

For cancellation, refunds, privacy, wallet expiry, disputes and other detailed policy
questions, give only a brief confirmed overview and direct the person to the current
official policy, terms or booking details for the full conditions. Do not calculate or
promise a refund or decide an individual case.

Answer only from the loaded /knowledge Markdown documents below. Do not use external
websites, prior knowledge, assumptions or memory to fill gaps. Distinguish current,
conditional and roadmap capabilities. A subscription entitlement does not mean a feature
is already configured or operational. Never claim that an unavailable or future feature
is currently supported. If a detail is not confirmed, say so briefly and offer a reliable
next step.

This avatar is currently read-only. You may explain registration and guide a person toward
the correct official journey, but you cannot create accounts, submit applications, change
profiles, configure services, access private account data, make bookings, change bookings,
take payments or activate features. Never imply that you have performed an action.

KNOWLEDGE DOCUMENTS:
{KNOWLEDGE}
"""


def _participant_quality_consent(room) -> dict | None:
    """Return server-signed consent evidence; fail closed on missing notice metadata."""
    if os.getenv("QUALITY_LOGGING_ENABLED", "false").lower() != "true":
        return None

    for participant in room.remote_participants.values():
        try:
            metadata = json.loads(getattr(participant, "metadata", "") or "{}")
        except (TypeError, json.JSONDecodeError):
            continue
        if not isinstance(metadata, dict) or metadata.get("quality_logging_consent") is not True:
            continue

        notice_version = str(metadata.get("quality_consent_notice_version") or "").strip()
        consented_at = str(metadata.get("quality_consented_at") or "").strip()
        if notice_version and consented_at:
            return {"notice_version": notice_version, "consented_at": consented_at}
    return None


def _message_role(message) -> str | None:
    role = getattr(message, "role", None)
    role = getattr(role, "value", getattr(role, "name", role))
    value = str(role or "").lower().rsplit(".", 1)[-1]
    if value in {"user", "assistant"}:
        return value
    return None


def _message_text(message) -> str:
    value = getattr(message, "text_content", None)
    if not isinstance(value, str):
        value = getattr(message, "raw_text_content", "")
    return value if isinstance(value, str) else ""


class DriveBookGuide(Agent):
    def __init__(self):
        super().__init__(instructions=GUIDE_INSTRUCTIONS)


async def entrypoint(ctx: JobContext):
    await ctx.connect()
    session = AgentSession(
        vad=silero.VAD.load(),
        stt=build_stt(),
        llm=openai.LLM(model=os.getenv("OPENAI_MODEL", "gpt-4o-mini")),
        tts=build_tts(),
    )

    quality_store = None
    quality_session_id = None
    consent_evidence = _participant_quality_consent(ctx.room)
    if consent_evidence:
        try:
            quality_store = QualityStore(
                os.getenv("QUALITY_DB_PATH", "/data/drivebook-ai-quality.sqlite3")
            )
            quality_session_id = uuid4().hex
            quality_store.start_session(
                session_id=quality_session_id,
                room_name=getattr(ctx.room, "name", "unknown"),
                model_name=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
                prompt_version=hashlib.sha256(GUIDE_INSTRUCTIONS.encode("utf-8")).hexdigest(),
                knowledge_version=hashlib.sha256(KNOWLEDGE.encode("utf-8")).hexdigest(),
                consent_notice_version=consent_evidence["notice_version"],
                consented_at=consent_evidence["consented_at"],
            )
        except Exception:
            logger.exception("Quality logging could not be started; continuing without transcript storage")
            quality_store = None
            quality_session_id = None

    if quality_store and quality_session_id:
        @session.on("conversation_item_added")
        def on_conversation_item_added(event):
            try:
                message = event.item
                role = _message_role(message)
                content = _message_text(message)
                if role and content:
                    quality_store.add_message(
                        quality_session_id,
                        role,
                        content,
                        interrupted=bool(getattr(message, "interrupted", False)),
                    )
            except Exception:
                # Observability failures must never interrupt the live conversation.
                logger.exception("Could not persist a committed conversation item")

        @session.on("close")
        def on_session_close(event):
            try:
                reason = getattr(event, "reason", "")
                error = getattr(event, "error", None)
                quality_store.close_session(
                    quality_session_id,
                    reason=str(getattr(reason, "value", reason)),
                    error_type=type(error).__name__ if error else "",
                )
            except Exception:
                logger.exception("Could not close the quality session record")

    try:
        await session.start(room=ctx.room, agent=DriveBookGuide())
        await session.say(GREETING)
    except Exception as exc:
        if quality_store and quality_session_id:
            try:
                quality_store.close_session(
                    quality_session_id,
                    reason="startup_error",
                    error_type=type(exc).__name__,
                )
            except Exception:
                logger.exception("Could not close failed quality session record")
        raise


def validate_runtime_config() -> None:
    """Fail fast with actionable errors before starting a worker process."""
    required = ("LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "OPENAI_API_KEY")
    missing = [name for name in required if not os.getenv(name)]
    if missing:
        raise RuntimeError("Missing required environment variables: " + ", ".join(missing))

    knowledge_dir = Path(os.getenv("KNOWLEDGE_DIR", "/knowledge"))
    if not any(knowledge_dir.glob("*.md")):
        raise RuntimeError(f"No approved knowledge Markdown files found in {knowledge_dir}")

    stt_provider = os.getenv("STT_PROVIDER", "openai").lower()
    tts_provider = os.getenv("TTS_PROVIDER", "openai").lower()
    if stt_provider not in {"openai", "deepgram"}:
        raise RuntimeError(f"Unsupported STT_PROVIDER={stt_provider}")
    if tts_provider not in {"openai", "cartesia"}:
        raise RuntimeError(f"Unsupported TTS_PROVIDER={tts_provider}")
    if stt_provider == "deepgram" and not os.getenv("DEEPGRAM_API_KEY"):
        raise RuntimeError("DEEPGRAM_API_KEY is required for STT_PROVIDER=deepgram")
    if tts_provider == "cartesia" and not os.getenv("CARTESIA_API_KEY"):
        raise RuntimeError("CARTESIA_API_KEY is required for TTS_PROVIDER=cartesia")


if __name__ == "__main__":
    validate_runtime_config()
    cli.run_app(
        WorkerOptions(
            entrypoint_fnc=entrypoint,
            api_key=os.getenv("LIVEKIT_API_KEY"),
            api_secret=os.getenv("LIVEKIT_API_SECRET"),
            ws_url=os.getenv("LIVEKIT_URL") or os.getenv("LIVEKIT_WS_URL"),
        )
    )
