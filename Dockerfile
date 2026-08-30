FROM node:20-bookworm-slim
WORKDIR /usr/src/app

# Install backend dependencies
COPY backend/package*.json ./backend/
WORKDIR /usr/src/app/backend
RUN npm ci --only=production

# Copy backend and frontend source
WORKDIR /usr/src/app
COPY backend/ ./backend/
COPY frontend/ ./frontend/

EXPOSE 5000

WORKDIR /usr/src/app/backend
ENV NODE_ENV=production
CMD ["node", "server.js"]
