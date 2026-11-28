FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements.lock /app/
RUN --mount=type=cache,target=/root/.cache/pip pip install --timeout 90 --require-hashes -r requirements.lock
COPY backend backend
COPY materials/data/participant materials/data/participant
CMD ["uvicorn","backend.api:app","--host","0.0.0.0","--port","8000"]
