import test from 'node:test';
import assert from 'node:assert/strict';
import {createNowPlaying} from '../now-playing.mjs';

function setup({dispatchResult=true,selected=[{id:'A'}]}={}){
  const sent=[],events=[],broke=[];
  const now=createNowPlaying({
    listening:{break:()=>broke.push(1)},
    dispatch:async(action,body)=>{sent.push([action,body]);return dispatchResult;},
    selectedClients:()=>selected,
    emit:(type,data)=>events.push([type,data]),
    clientTiming:{}});
  return {now,sent,events,broke};
}

test('position stands still while a start is pending and while paused',()=>{
  const {now}=setup();
  const p=now.playback;
  Object.assign(p,{position:10,duration:100,paused:false,starting:true,observedAt:Date.now()-5000});
  assert.equal(now.position(),10);
  Object.assign(p,{starting:false,paused:true});
  assert.equal(now.position(),10);
  Object.assign(p,{paused:false});
  assert.ok(now.position()>=14.9&&now.position()<16);
});

test('position never passes the duration',()=>{
  const {now}=setup();
  Object.assign(now.playback,{position:99,duration:100,paused:false,observedAt:Date.now()-60000});
  assert.equal(now.position(),100);
});

test('halt keeps the position, pauses and starts a new epoch',()=>{
  const {now,broke}=setup();
  const p=now.playback;
  Object.assign(p,{position:5,duration:100,paused:false,starting:true,observedAt:Date.now()});
  const epoch=p.epoch;
  now.halt();
  assert.equal(p.paused,true);assert.equal(p.starting,false);
  assert.equal(p.epoch,epoch+1);assert.equal(p.position,5);
  assert.equal(broke.length,1);
});

test('load starts a new epoch and clears what the speakers reported',()=>{
  const {now}=setup();
  now.latestSpeakerPlaying={epoch:1,videoId:'x'};now.referenceId='A';
  const epoch=now.playback.epoch;
  now.load('abc',3,12);
  assert.equal(now.playback.videoId,'abc');assert.equal(now.playback.queuePosition,3);
  assert.equal(now.playback.position,12);assert.equal(now.playback.paused,false);
  assert.equal(now.playback.epoch,epoch+1);
  assert.equal(now.latestSpeakerPlaying,null);assert.equal(now.referenceId,null);
});

test('restartAt stays 2 s short of the end',async()=>{
  const {now,sent}=setup({selected:[]});
  Object.assign(now.playback,{videoId:'abc',duration:100});
  const outcome=await now.restartAt(500);
  assert.equal(outcome,'started');
  assert.equal(sent[0][0],'play');assert.equal(sent[0][1].position,98);
});

test('a start the speakers cannot take fails, pauses and stops them',async()=>{
  const {now,sent,events}=setup({dispatchResult:false});
  now.load('abc',null,0);
  assert.equal(await now.start('abc',0,Date.now()),'failed');
  assert.equal(now.playback.paused,true);
  assert.deepEqual(sent.map(s=>s[0]),['play','stop']);
  assert.ok(events.some(e=>e[0]==='playback-failed'));
});

test('a newer command makes a pending start superseded',async()=>{
  const {now}=setup({selected:[]});
  now.load('abc',null,0);
  const pending=now.start('abc',0,Date.now());
  now.playback.epoch++;
  assert.equal(await pending,'superseded');
});

test('a speaker report confirms the start',async()=>{
  const {now}=setup();
  now.load('abc',null,0);
  const epoch=now.playback.epoch;
  const pending=now.start('abc',0,Date.now());
  await new Promise(r=>setTimeout(r,20));
  for(const w of now.speakerPlayWaiters){clearTimeout(w.timer);now.speakerPlayWaiters.delete(w);w.resolve(true);}
  assert.equal(await pending,'started');
  assert.equal(now.playback.epoch,epoch);
});

test('syncSnapshot marks a report from an old epoch as stale',()=>{
  const clientTiming={A:{last:{receivedAt:Date.now(),errorMs:1,videoId:'abc',epoch:1}}};
  const now=createNowPlaying({listening:{break(){}},dispatch:async()=>true,selectedClients:()=>[{id:'A'}],emit(){},clientTiming});
  now.load('abc',null,0);
  assert.equal(now.syncSnapshot().measurements.A.status,'stale-telemetry');
});
