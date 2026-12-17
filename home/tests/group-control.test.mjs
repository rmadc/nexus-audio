// Runs the real HOME with fake speakers and checks what the speakers are told.
// A speaker that is off, or that fails a command, is a normal case: the others
// keep playing and HOME keeps trying to stop the one that missed a stop.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startHome,startClock,startSpeaker,deadSpeakerUrl} from './home-rig.mjs';

const song='abcdefghijk';
const sleep=ms=>new Promise(done=>setTimeout(done,ms));

async function rig(t){
  const clock=await startClock(),home=await startHome({clockPort:clock.port}),speakers=[];
  t.after(async()=>{await home.stop();clock.stop();await Promise.all(speakers.map(s=>s.stop()));});
  const call=async(method,path,body)=>{
    const reply=await fetch(home.base+path,{method,signal:AbortSignal.timeout(5000),headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    return reply.json();
  };
  const waitFor=async(what,check,ms=15000)=>{
    const until=Date.now()+ms;
    for(;;){
      const value=await check();
      if(value)return value;
      if(Date.now()>until)throw Error(`timed out waiting for ${what}\n${home.output().slice(-800)}`);
      await sleep(100);
    }
  };
  const speaker=async id=>{const s=await startSpeaker();s.id=id;speakers.push(s);return s;};
  const select=(list,selected)=>call('PUT','/api/clients',{clients:list.map(s=>({id:s.id,url:s.url,selected:selected.includes(s.id),delayMs:0,volumeScale:100,muted:false,balance:50}))});
  const state=()=>call('GET','/api/state');
  let sequence=0;
  // What a playing speaker tells HOME. The epoch is the one HOME put in its start.
  const report=(id,epoch,event='playing')=>call('POST','/api/observation',{clientId:id,videoId:song,epoch,sequence:++sequence,event,position:1,duration:200});
  const startOf=async s=>(await waitFor(`${s.id} to be told to start`,()=>s.commands.find(c=>c.action==='startAt'))).args;
  const playing=async s=>{const epoch=(await startOf(s)).epoch;await report(s.id,epoch);return epoch;};
  const play=()=>call('POST','/api/store/play',{videoId:song});
  return {home,call,waitFor,speaker,select,state,report,startOf,playing,play};
}

test('a speaker that is off does not stop the others from playing',async t=>{
  const r=await rig(t),a=await r.speaker('A'),b={id:'B',url:await deadSpeakerUrl()};
  await r.select([a,b],['A','B']);
  await r.play();
  await r.playing(a);
  const state=await r.waitFor('playback to run',async()=>{const s=await r.state();return !s.playback.starting&&!s.playback.paused&&s;});
  assert.deepEqual(a.actions().filter(x=>['prepare','volume','startAt'].includes(x)),['prepare','volume','startAt']);
  assert.ok(state.groupHealth.failures.some(x=>x.startsWith('B ')),JSON.stringify(state.groupHealth));
});

test('when every speaker is off the playback fails and stops waiting',async t=>{
  const r=await rig(t),a={id:'A',url:await deadSpeakerUrl()},b={id:'B',url:await deadSpeakerUrl()};
  await r.select([a,b],['A','B']);
  await r.play();
  const state=await r.waitFor('the failure',async()=>{const s=await r.state();return s.groupHealth.phase==='failed'&&s;});
  assert.equal(state.playback.paused,true);
  assert.equal(state.groupHealth.ok,false);
});

test('a speaker whose start fails is told to stop, and the other keeps playing',async t=>{
  const r=await rig(t),a=await r.speaker('A'),b=await r.speaker('B');
  b.fail.set('startAt',Infinity);
  await r.select([a,b],['A','B']);
  await r.play();
  await r.playing(a);
  await r.waitFor('B to be told to stop',()=>b.actions().includes('stop'));
  const state=await r.state();
  assert.equal(state.playback.paused,false);
  assert.ok(state.groupHealth.failures.some(x=>x.startsWith('B ')),JSON.stringify(state.groupHealth));
});

test('a pause that one speaker misses is followed by stops until it answers',async t=>{
  const r=await rig(t),a=await r.speaker('A'),b=await r.speaker('B');
  await r.select([a,b],['A','B']);
  await r.play();
  const epoch=await r.playing(a);
  await r.report('B',epoch);
  await r.waitFor('playback to run',async()=>!(await r.state()).playback.starting);
  b.fail.set('pause',1);
  b.fail.set('stop',1);
  await r.call('PUT','/api/playback',{paused:true});
  await r.waitFor('A to be paused',()=>a.actions().includes('pause'));
  // The first stop fails; HOME tries again after a few seconds.
  await r.waitFor('a second stop to B',()=>b.actions().filter(x=>x==='stop').length>=2,20000);
  // A speaker that paused is not checked for stops here: the YouTube receiver, which
  // may or may not reach YouTube from where the test runs, stops all speakers when it restarts.
  assert.ok(a.actions().includes('pause'));
});

test('a speaker selected while a song plays joins at the same start time',async t=>{
  const r=await rig(t),a=await r.speaker('A'),c=await r.speaker('C');
  await r.select([a,c],['A']);
  await r.play();
  const epoch=await r.playing(a);
  await r.waitFor('playback to run',async()=>!(await r.state()).playback.starting);
  await r.report('A',epoch,'timeupdate');
  await r.select([a,c],['A','C']);
  const joined=await r.startOf(c);
  const first=await r.startOf(a);
  assert.deepEqual(c.actions().slice(0,3),['prepare','volume','startAt']);
  assert.equal(joined.epoch,first.epoch);
  assert.equal(joined.at,first.at);
  assert.equal(joined.startHomeNs,first.startHomeNs);
});
