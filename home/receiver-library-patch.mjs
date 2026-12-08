// yt-cast-receiver 2.1.0: stop the old RPC before clearing its shared bind
// parameters, and propagate failed refreshes instead of marking them running.
// Exact matches intentionally make an upstream update fail at image build time.
export function patchReceiverLibrary(source) {
 const replacements=[
  ["            // Refreshing happens internally, so we need to emit the error instead of\n            // Throwing it (i.e. don't pass it to `end()`).\n            if (isRefreshing) {\n                this.end(error).catch((error) => __classPrivateFieldGet(this, _Session_logger, \"f\").error('[yt-cast-receiver] Caught error ending session:', error));\n                ;\n            }",
   "            if (isRefreshing) {\n                this.end(error).catch((error) => __classPrivateFieldGet(this, _Session_logger, \"f\").error('[yt-cast-receiver] Caught error ending session:', error));\n                throw error;\n            }"],
  ["    const oldRPC = __classPrivateFieldGet(this, _Session_rpcConnection, \"f\");\n    __classPrivateFieldGet(this, _Session_taskQueue, \"f\").setAutoStart(false);",
   "    const oldRPC = __classPrivateFieldGet(this, _Session_rpcConnection, \"f\");\n    oldRPC.removeAllListeners();\n    oldRPC.close();\n    __classPrivateFieldGet(this, _Session_taskQueue, \"f\").setAutoStart(false);"],
  ["    finally {\n        __classPrivateFieldGet(this, _Session_logger, \"f\").debug(`[yt-cast-receiver] (${__classPrivateFieldGet(this, _Session_client, \"f\").name}) Closing old RPC connection...`);\n        oldRPC.removeAllListeners();\n        oldRPC.close();\n    }\n    if (pairingCodeRequestServiceStatus === STATUSES.RUNNING) {",
   "    if (pairingCodeRequestServiceStatus === STATUSES.RUNNING) {"],
 ];
 for(const [before,after] of replacements){
  if(source.split(before).length!==2)throw Error('Unsupported yt-cast-receiver session code; refusing to build');
  source=source.replace(before,after);
 }
 return source;
}
