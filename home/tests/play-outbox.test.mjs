import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {createPlayOutbox} from '../play-outbox.mjs';
test('completed events survive an outage and are retried after restart',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'nexus-outbox-'));
 const event={eventId:'b61a3905-8e59-4a63-a50c-37e8df42473c',videoId:'abcdefghijk',playedAt:'2026-01-01T00:00:00.000Z',listenedSeconds:90};
 let box;
 try{
  box=await createPlayOutbox({dir,url:'http://store/plays',post:async()=>{throw Error('offline');}});
  await box.add(event);await box.flush();box.close();
  assert.equal(JSON.parse(await readFile(path.join(dir,'play-outbox.json'),'utf8')).length,1);
  const received=[];
  box=await createPlayOutbox({dir,url:'http://store/plays',post:async(_url,req)=>{received.push(JSON.parse(req.body));return {ok:true};}});
  await box.flush();assert.deepEqual(received,[event]);assert.deepEqual(JSON.parse(await readFile(path.join(dir,'play-outbox.json'),'utf8')),[]);
 }finally{box?.close();await rm(dir,{recursive:true,force:true});}
});
