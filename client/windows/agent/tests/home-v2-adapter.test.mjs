import test from 'node:test';import assert from 'node:assert/strict';import {Adapter,parseRendererTelemetry} from '../home-v2-adapter.mjs';
test('passes a start position to the agent and requires the same one at start',async()=>{const sent=[];const a=new Adapter({commandRunner:()=>{}});a.agentAccept=async(action,args)=>{sent.push([action,args]);};Object.defineProperty(a,'status',{get:()=>({phase:'READY'})});Object.defineProperty(a,'readyState',{get:()=>({homeNs:1n,writtenAtMs:Date.now()})});await a.command('prepare',{videoId:'abcdefghijk',epoch:2,position:93.5});assert.equal(sent[0][1].positionMs,93500);await assert.rejects(a.command('startAt',{epoch:2,at:Date.now()+3000,position:0}),/differs/);await assert.rejects(a.command('prepare',{videoId:'abcdefghijk',epoch:3,position:-1}),/Invalid start position/);await assert.rejects(a.command('pause',{}),/not implemented/);});
test('rejects stale and nonexistent start',async()=>{const a=new Adapter({commandRunner:()=>{}});await assert.rejects(a.command('startAt',{epoch:1,at:Date.now()+3000}),/Not READY/);});
test('validates volume and stages gain when idle',async()=>{const a=new Adapter({commandRunner:()=>{}});assert.equal((await a.command('volume',{volume:{level:50,muted:false}})).applied,'next-prepare');assert.equal((await a.command('volume',{volume:{level:0,muted:true}})).gain,0);});

test('parse renderer telemetry but never mistake START ack for audio',()=>{
 assert.equal(parseRendererTelemetry('STOPPED CLEANLY'),null);
 const sample='TELEMETRY clockReady=1 streamSamples=960000 streamDone=1 songCursorFrames=480000.25 songStarted=1 ytExit=0 ffExit=0';
 const state=parseRendererTelemetry(sample);assert.equal(state.started,true);assert.ok(Math.abs(state.position-10.0000052)<0.001);assert.equal(state.duration,20);
 assert.equal(parseRendererTelemetry(sample.replace('songStarted=1','songStarted=0')).started,false);
});
test('only confirmed native audio produces HOME observation with monotonically increasing sequence',async()=>{
 let sent=[];const a=new Adapter({observationUrl:'http://test/api/observation',deviceId:'INTEL',post:async(u,req)=>{sent.push(JSON.parse(req.body));return {ok:true,json:async()=>({ok:true})}}});
 a.current={...a.current,videoId:'DpNa6b61daw',epoch:4,phase:'PLAYING'};
 Object.defineProperty(a,'rendererTelemetry',{get:()=>({started:true,position:3.25,duration:100,clockReady:true})});
 await a.pollObservation();await a.pollObservation();
 assert.deepEqual(sent.map(x=>x.event),['playing','timeupdate']);assert.equal(sent[0].sequence+1,sent[1].sequence);
 assert.equal(sent[0].position,3.25);assert.equal(sent[0].epoch,4);assert.ok(!('sampledAt' in sent[0]));
 a.current.phase='IDLE';assert.equal(await a.pollObservation(),null);
});

test('capabilities declare only implemented native commands and separate fixed delay',()=>{
 const a=new Adapter({commandRunner:()=>{}});const c=a.capabilities;
 assert.equal(c.family,'native-audio');assert.equal(c.commands.startAt,true);
 for(const action of ['pause','resume','seek','play'])assert.equal(c.commands[action],false);
 assert.equal(c.synchronization.strategy,'client-managed');
 assert.equal(c.synchronization.fixedDelayManagedByHome,true);
 assert.equal(c.observations.enabledByDefault,false);
});
test('read-only preflight reports missing files and never pretends integration is ready',()=>{
 const a=new Adapter({lab:'/nonexistent-nexus-preflight-path'});
 const p=a.preflight;assert.equal(p.readyForIntegration,false);
 assert.equal(p.items.nativePlayer.ok,false);
 assert.equal(p.productionUnaffected,true);
});
