import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {Adapter} from '../home-v2-adapter.mjs';
import {RendererProcess} from '../renderer-process.mjs';

// A renderer that answers on its pipes like the real one.
function fakeChild({silent=[],ready=true}={}){
 const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.commands=[];
 child.say=message=>child.stdout.write(`${JSON.stringify(message)}\n`);
 child.end=code=>{child.stdout.end();queueMicrotask(()=>child.emit('exit',code,null));};
 child.kill=()=>{child.killed=true;child.end(1);};
 let text='';child.stdin.on('data',chunk=>{text+=chunk;let at;while((at=text.indexOf('\n'))>=0){const command=JSON.parse(text.slice(0,at));text=text.slice(at+1);child.commands.push(command);
  if(!silent.includes(command.cmd))child.say({type:'reply',id:command.id,ok:true});if(command.cmd==='quit'&&!silent.includes('quit'))child.end(0);}});
 queueMicrotask(()=>{child.say({type:'hello',protocol:1});if(ready)child.say({type:'state',state:'ready',samples:48000*200,streamDone:true});});
 return child;
}
function rig(options={},adapterOptions={}){
 const lab=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-lab-'));const children=[];
 const adapter=new Adapter({lab,clockHost:'10.0.0.1',deviceId:'INTEL',spawnRenderer:args=>{const child=fakeChild(options);child.args=args;children.push(child);return new RendererProcess(child);},...adapterOptions});
 return {adapter,children,lab,clean:()=>fs.rmSync(lab,{recursive:true,force:true})};
}
const prepare={videoId:'abcdefghijk',epoch:2,position:93.5};
const telemetry=extra=>({type:'telemetry',startHomeNs:'451000000000000001',submittedFrames:48000,cursorFrames:48000*3,started:true,held:false,clockReady:true,samples:48000*100,streamDone:true,ytExit:0,ffExit:0,errorMs:0.1,peakErrorMs:0.2,muted:false,muteReason:'',mutes:0,liveGain:1,traceMute:0,trace:'none',...extra});

