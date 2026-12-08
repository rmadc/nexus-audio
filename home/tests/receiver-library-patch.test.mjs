import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {patchReceiverLibrary} from '../receiver-library-patch.mjs';

test('rejects unknown library source',()=>{
 assert.throws(()=>patchReceiverLibrary('unexpected dependency version'),/refusing to build/);
});

test('patches the real library refresh failure and connection order',async(t)=>{
 let path=process.env.NEXUS_RECEIVER_SOURCE;
 if(!path){try{path=new URL('./lib/app/Session.js',import.meta.resolve('yt-cast-receiver'));}catch{t.skip('pinned dependency is not installed');return;}}
 const original=await readFile(path,'utf8'),patched=patchReceiverLibrary(original);
 const refresh=patched.slice(patched.indexOf('_Session_refreshLoungeToken = async function'));
 assert.ok(refresh.indexOf('oldRPC.removeAllListeners()')<refresh.indexOf('_Session_bindParams, "f").reset()'));
 assert.ok(refresh.indexOf('oldRPC.close()')<refresh.indexOf('_Session_bindParams, "f").reset()'));
 const start=patched.indexOf('            if (isRefreshing) {',patched.indexOf('        if (error) {'));
 const end=patched.indexOf('\n            else {',start);
 const branch=patched.slice(start,end);
 assert.match(branch,/this\.end\(error\)/);
 assert.match(branch,/throw error/);
 const run=new Function('error','isRefreshing','__classPrivateFieldGet','_Session_logger',
  `return (async function(){${branch};return 'running';}).call(this);`);
 const failure=Error('network unavailable');let ended;
 const session={end(error){ended=error;return Promise.resolve();}};
 await assert.rejects(run.call(session,failure,true,()=>({error(){}}),{}),error=>error===failure);
 assert.equal(ended,failure);
 assert.throws(()=>patchReceiverLibrary(patched),/refusing to build/);
});
