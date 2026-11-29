import test from 'node:test';import assert from 'node:assert/strict';import {Adapter,parseRendererTelemetry} from '../home-v2-adapter.mjs';
test('passes a start position to the agent and requires the same one at start',async()=>{const sent=[];const a=new Adapter({commandRunner:()=>{}});a.agentAccept=async(action,args)=>{sent.push([action,args]);};Object.defineProperty(a,'status',{get:()=>({phase:'READY'})});Object.defineProperty(a,'readyState',{get:()=>({homeNs:1n,writtenAtMs:Date.now()})});await a.command('prepare',{videoId:'abcdefghijk',epoch:2,position:93.5});assert.equal(sent[0][1].positionMs,93500);await assert.rejects(a.command('startAt',{epoch:2,startHomeNs:'5',position:0}),/differs/);await assert.rejects(a.command('startAt',{epoch:2,at:5,position:93.5}),/Invalid start time/);await a.command('startAt',{epoch:2,startHomeNs:'451000000000000001',position:93.5});assert.deepEqual(sent.at(-1),['START',{homeNs:'451000000000000001',positionMs:93500}]);await assert.rejects(a.command('prepare',{videoId:'abcdefghijk',epoch:3,position:-1}),/Invalid start position/);await assert.rejects(a.command('seek',{}),/not implemented/);});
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
 assert.equal(c.commands.pause,true);for(const action of ['resume','seek','play'])assert.equal(c.commands[action],false);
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
test('prepare reuses a loaded song and ignores telemetry from an earlier start',async()=>{const sent=[];let telemetry={started:true,clockReady:true,streamDone:true,decodedSamples:48000*200,position:5,duration:200,startHomeNs:'1'};const a=new Adapter({commandRunner:()=>{},observationUrl:'http://home',post:async()=>({ok:true,json:async()=>({ok:true})})});a.agentAccept=async action=>{sent.push(action);};Object.defineProperty(a,'status',{get:()=>({phase:'PAUSED',rendererAlive:true})});Object.defineProperty(a,'readyState',{get:()=>({homeNs:1n,writtenAtMs:Date.now()})});Object.defineProperty(a,'rendererTelemetry',{get:()=>telemetry});a.current={...a.current,videoId:'abcdefghijk',epoch:1,phase:'PAUSED'};const r=await a.command('prepare',{videoId:'abcdefghijk',epoch:2,position:90});assert.equal(r.reused,true);assert.deepEqual(sent,['PAUSE']);a.current={...a.current,phase:'PLAYING',startHomeNs:'2'};assert.equal(await a.pollObservation(),null);telemetry={...telemetry,startHomeNs:'2'};assert.equal((await a.pollObservation()).payload.event,'playing');assert.equal(a.canReuse('abcdefghijk',250000),false);assert.equal(a.canReuse('zzzzzzzzzzz',0),false);});

test('writes agent commands itself, without rounding, in increasing order',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
 const lab=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-lab-'));
 try{
  const a=new Adapter({lab});const read=()=>fs.readFileSync(path.join(lab,'agent','command.json'),'utf8');
  const first=await a.invoke('START',{homeNs:'451000000000000001',positionMs:93500});const text=read();
  assert.ok(text.includes('"homeNs":451000000000000001,'));assert.ok(text.includes(`"seq":${first},`));
  assert.equal(JSON.parse(text).action,'START');assert.equal(JSON.parse(text).positionMs,93500);
  assert.ok(await a.invoke('GAIN',{gain:0.5})>first);assert.equal(JSON.parse(read()).gain,0.5);
 }finally{fs.rmSync(lab,{recursive:true,force:true});}
});

test('reports the end of a completely decoded song once, never of a failed download',async()=>{
 const events=[];const a=new Adapter({observationUrl:'http://home',post:async(u,req)=>{events.push(JSON.parse(req.body).event);return {ok:true,json:async()=>({ok:true})};}});
 a.current={...a.current,videoId:'DpNa6b61daw',epoch:4,phase:'PLAYING',startHomeNs:'7'};
 let telemetry={started:true,clockReady:true,streamDone:true,ytExit:1,ffExit:0,position:100,duration:100,startHomeNs:'7'};
 Object.defineProperty(a,'rendererTelemetry',{get:()=>telemetry});
 await a.pollObservation();await a.pollObservation();assert.deepEqual(events,['playing','timeupdate']);
 telemetry={...telemetry,ytExit:0};
 await a.pollObservation();assert.equal(await a.pollObservation(),null);assert.deepEqual(events,['playing','timeupdate','ended']);
});
