import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createDispatchQueue} from '../dispatch-queue.mjs';
import {createNativeGroup} from '../home-native-group.mjs';

test('a throwing task resolves through onError and later tasks still run in order',async()=>{
 const seen=[];
 const run=createDispatchQueue();
 const onError=e=>{seen.push('error '+e.message);return false;};
 const failed=run(async()=>{await new Promise(r=>setTimeout(r,10));throw Error('probe failed');},onError);
 const next=run(async()=>{seen.push('next');return true;},onError);
 assert.equal(await failed,false);assert.equal(await next,true);
 assert.deepEqual(seen,['error probe failed','next']);
});

test('server.mjs queues every dispatch with a group failure handler',async()=>{
 const source=await readFile(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(source,/createDispatchQueue\(/);
 assert.match(source,/return groupFailure\(action,selectedClients\(\),\[e\.message\]\);/);
 assert.doesNotMatch(source,/playbackQueue/);
});

test('cancelling a slow group start lets a queued stop run immediately',async()=>{
 const run=createDispatchQueue(),controller=new AbortController(),seen=[];let finish;
 const cap={family:'native-audio',commands:{prepare:true,startAt:true,stop:true,volume:true}};
 const group=createNativeGroup({clockNs:async()=>1n,backends:{resolve:async()=>cap,dispatch:async(_c,action)=>{
  if(action==='prepare')return new Promise(resolve=>{finish=resolve;});seen.push(action);return {ok:true};
 }}});
 const first=run(()=>group.start({clients:[{id:'A'}],videoId:'abcdefghijk',epoch:1,signal:controller.signal}),()=>false);
 await new Promise(resolve=>setImmediate(resolve));controller.abort();
 const stop=run(async()=>{seen.push('stop');return true;},()=>false);
 assert.equal(await first,false);assert.equal(await stop,true);assert.deepEqual(seen,['stop']);
 finish({ok:true,ready:true});await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(seen,['stop']);
});
