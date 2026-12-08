import test from 'node:test';
import assert from 'node:assert/strict';
import {coalesceReceiverState} from '../receiver-state-coalescer.mjs';

const update=n=>[{name:'onStateChange',AID:null,payload:{state:1,currentTime:n}}];
function fixture(){
 const calls=[];
 class Session { sendMessage(messages){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});calls.push({messages,resolve,reject});return promise;} }
 coalesceReceiverState(Session);return {session:new Session(),calls};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('keeps only the latest periodic position while a send is pending',async()=>{
 const {session,calls}=fixture();
 const first=session.sendMessage(update(1)),second=session.sendMessage(update(2)),third=session.sendMessage(update(3));
 assert.equal(calls.length,1);assert.equal(await second,false);
 calls[0].resolve(true);assert.equal(await first,true);await tick();
 assert.equal(calls.length,2);assert.equal(calls[1].messages[0].payload.currentTime,3);
 calls[1].resolve(true);assert.equal(await third,true);
});

test('a track change replaces a waiting stale position update',async()=>{
 const {session,calls}=fixture();
 const first=session.sendMessage(update(1)),stale=session.sendMessage(update(2));
 const change=session.sendMessage([{name:'nowPlaying',AID:null,payload:{}}]);
 assert.equal(await stale,false);assert.equal(calls.length,1);
 calls[0].resolve(true);assert.equal(await first,true);await tick();
 assert.equal(calls.length,2);calls[1].resolve(true);assert.equal(await change,true);
});

test('newer position updates do not discard waiting track metadata',async()=>{
 const {session,calls}=fixture();const first=session.sendMessage(update(1));
 const track=session.sendMessage([{name:'onStateChange',AID:null,payload:{state:1}},{name:'nowPlaying',AID:null,payload:{videoId:'new'}}]);
 assert.equal(await session.sendMessage(update(2)),false);
 calls[0].resolve(true);await first;await tick();
 assert.equal(calls[1].messages[1].payload.videoId,'new');calls[1].resolve(true);assert.equal(await track,true);
});

test('a newer waiting track replaces outdated track metadata',async()=>{
 const {session,calls}=fixture();const first=session.sendMessage(update(1));
 const old=session.sendMessage([{name:'nowPlaying',AID:null,payload:{videoId:'old'}}]);
 const latest=session.sendMessage([{name:'nowPlaying',AID:null,payload:{videoId:'new'}}]);
 assert.equal(await old,false);calls[0].resolve(true);await first;await tick();
 assert.equal(calls[1].messages[0].payload.videoId,'new');calls[1].resolve(true);assert.equal(await latest,true);
});

test('failed sends reject and discard waiting positions',async()=>{
 const {session,calls}=fixture();const first=session.sendMessage(update(1)),waiting=session.sendMessage(update(2));
 calls[0].reject(Error('offline'));await assert.rejects(first,/offline/);assert.equal(await waiting,false);
});

test('explicit replies and pause states are never coalesced',async()=>{
 const {session,calls}=fixture();
 const reply=session.sendMessage([{name:'onStateChange',AID:7,payload:{state:1}}]);
 const pause=session.sendMessage([{name:'onStateChange',AID:null,payload:{state:2}}]);
 assert.equal(calls.length,2);calls[0].resolve(true);calls[1].resolve(true);await Promise.all([reply,pause]);
});

test('explicit track replies are never replaced',async()=>{
 const {session,calls}=fixture();const first=session.sendMessage(update(1));
 const reply=session.sendMessage([{name:'onStateChange',AID:7,payload:{state:1}},{name:'nowPlaying',AID:7,payload:{}}]);
 assert.equal(calls.length,2);calls[0].resolve(true);calls[1].resolve(true);await Promise.all([first,reply]);
});

test('unrelated volume messages do not discard pending track metadata',async()=>{
 const {session,calls}=fixture();const first=session.sendMessage(update(1));
 const track=session.sendMessage([{name:'nowPlaying',AID:null,payload:{videoId:'new'}}]);
 const volume=session.sendMessage([{name:'onVolumeChanged',AID:4,payload:{}}]);
 assert.equal(calls.length,2);calls[1].resolve(true);await volume;
 calls[0].resolve(true);await first;await tick();
 assert.equal(calls.length,3);assert.equal(calls[2].messages[0].payload.videoId,'new');
 calls[2].resolve(true);assert.equal(await track,true);
});
