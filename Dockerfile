# Pyrolysis ERP: the FastAPI backend (backend_py) also serves the React frontend (web/dist).

# 1. Build the web frontend.
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# 2. API + static files.
FROM python:3.12-slim
WORKDIR /srv
COPY requirements.txt ./requirements.txt
COPY backend_py/requirements.txt ./backend_py/requirements.txt
RUN pip install --no-cache-dir -r backend_py/requirements.txt
COPY backend_py/app/ ./backend_py/app/
COPY --from=web /web/dist/ ./web/dist/
WORKDIR /srv/backend_py
EXPOSE 5000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "5000", "--no-server-header"]
