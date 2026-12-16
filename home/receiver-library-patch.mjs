// yt-cast-receiver 2.1.0: stop the old RPC before clearing its shared bind
// parameters, and propagate failed refreshes instead of marking them running.
// Exact matches intentionally make an upstream update fail at image build time.
export function patchReceiverLibrary(source) {
 const replacements=[
  // A failed token refresh leaves the send queue switched off, so a restarted
  // session would receive commands and never answer. A fresh begin resets it.
  ["        if (!isRefreshing) {\n            __classPrivateFieldSet(this, _Session_status, STATUSES.STARTING, \"f\");\n        }",
   "        if (!isRefreshing) {\n            __classPrivateFieldSet(this, _Session_status, STATUSES.STARTING, \"f\");\n            __classPrivateFieldGet(this, _Session_taskQueue, \"f\").clear();\n            __classPrivateFieldGet(this, _Session_taskQueue, \"f\").setAutoStart(true);\n        }"],
  ["            // Refreshing happens internally, so we need to emit the error instead of\n            // Throwing it (i.e. don't pass it to `end()`).\n            if (isRefreshing) {\n                this.end(error).catch((error) => __classPrivateFieldGet(this, _Session_logger, \"f\").error('[yt-cast-receiver] Caught error ending session:', error));\n                ;\n            }",
   "            if (isRefreshing) {\n                this.end(error).catch((error) => __classPrivateFieldGet(this, _Session_logger, \"f\").error('[yt-cast-receiver] Caught error ending session:', error));\n                throw error;\n            }"],
  ["    const oldRPC = __classPrivateFieldGet(this, _Session_rpcConnection, \"f\");\n    __classPrivateFieldGet(this, _Session_taskQueue, \"f\").setAutoStart(false);",
   "    const oldRPC = __classPrivateFieldGet(this, _Session_rpcConnection, \"f\");\n    oldRPC.removeAllListeners();\n    oldRPC.close();\n    __classPrivateFieldGet(this, _Session_taskQueue, \"f\").setAutoStart(false);"],
  ["    finally {\n        __classPrivateFieldGet(this, _Session_logger, \"f\").debug(`[yt-cast-receiver] (${__classPrivateFieldGet(this, _Session_client, \"f\").name}) Closing old RPC connection...`);\n        oldRPC.removeAllListeners();\n        oldRPC.close();\n    }\n    if (pairingCodeRequestServiceStatus === STATUSES.RUNNING) {",
   "    if (pairingCodeRequestServiceStatus === STATUSES.RUNNING) {"],
  ["        __classPrivateFieldSet(this, _Session_status, STATUSES.STOPPING, \"f\");\n        try {\n            __classPrivateFieldGet(this, _Session_pairingCodeRequestService, \"f\").stop();",
   "        const shouldNotify = !error && __classPrivateFieldGet(this, _Session_status, \"f\") === STATUSES.RUNNING;\n        __classPrivateFieldSet(this, _Session_status, STATUSES.STOPPING, \"f\");\n        try {\n            __classPrivateFieldGet(this, _Session_pairingCodeRequestService, \"f\").stop();"],
  ["            try {\n                await this.sendMessage(new Message.LoungeScreenDisconnected());\n                __classPrivateFieldGet(this, _Session_taskQueue, \"f\").start() // In case stopped elsewhere (e.g. `#refreshLoungeToken()`)\n                    .catch((error) => __classPrivateFieldGet(this, _Session_logger, \"f\").error('[yt-cast-receiver] Caught error starting task queue:', error));\n            }\n            catch (_error) {\n                // `sendMessage()` should work when status is 'running'.\n                // But otherwise there is no guarantee that current state is valid to allow\n                // Message to be sent successfully.\n            }",
   "            if (shouldNotify) {\n                try {\n                    await this.sendMessage(new Message.LoungeScreenDisconnected());\n                    __classPrivateFieldGet(this, _Session_taskQueue, \"f\").start().catch((error) => __classPrivateFieldGet(this, _Session_logger, \"f\").error('[yt-cast-receiver] Caught error starting task queue:', error));\n                } catch (_error) { /* Network may already be unavailable. */ }\n            }"],
 ];
 for(const [before,after] of replacements){
  if(source.split(before).length!==2)throw Error('Unsupported yt-cast-receiver session code; refusing to build');
  source=source.replace(before,after);
 }
 return source;
}

