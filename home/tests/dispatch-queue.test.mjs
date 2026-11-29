import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createDispatchQueue} from '../dispatch-queue.mjs';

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
