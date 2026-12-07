# Pyrolysis ERP: the FastAPI backend (backend_py) also serves the frontend.
FROM python:3.11-slim
WORKDIR /srv
COPY backend_py/requirements.txt ./backend_py/requirements.txt
RUN pip install --no-cache-dir -r backend_py/requirements.txt
COPY backend_py/app/ ./backend_py/app/
COPY frontend/ ./frontend/
WORKDIR /srv/backend_py
EXPOSE 5000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "5000", "--no-server-header"]
