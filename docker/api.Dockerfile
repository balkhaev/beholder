FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt && useradd --create-home --uid 10001 innkeeper
COPY --chown=innkeeper:innkeeper backend/ ./
COPY docker/start-api.sh /usr/local/bin/start-api
USER innkeeper
EXPOSE 8000
CMD ["sh", "/usr/local/bin/start-api"]
