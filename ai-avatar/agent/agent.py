import asyncio
import hashlib
import json
import logging
import os
from pathlib import Path
from uuid import uuid4
from collections import deque

from dotenv import load_dotenv

load_dotenv()

from livekit.agents import Agent, AgentSession, JobContext, WorkerOptions, cli
from livekit.plugins import openai, silero

from quality_store import QualityStore
from guide_core import GUIDE_INSTRUCTIONS, GREETING, KNOWLEDGE
from guide_runtime import GuideRuntimeError, GuideRuntimeTimeout, SessionState, run_guide_turn


logger = logging.getLogger("drivebook.guide")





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
        self.guide_state = SessionState()
        self.pending_actions = deque()

    async def llm_node(self, chat_ctx, tools, model_settings):
        """Use the same structured Responses API runtime as text chat."""
        messages = []
        for item in getattr(chat_ctx, "items", []):
            role = _message_role(item)
            content = _message_text(item)
            if role and content:
                messages.append({"role": role, "content": content[:4000]})
        if not messages:
            self.pending_actions.append(None)
            yield "I didn't catch that. Could you repeat your question?"
            return
        try:
            result, self.guide_state = await run_guide_turn(
                messages[-20:],
                self.guide_state,
                model=os.getenv("GUIDE_MODEL") or os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
                api_key=os.getenv("OPENAI_API_KEY", ""),
                instructions=GUIDE_INSTRUCTIONS,
            )
            self.pending_actions.append(result.get("action"))
            yield result["reply"]
        except (GuideRuntimeError, GuideRuntimeTimeout):
            self.pending_actions.append(None)
            logger.exception("Shared public guide runtime failed for voice turn")
            yield "I couldn't complete a reliable answer just now. Please try again."


async def entrypoint(ctx: JobContext):
    await ctx.connect()
    session = AgentSession(
        vad=silero.VAD.load(),
        stt=build_stt(),
        llm=openai.responses.LLM(model=os.getenv("GUIDE_MODEL") or os.getenv("OPENAI_MODEL", "gpt-4o-mini")),
        tts=build_tts(),
    )

    guide_agent = DriveBookGuide()

    @session.output.audio.on("playback_finished")
    def on_guide_playback_finished(event):
        if not guide_agent.pending_actions:
            return
        action = guide_agent.pending_actions.popleft()
        if getattr(event, "interrupted", False) or not action:
            return

        async def publish_action():
            try:
                payload = json.dumps({
                    "type": "guide_action",
                    "action": action,
                }).encode("utf-8")
                await ctx.room.local_participant.publish_data(
                    payload,
                    reliable=True,
                    topic="guide-action",
                )
            except Exception:
                logger.exception("Could not publish the completed voice action card")

        asyncio.create_task(publish_action())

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
                model_name=os.getenv("GUIDE_MODEL") or os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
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
        await session.start(room=ctx.room, agent=guide_agent)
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
