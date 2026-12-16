FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 ca-certificates && rm -rf /var/lib/apt/lists/*
# Same platform-independent release and SHA-256 pin as client/client-config.json.
ADD --checksum=sha256:e8665ed64d6b9172773e812f891fb707a0cb1ee8d9ef4fc1acb00cabee4c5256 https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp /usr/local/bin/yt-dlp
RUN chmod 755 /usr/local/bin/yt-dlp
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY *.mjs version.jso[n] ./
RUN mkdir /data && chown node:node /data
USER node
ENV STORE_DATA_DIR=/data
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --start-interval=2s CMD ["node", "-e", "fetch('http://127.0.0.1:32130/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.mjs"]
