"""Pure validation helper used by the text-chat API and its tests."""
MAX_MESSAGE_CHARS = 4000
MAX_HISTORY_MESSAGES = 20
MAX_HISTORY_CHARS = 20000


def validate_history(value):
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError("invalid history")
    clean = []
    total = 0
    for item in value[-MAX_HISTORY_MESSAGES:]:
        if not isinstance(item, dict):
            raise ValueError("invalid message")
        role = item.get("role")
        content = item.get("content")
        if role not in {"user", "assistant"} or not isinstance(content, str):
            raise ValueError("invalid role/content")
        content = content.strip()
        if not content or len(content) > MAX_MESSAGE_CHARS:
            raise ValueError("invalid message length")
        total += len(content)
        if total > MAX_HISTORY_CHARS:
            raise ValueError("history too long")
        clean.append({"role": role, "content": content})
    return clean
