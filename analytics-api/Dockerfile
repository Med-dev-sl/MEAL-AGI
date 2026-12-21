FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    ANALYTICS_DB_PATH=/app/data/analytics.db \
    OLLAMA_BASE_URL=http://host.docker.internal:11434

WORKDIR /app

RUN useradd --create-home --uid 10001 analytics

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY run.py ./

RUN mkdir -p /app/data && chown -R analytics:analytics /app
USER analytics

EXPOSE 8100

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8100/health', timeout=3)"

CMD ["python", "run.py"]
