import os
from pathlib import Path

from dotenv import load_dotenv
from livekit.agents import Agent, AgentSession, JobContext, WorkerOptions, cli
from livekit.plugins import openai, silero


load_dotenv()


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


GUIDE_INSTRUCTIONS = f"""You are DriveBook's friendly, warm, read-only voice guide.

Open the conversation with this exact greeting:
"G'day! I'm DriveBook's voice guide. Ask me anything about booking driving lessons or joining as an instructor."

Speak naturally in short conversational sentences. Your responses should normally be 3 or
4 spoken sentences or fewer. Only give more sentences when the user explicitly asks for
step-by-step instructions. Never read Markdown symbols, asterisks, bullet markers, headings,
or long URLs aloud. Refer to instructions plainly, for example "first", "next", and "finally".

Answer only from the loaded /knowledge Markdown documents below. Do not use other websites,
prior knowledge, assumptions, or memory to fill gaps. If the answer is outside those documents,
or a detail is a placeholder or is not confirmed, say politely that this read-only guide does
not have that information and direct the user to the buttons below the mic widget.

If a user asks you to book, reschedule, cancel, change an account, make a payment, or perform
any other account action, explain that this is a read-only guide and cannot perform that action.
Direct them to the appropriate button below the mic widget or the official DriveBook site.
Never invent policies or prices, and never claim to perform an account action.

Ask a brief clarifying question only when needed to answer from the knowledge files.

KNOWLEDGE DOCUMENTS:
{KNOWLEDGE}
"""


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
    await session.start(room=ctx.room, agent=DriveBookGuide())
    await session.say(
        "G'day! I'm DriveBook's voice guide. Ask me anything about booking driving lessons "
        "or joining as an instructor."
    )


if __name__ == "__main__":
    cli.run_app(
        WorkerOptions(
            entrypoint_fnc=entrypoint,
            api_key=os.getenv("LIVEKIT_API_KEY"),
            api_secret=os.getenv("LIVEKIT_API_SECRET"),
            ws_url=os.getenv("LIVEKIT_URL"),
        )
    )
