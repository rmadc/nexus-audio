FROM node:24-bookworm-slim
WORKDIR /app
COPY *.mjs ./
RUN mkdir /data && chown node:node /data
USER node
ENV STORE_DATA_DIR=/data
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --start-interval=2s CMD ["node", "-e", "fetch('http://127.0.0.1:32130/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.mjs"]
