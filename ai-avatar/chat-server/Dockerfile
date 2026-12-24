FROM python:3.12-slim

WORKDIR /app
COPY chat-server/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY chat-server/app.py chat-server/chat_store.py chat-server/chat_app_helpers.py ./
COPY agent/guide_core.py agent/guide_runtime.py agent/quality_store.py ./
COPY knowledge/ /knowledge/
RUN CHAT_DB_PATH=/tmp/guide-chat.sqlite3 QUALITY_DB_PATH=/tmp/guide-quality.sqlite3 python -c "import app; import guide_runtime"

ENV KNOWLEDGE_DIR=/knowledge
EXPOSE 8082

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8082"]
