import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {patchReceiverLibrary,patchReceiverCommands,patchReceiverScreenSecret} from '../build/receiver-library-patch.mjs';

test('rejects unknown library source',()=>{
 assert.throws(()=>patchReceiverLibrary('unexpected dependency version'),/refusing to build/);
 assert.throws(()=>patchReceiverCommands('unexpected dependency version'),/refusing to build/);
});

test('command trace is limited to command name and active-session flag',async(t)=>{
 let path=process.env.NEXUS_RECEIVER_APP_SOURCE;
 if(!path){try{path=new URL('./lib/app/YouTubeApp.js',import.meta.resolve('yt-cast-receiver'));}catch{t.skip('pinned dependency is not installed');return;}}
 const patched=patchReceiverCommands(await readFile(path,'utf8'));
 assert.match(patched,/receiver-command \$\{name\} active=\$\{isSessionActive\}/);
 assert.match(patched,/'updatePlaylist'/);
 assert.throws(()=>patchReceiverCommands(patched),/refusing to build/);
});

test('patches the real library refresh failure and connection order',async(t)=>{
 let path=process.env.NEXUS_RECEIVER_SOURCE;
 if(!path){try{path=new URL('./lib/app/Session.js',import.meta.resolve('yt-cast-receiver'));}catch{t.skip('pinned dependency is not installed');return;}}
 const original=await readFile(path,'utf8'),patched=patchReceiverLibrary(original);
 const refresh=patched.slice(patched.indexOf('_Session_refreshLoungeToken = async function'));
 assert.ok(refresh.indexOf('oldRPC.removeAllListeners()')<refresh.indexOf('_Session_bindParams, "f").reset()'));
 assert.ok(refresh.indexOf('oldRPC.close()')<refresh.indexOf('_Session_bindParams, "f").reset()'));
 const stop=patched.slice(patched.indexOf('    async end(error) {'),patched.indexOf('    async restart() {'));
 assert.match(stop,/const shouldNotify = !error .*STATUSES\.RUNNING/);
 assert.match(stop,/if \(shouldNotify\) \{\s*try \{\s*await this\.sendMessage/);
 const fieldNames=['_Session_status','_Session_pairingCodeRequestService','_Session_rpcConnection','_Session_taskQueue','_Session_instances','_Session_clearDeferredMessages','_Session_bindParams','_Session_logger'];
 const fields=Object.fromEntries(fieldNames.map(name=>[name,new WeakMap()]));
 const sessionUnderTest={events:[],sendMessage(){throw Error('must not send during failed refresh');},emit(...event){this.events.push(event);}};
 const statuses={STOPPED:'stopped',STOPPING:'stopping',RUNNING:'running'};
 fields._Session_status.set(sessionUnderTest,'refreshing');
 fields._Session_pairingCodeRequestService.set(sessionUnderTest,{stop(){}});
 fields._Session_rpcConnection.set(sessionUnderTest,{removeAllListeners(){},close(){}});
 fields._Session_taskQueue.set(sessionUnderTest,{clear(){}});
 fields._Session_bindParams.set(sessionUnderTest,{reset(){}});
 const get=(self,field,kind,method)=>kind==='m'?()=>{}:field.get(self);
 const set=(self,field,value)=>field.set(self,value);
 const body=stop.slice(stop.indexOf('{')+1,stop.lastIndexOf('}'));
 const makeEnd=new Function('__classPrivateFieldGet','__classPrivateFieldSet','STATUSES','SessionError','Message',...fieldNames,`return async function(error){${body}}`);
 const endSession=makeEnd(get,set,statuses,Error,{LoungeScreenDisconnected:class{}},...fieldNames.map(name=>fields[name]));
 const networkError=Error('network unavailable');
 await endSession.call(sessionUnderTest,networkError);
 assert.equal(fields._Session_status.get(sessionUnderTest),'stopped');
 assert.deepEqual(sessionUnderTest.events,[['terminate',networkError]]);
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

test('a session started after a failed refresh sends again',async(t)=>{
 let base;
 try{base=new URL('./lib/app/',import.meta.resolve('yt-cast-receiver'));}catch{t.skip('pinned dependency is not installed');return;}
 const patched=patchReceiverLibrary(await readFile(new URL('Session.js',base),'utf8'));
 const start=patched.indexOf('        if (!isRefreshing) {',patched.indexOf('    async begin() {'));
 const reset=patched.slice(start,patched.indexOf('\n        }',start)+10);
 const files=await import('node:fs/promises'),{sep}=await import('node:path');
 const queuePath=(await files.readdir(new URL('../',base),{recursive:true})).find(name=>name.endsWith('AsyncTaskQueue.js'));
 const {default:AsyncTaskQueue}=await import(new URL(queuePath.split(sep).join('/'),new URL('../',base)));
 const queue=new AsyncTaskQueue(),sent=[];
 queue.setAutoStart(false);queue.stop(); // what a token refresh does first
 new Function('isRefreshing','STATUSES','__classPrivateFieldSet','__classPrivateFieldGet','_Session_status','_Session_taskQueue',reset)(
  false,{},()=>{},()=>queue,null,null);
 queue.push({run:async()=>sent.push('state'),cancel(){}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(sent,['state']);
});

test('adds the screen id secret to the real library, after the other patches',async(t)=>{
 let app;
 try{app=new URL('./lib/app/',import.meta.resolve('yt-cast-receiver'));}catch{t.skip('pinned dependency is not installed');return;}
 for(const file of ['Session.js','BindParams.js','PairingCodeRequestService.js']){
  let source=await readFile(new URL(file,app),'utf8');
  if(file==='Session.js')source=patchReceiverLibrary(source);
  const patched=patchReceiverScreenSecret(file,source);
  assert.match(patched,/screenIdSecret/);
  assert.throws(()=>patchReceiverScreenSecret(file,patched),/refusing to build/);
 }
});
