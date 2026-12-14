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
