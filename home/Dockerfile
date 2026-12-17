# Builds HOME from source. Node 24 matches the version the lab setup used.
FROM node:24-bookworm-slim
ENV NODE_ENV=production HOME_DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY *.mjs version.jso[n] ./
COPY build ./build
COPY api ./api
RUN node --input-type=module -e "import {readFile,writeFile} from 'node:fs/promises';import {patchReceiverLibrary} from './build/receiver-library-patch.mjs';const p='node_modules/yt-cast-receiver/dist/lib/app/Session.js';await writeFile(p,patchReceiverLibrary(await readFile(p,'utf8')))"
RUN node --input-type=module -e "import {readFile,writeFile} from 'node:fs/promises';import {patchReceiverCommands} from './build/receiver-library-patch.mjs';const p='node_modules/yt-cast-receiver/dist/lib/app/YouTubeApp.js';await writeFile(p,patchReceiverCommands(await readFile(p,'utf8')))"
RUN node --input-type=module -e "import {readFile,writeFile} from 'node:fs/promises';import {patchReceiverScreenSecret} from './build/receiver-library-patch.mjs';for(const f of ['Session.js','BindParams.js','PairingCodeRequestService.js']){const p='node_modules/yt-cast-receiver/dist/lib/app/'+f;await writeFile(p,patchReceiverScreenSecret(f,await readFile(p,'utf8')))}"
COPY ui ./ui
# A new volume copies this folder's owner, so HOME can write to it.
RUN mkdir /data && chown node:node /data
USER node
# Unhealthy when HOME does not answer or reports a pairing or receiver error.
# The pairing code in the reply is read but never printed.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.HOME_PORT||32127}/api/state`,{signal:AbortSignal.timeout(4000)}).then(r=>r.json()).then(s=>process.exit(s.pairingCode&&!s.error?0:1),()=>process.exit(1))"]
CMD ["node", "server.mjs"]
