# Plainform editor + file server.
#   docker build -t plainform-editor .
#   docker run -p 8080:8080 -v /path/to/forms:/data plainform-editor

# --- build the single-file editor page ---------------------------------------
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY examples ./examples
COPY scripts ./scripts
RUN node scripts/build.js

# --- run: no dependencies, only Node itself ------------------------------------
FROM node:22-alpine
ENV NODE_ENV=production \
    PLAINFORM_ROOT=/data \
    PLAINFORM_HTML=/app/plainform-editor.html \
    PORT=8080
WORKDIR /app
COPY package.json ./
COPY server/server.js ./server.js
COPY --from=build /app/dist/plainform-editor.html ./plainform-editor.html
# Runs as the unprivileged "node" user (uid 1000) unless you set `user:` in compose.
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
CMD ["node", "server.js"]
