import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpeakerWait} from '../speaker-wait.mjs';

const clients=[{id:'INTEL'},{id:'THINKPAD'}];
const never=()=>new Promise(()=>{});

test('a speaker that did not answer last time is sent the command but not waited for',async()=>{
 const wait=createSpeakerWait(),sent=[];wait.answered('THINKPAD',false);
 const results=await wait.settle(clients,c=>{sent.push(c.id);return c.id==='THINKPAD'?never():Promise.resolve();});
 assert.deepEqual(sent,['INTEL','THINKPAD']);
 assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
});

test('it is waited for again once it has answered',async()=>{
 const wait=createSpeakerWait();wait.answered('THINKPAD',false);wait.answered('THINKPAD',true);
 const results=await wait.settle(clients,async()=>{});
 assert.deepEqual(results.map(r=>r.status),['fulfilled','fulfilled']);
});

test('when no speaker answered last time, HOME waits for them',async()=>{
 const wait=createSpeakerWait();for(const c of clients)wait.answered(c.id,false);
 const results=await wait.settle(clients,async()=>{});
 assert.deepEqual(results.map(r=>r.status),['fulfilled','fulfilled']);
});