test('prepare launches the renderer, start sends the exact time, and a seek reuses it',async()=>{
 const r=rig();try{
  await r.adapter.command('prepare',prepare);
  assert.deepEqual(r.children[0].args.slice(-2),['--start-position-ms','93500']);
  await assert.rejects(r.adapter.command('startAt',{epoch:2,startHomeNs:'5',position:0}),/differs/);
  await assert.rejects(r.adapter.command('startAt',{epoch:2,at:5,position:93.5}),/Invalid start time/);
  await r.adapter.command('startAt',{epoch:2,startHomeNs:'451000000000000001',position:93.5});
  const start=r.children[0].commands.at(-1);assert.equal(start.homeNs,'451000000000000001');assert.equal(start.positionMs,93500);
  assert.equal((await r.adapter.command('prepare',{...prepare,epoch:3,position:30})).reused,true);
  assert.equal(r.children.length,1);assert.equal(r.children[0].commands.at(-1).cmd,'hold');
  await r.adapter.command('prepare',{videoId:'zzzzzzzzzzz',epoch:4,position:0});
  assert.equal(r.children.length,2);assert.ok(r.children[0].commands.some(c=>c.cmd==='quit'));
  await assert.rejects(r.adapter.command('prepare',{...prepare,epoch:5,position:-1}),/Invalid start position/);
  await assert.rejects(r.adapter.command('seek',{}),/not implemented/);
 }finally{r.clean();}
});
test('volume reaches a paused renderer and a new one starts with it',async()=>{
 const r=rig();try{
  assert.equal((await r.adapter.command('volume',{volume:{level:50,muted:false}})).applied,'next-prepare');
  await r.adapter.command('prepare',prepare);assert.equal(r.children[0].commands[0].value,0.5);
  await r.adapter.command('pause',{});
  const muted=await r.adapter.command('volume',{volume:{level:50,muted:true}});
  assert.equal(muted.applied,'live');assert.deepEqual([r.children[0].commands.at(-1).cmd,r.children[0].commands.at(-1).value],['gain',0]);
 }finally{r.clean();}
});
test('balance reaches a new renderer and updates live',async()=>{
 const r=rig();try{
  await r.adapter.command('volume',{volume:{level:50,muted:false,balance:35}});
  await r.adapter.command('prepare',prepare);
  assert.equal(r.children[0].commands[0].balance,35);
  await r.adapter.command('volume',{volume:{level:50,muted:false,balance:75}});
  assert.equal(r.children[0].commands.at(-1).balance,75);
  await assert.rejects(r.adapter.command('volume',{volume:{level:50,muted:false,balance:101}}),/Invalid balance/);
 }finally{r.clean();}
});
test('a renderer that does not answer a hold is killed',async()=>{
 const r=rig({silent:['hold']});try{
  await r.adapter.command('prepare',prepare);
  await assert.rejects(r.adapter.command('pause',{}),/did not answer hold/);assert.equal(r.children[0].killed,true);assert.equal(r.adapter.current.phase,'ERROR');
 }finally{r.clean();}
});
test('stop ends a prepare that is still running, without waiting behind it',async()=>{
 const r=rig({ready:false});try{
  const preparing=r.adapter.run('prepare',prepare);
  await new Promise(done=>setTimeout(done,50));
  await r.adapter.run('stop',{});await assert.rejects(preparing,/Stopped during prepare/);assert.equal(r.adapter.current.phase,'IDLE');
 }finally{r.clean();}
});
test('a renderer that ends by itself is recorded as a failure',async()=>{
 const r=rig();try{
  await r.adapter.command('prepare',prepare);r.children[0].say({type:'error',message:'device lost'});r.children[0].end(1);
  await new Promise(done=>setTimeout(done,50));
  assert.equal(r.adapter.current.phase,'ERROR');assert.match(fs.readFileSync(r.adapter.failureFile,'utf8'),/exit code 1: device lost/);
 }finally{r.clean();}
});
test('reports playing, progress and the end once; never the end of a failed download',async()=>{
 const sent=[];const r=rig({},{observationUrl:'http://home',post:async(u,request)=>{sent.push(JSON.parse(request.body));return {ok:true,json:async()=>({ok:true})};}});try{
  await r.adapter.command('prepare',prepare);await r.adapter.command('startAt',{epoch:2,startHomeNs:'451000000000000001',position:93.5});
  const say=async extra=>{r.children[0].say(telemetry(extra));await new Promise(done=>setTimeout(done,20));};
  await say({startHomeNs:'1'});assert.equal(await r.adapter.pollObservation(),null);
  await say({peakErrorMs:7});await say({peakErrorMs:0.3});await r.adapter.pollObservation();
  assert.equal(sent[0].event,'playing');assert.equal(sent[0].peakMs,7);assert.equal(sent[0].position,3);assert.equal(sent[0].rendererGain,1);assert.ok(!('sampledAt' in sent[0]));
  await say({cursorFrames:48000*100,ytExit:1});await r.adapter.pollObservation();assert.equal(sent[1].event,'timeupdate');
  await say({cursorFrames:48000*100});await r.adapter.pollObservation();assert.equal(await r.adapter.pollObservation(),null);
  assert.deepEqual(sent.map(x=>x.event),['playing','timeupdate','ended']);assert.ok(sent[1].sequence>sent[0].sequence);
 }finally{r.clean();}
});
test('stops itself when audio no longer advances or HOME is lost',async()=>{
 const r=rig({},{observationUrl:'http://home'});try{
  await r.adapter.command('prepare',prepare);await r.adapter.command('startAt',{epoch:2,startHomeNs:'451000000000000001',position:93.5});
  r.adapter.homeSeenAt=performance.now()-16000;r.adapter.watch();await new Promise(done=>setTimeout(done,50));
  assert.equal(r.adapter.current.phase,'IDLE');
  await r.adapter.command('prepare',{...prepare,epoch:3});r.children[1].say(telemetry({}));await new Promise(done=>setTimeout(done,20));
  r.adapter.renderer.advancedAt=performance.now()-6000;r.adapter.watch();await new Promise(done=>setTimeout(done,50));
  assert.equal(r.children[1].killed,true);assert.equal(r.adapter.current.error,'Renderer stopped advancing');
 }finally{r.clean();}
});
test('a corrected wall clock does not look like a lost HOME or a stuck renderer',async()=>{
 const r=rig({},{observationUrl:'http://home'}),real=Date.now;try{
  await r.adapter.command('prepare',prepare);await r.adapter.command('startAt',{epoch:2,startHomeNs:'451000000000000001',position:93.5});
  r.children[0].say(telemetry({}));await new Promise(done=>setTimeout(done,20));
  Date.now=()=>real()+40000;r.adapter.watch();await new Promise(done=>setTimeout(done,50));
  assert.equal(r.adapter.current.phase,'PLAYING');assert.ok(!r.children[0].killed);
 }finally{Date.now=real;r.clean();}
});
test('capabilities declare only implemented native commands and what HOME requires',()=>{
 const c=new Adapter({}).capabilities;
 assert.equal(c.family,'native-audio');assert.equal(c.commands.startAt,true);assert.equal(c.commands.pause,true);
 for(const action of ['resume','seek','play'])assert.equal(c.commands[action],false);
 assert.equal(c.synchronization.strategy,'client-managed');assert.equal(c.synchronization.homeMonotonicClock,true);
});
test('preflight reports a missing renderer and never pretends to be ready',()=>{
 const p=new Adapter({lab:'/nonexistent-nexus-preflight-path'}).preflight;
 assert.equal(p.readyForIntegration,false);assert.equal(p.items.nativePlayer.ok,false);assert.equal(p.items.audioDevice.ok,false);
});