// Trace only message names and the active-session decision, never payloads.
// The batch line shows what arrived together: a batch is handled one by one.
export function patchReceiverCommands(source) {
 const replacements=[
  ['    const isSessionActive = session === __classPrivateFieldGet(this, _YouTubeApp_activeSession, "f");\n    const client = session.client;',
   '    const isSessionActive = session === __classPrivateFieldGet(this, _YouTubeApp_activeSession, "f");\n    console.log(`receiver-command ${name} active=${isSessionActive}`);\n    const client = session.client;'],
  ['    if (Array.isArray(message)) {\n        for (const c of message) {',
   '    if (Array.isArray(message)) {\n        console.log(`receiver-batch ${message.map((c) => c.name).join()}`);\n        for (const c of message) {'],
 ];
 for(const [before,after] of replacements){
  if(source.split(before).length!==2)throw Error('Unsupported yt-cast-receiver command code; refusing to build');
  source=source.replace(before,after);
 }
 return source;
}

// Since December 2026 YouTube refuses a screen id that has no secret. Ported by
// hand from yt-cast-receiver PR #12 (unmerged); drop it when a release has it.
const PRIVATE=name=>`__classPrivateFieldGet(this, ${name}, "f")`;
const SCREEN=PRIVATE('_Session_screen'),BIND=PRIVATE('_Session_bindParams');
const screenSecretPatches={
 'Session.js':[
  // An id stored without a secret is useless, so a new one is generated.
  [`if (storedMdxContext?.screenId) {\n                ${SCREEN}.id = storedMdxContext.screenId;`,
   `if (storedMdxContext?.screenId && storedMdxContext.screenIdSecret) {\n                ${SCREEN}.id = storedMdxContext.screenId;\n                ${SCREEN}.secret = ${BIND}.screenIdSecret = storedMdxContext.screenIdSecret;`],
  ['const url = URLS.GENERATE_SCREEN_ID;','const url = `${URLS.GENERATE_SCREEN_ID}?enable_screen_id_secret_generation=true`;'],
  ['const screenId = await response.text();',
   `const text = (await response.text()).trim();\n        const { screenId, screenIdSecret } = text.startsWith('{') ? JSON.parse(text) : { screenId: text };\n        if (!screenId) {\n            throw Error('No screen id in the response');\n        }\n        ${SCREEN}.secret = ${BIND}.screenIdSecret = screenIdSecret;`],
  [`'screen_name': ${SCREEN}.name,\n            'device_id': ${BIND}.id\n`,
   `'screen_name': ${SCREEN}.name,\n            'device_id': ${BIND}.id,\n            ...(${SCREEN}.secret ? { screenIdSecret: ${SCREEN}.secret, enforce_screen_id_secret_validation: 'true' } : {})\n`],
  [`screenId: ${SCREEN}.id\n    };`,`screenId: ${SCREEN}.id,\n        screenIdSecret: ${SCREEN}.secret\n    };`],
 ],
 'BindParams.js':[
  ['            t: this.t\n        };',
   "            t: this.t,\n            ...(this.screenIdSecret ? { screenIdSecret: this.screenIdSecret, enforce_screen_id_secret_validation: 'true' } : {})\n        };"],
 ],
 'PairingCodeRequestService.js':[
  [`'device_id': ${PRIVATE('_PairingCodeRequestService_bindParams')}.id\n`,
   `'device_id': ${PRIVATE('_PairingCodeRequestService_bindParams')}.id,\n        ...(${PRIVATE('_PairingCodeRequestService_screen')}.secret ? { screenIdSecret: ${PRIVATE('_PairingCodeRequestService_screen')}.secret, screenId: ${PRIVATE('_PairingCodeRequestService_screen')}.id, enforce_screen_id_secret_validation: 'true' } : {})\n`],
 ],
};

export function patchReceiverScreenSecret(file,source){
 for(const [before,after] of screenSecretPatches[file]){
  if(source.split(before).length!==2)throw Error(`Unsupported yt-cast-receiver ${file}; refusing to build`);
  source=source.replace(before,()=>after);
 }
 return source;
}
