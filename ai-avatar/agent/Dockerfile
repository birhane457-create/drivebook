FROM python:3.11-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY agent.py guide_core.py guide_runtime.py entrypoint.sh quality_store.py quality_evaluator.py quality_scheduler.py ./
RUN python -c "import agent; from livekit.plugins import openai; assert hasattr(openai, 'responses') and hasattr(openai.responses, 'LLM')"
RUN sed -i 's/\r$//' /app/entrypoint.sh && chmod +x /app/entrypoint.sh

CMD ["/app/entrypoint.sh"]