test('the next song is loaded ahead and used by its prepare; a stop keeps it',async()=>{
 const r=rig();try{
  await r.adapter.command('prepare',{videoId:'abcdefghijk',epoch:1,position:0});
  assert.equal((await r.adapter.command('preload',{videoId:'nextsongnxt'})).loading,true);
  assert.equal((await r.adapter.command('preload',{videoId:'nextsongnxt'})).loading,false);
  assert.equal(r.adapter.current.videoId,'abcdefghijk');assert.notEqual(r.adapter.standby.renderer.logFile,r.adapter.renderer.logFile);
  await r.adapter.command('stop',{});
  assert.equal((await r.adapter.command('prepare',{videoId:'nextsongnxt',epoch:2,position:0})).preloaded,true);
  assert.equal(r.children.length,2);assert.equal(r.adapter.standby,null);
 }finally{r.clean();}
});

test('the installed yt-dlp goes first on the renderer PATH',()=>{
 const r=rig();try{
  assert.equal(r.adapter.ytDlpFolder,null);assert.equal(r.adapter.rendererEnvironment,process.env);
  const folder=path.join(r.lab,'tools','yt-dlp-abc');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,r.adapter.platform.ytDlp),'');fs.writeFileSync(path.join(r.lab,'tools','yt-dlp.txt'),'yt-dlp-abc\r\n');
  const env=r.adapter.rendererEnvironment;const key=Object.keys(env).find(name=>name.toUpperCase()==='PATH');
  assert.ok(env[key].startsWith(folder+path.delimiter));
 }finally{r.clean();}
});

test('a new start time for the running playback moves it without a new prepare',async()=>{
 const r=rig();try{
  await r.adapter.command('prepare',{videoId:'abcdefghijk',epoch:1,position:0});
  await r.adapter.command('startAt',{epoch:1,startHomeNs:'1000000000',position:0});
  await r.adapter.command('startAt',{epoch:1,startHomeNs:'1100000000',position:0});
  assert.equal(r.children[0].commands.at(-1).homeNs,'1100000000');assert.equal(r.adapter.current.startHomeNs,'1100000000');
  await assert.rejects(r.adapter.command('startAt',{epoch:2,startHomeNs:'5',position:0}),/Not READY/);
 }finally{r.clean();}
});
test('each system gets its own program names, output and device argument',()=>{
 const windows=rig({},{platform:'win32',audioDevice:'plughw:1,0'});const linux=rig({},{platform:'linux',audioDevice:'plughw:1,0'});
 try{
  assert.equal(path.basename(windows.adapter.exe),'nexus-live-wasapi.exe');assert.equal(windows.adapter.capabilities.output,'wasapi');
  assert.deepEqual(windows.adapter.deviceArgs,[]);
  assert.equal(path.basename(linux.adapter.exe),'nexus-live-alsa');assert.equal(linux.adapter.capabilities.output,'alsa');
  assert.deepEqual(linux.adapter.deviceArgs,['--device','plughw:1,0']);assert.equal(linux.adapter.capabilities.family,'native-audio');
  assert.throws(()=>new Adapter({platform:'plan9'}),/Unsupported platform/);
 }finally{windows.clean();linux.clean();}
});
test('an exclusive device is not probed while the renderer holds it',async()=>{
 const r=rig({},{platform:'linux'});try{
  await r.adapter.command('prepare',prepare);
  await r.adapter.command('startAt',{epoch:2,startHomeNs:'451000000000000001',position:93.5});
  assert.deepEqual(r.adapter.audioProbe(),{ok:true,detail:'in use by the renderer'});
 }finally{r.clean();}
});

test('the end of a song is reported when it happens, not at the next look',async()=>{
 const sent=[];
 const r=rig({},{observationUrl:'http://home/api/observation',post:async(_url,options)=>{sent.push(JSON.parse(options.body));return {ok:true,json:async()=>({ok:true})};}});try{
  await r.adapter.command('prepare',{...prepare,position:0});
  await r.adapter.command('startAt',{epoch:2,startHomeNs:'451000000000000001',position:0});
  const say=async extra=>{r.children[0].say(telemetry(extra));await new Promise(done=>setTimeout(done,20));};
  await say({});await r.adapter.pollObservation();
  await say({cursorFrames:48000*99.8});await r.adapter.pollObservation();
  assert.equal(sent.at(-1).event,'timeupdate');
  await new Promise(done=>setTimeout(done,400));
  assert.deepEqual(sent.map(x=>x.event),['playing','timeupdate','ended']);assert.equal(sent.at(-1).position,100);
 }finally{r.clean();}
});
