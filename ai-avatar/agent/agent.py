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
    await session.say(GREETING)


if __name__ == "__main__":
    cli.run_app(
        WorkerOptions(
            entrypoint_fnc=entrypoint,
            api_key=os.getenv("LIVEKIT_API_KEY"),
            api_secret=os.getenv("LIVEKIT_API_SECRET"),
            ws_url=os.getenv("LIVEKIT_URL"),
        )
    )
