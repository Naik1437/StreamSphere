FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY api/package.json api/package.json
COPY ui/package.json ui/package.json
RUN npm ci
COPY api api
COPY ui ui
COPY db db
