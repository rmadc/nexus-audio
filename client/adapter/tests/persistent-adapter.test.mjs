import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';
import {Adapter} from '../home-v2-adapter.mjs';import {RendererProcess} from '../renderer-process.mjs';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function fakeChild(){
 const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.commands=[];
 child.say=x=>child.stdout.write(JSON.stringify(x)+'\n');child.end=code=>{child.stdout.end();queueMicrotask(()=>child.emit('exit',code,null));};
 child.kill=()=>child.end(1);let input='';
 child.stdin.on('data',bytes=>{input+=bytes;let at;while((at=input.indexOf('\n'))>=0){const c=JSON.parse(input.slice(0,at));input=input.slice(at+1);child.commands.push(c);
  child.say({type:'reply',id:c.id,ok:true});
  if(c.cmd==='load'&&c.source!=='pendingxxxx')setImmediate(()=>child.say(c.source==='failtrackxx'?{type:'trackError',trackId:c.trackId,error:'download failed'}:{type:'trackReady',trackId:c.trackId}));
  if(c.cmd==='quit')child.end(0);
 }});
 queueMicrotask(()=>{child.say({type:'hello',protocol:1});child.say({type:'deviceReady'});});return child;
}
function rig(warmIdleMs=300000){
 const lab=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-persistent-')),children=[];
 const adapter=new Adapter({lab,clockHost:'127.0.0.1',deviceId:'INTEL',persistent:true,storeUrl:null,warmIdleMs,
  spawnRenderer:()=>{const child=fakeChild();children.push(child);return new RendererProcess(child);}});
 return {adapter,children,async clean(){adapter.clearWarmTimer();await adapter.renderer?.quit();if(adapter.expiring)await adapter.expiring;fs.rmSync(lab,{recursive:true,force:true});}};
}
const start=(epoch)=>({epoch,startHomeNs:'123456789',position:0});
test('one renderer warms, loads next while playing, and survives song transition',async()=>{
 const r=rig();try{
  const a=r.adapter;await a.command('prepare',{videoId:'abcdefghijk',epoch:1,position:0});
  const renderer=a.renderer;assert.equal(r.children.length,1);assert.equal(renderer.deviceReady,true);
  await a.command('startAt',start(1));assert.equal((await a.command('preload',{videoId:'zzzzzzzzzzz'})).loading,true);
  await a.command('stop',{});assert.equal(renderer.alive,true);assert.equal(a.current.phase,'IDLE');
  const loaded=await a.command('prepare',{videoId:'zzzzzzzzzzz',epoch:2,position:0});assert.equal(loaded.preloaded,true);
  await a.command('startAt',start(2));await pause(10);
  assert.equal(a.renderer,renderer);assert.equal(r.children.length,1);
  assert.deepEqual(r.children[0].commands.filter(x=>x.cmd==='load').map(x=>x.trackId),[1,2]);
  assert.ok(r.children[0].commands.some(x=>x.cmd==='release'&&x.trackId===1));
 }finally{await r.clean();}
});
test('warm renderer expires after idle and a new request can start again',async()=>{
 const r=rig(20);try{
  const a=r.adapter;await a.command('prepare',{videoId:'abcdefghijk',epoch:1,position:0});await a.command('startAt',start(1));
  await a.command('pause',{});await pause(60);assert.equal(a.renderer,null);assert.equal(r.children[0].commands.at(-1).cmd,'quit');
  await a.command('prepare',{videoId:'abcdefghijk',epoch:2,position:0});assert.equal(r.children.length,2);
 }finally{await r.clean();}
});
test('a pending different track cannot cause the old track to be reused',async()=>{
 const r=rig();try{const a=r.adapter;await a.command('prepare',{videoId:'abcdefghijk',epoch:1,position:0});await a.command('startAt',start(1));
  await a.command('prepare',{videoId:'zzzzzzzzzzz',epoch:2,position:0});
  const again=await a.command('prepare',{videoId:'zzzzzzzzzzz',epoch:3,position:0});
  assert.notEqual(again.reused,true);assert.equal(a.activeVideoId,'abcdefghijk');
 }finally{await r.clean();}
});

test('stop promptly cancels a pending prepare without killing the warm renderer',async()=>{
 const r=rig();try{const a=r.adapter;
  const pending=a.run('prepare',{videoId:'pendingxxxx',epoch:1,position:0});await pause(10);
  await a.run('stop',{});await assert.rejects(pending,/Stopped during prepare/);
  assert.equal(a.renderer.alive,true);assert.equal(a.current.phase,'IDLE');
  const next=await a.run('prepare',{videoId:'abcdefghijk',epoch:2,position:0});assert.equal(next.ready,true);
  assert.equal(r.children.length,1);
 }finally{await r.clean();}
});

test('failed preparation releases its buffer and eventually closes the warm output',async()=>{
 const r=rig(20);try{const a=r.adapter;
  await assert.rejects(a.command('prepare',{videoId:'failtrackxx',epoch:1,position:0}),/download failed/);
  assert.equal(a.current.phase,'ERROR');await pause(60);assert.equal(a.renderer,null);
  assert.ok(r.children[0].commands.some(x=>x.cmd==='release'&&x.trackId===1));
 }finally{await r.clean();}
});
test('switching back to the active song releases an unused prepared buffer',async()=>{
 const r=rig();try{const a=r.adapter;
  await a.command('prepare',{videoId:'abcdefghijk',epoch:1,position:0});await a.command('startAt',start(1));
  await a.command('prepare',{videoId:'zzzzzzzzzzz',epoch:2,position:0});
  const result=await a.command('prepare',{videoId:'abcdefghijk',epoch:3,position:0});
  assert.equal(result.reused,true);assert.equal(a.current.videoId,'abcdefghijk');assert.ok(r.children[0].commands.some(x=>x.cmd==='release'&&x.trackId===2));
 }finally{await r.clean();}
});

test('preflight uses the warm renderer device state without opening it again',async()=>{
 const r=rig();try{const a=r.adapter;await a.command('prepare',{videoId:'abcdefghijk',epoch:1,position:0});
  assert.equal(a.audioProbe().ok,true);a.renderer.deviceReady=false;assert.equal(a.audioProbe().ok,false);
 }finally{await r.clean();}
});

test('with a window, a position outside what is held loads the song again',async()=>{
 const r=rig();try{const a=r.adapter,window={behindMs:60000,aheadMs:300000};
  await a.command('prepare',{videoId:'abcdefghijk',epoch:1,position:0,window});await a.command('startAt',{...start(1),window:{aheadMs:300000}});
  const child=r.children[0],loads=()=>child.commands.filter(x=>x.cmd==='load');
  assert.deepEqual([loads()[0].behindMs,loads()[0].aheadMs],[60000,300000]);
  assert.equal(child.commands.find(x=>x.cmd==='start').aheadMs,300000);
  // Minutes 10 to 16 of the song are held.
  child.say({type:'telemetry',trackId:1,bufferStart:600*48000,samples:960*48000,streamDone:false,submittedFrames:1});await pause(10);
  assert.equal((await a.command('prepare',{videoId:'abcdefghijk',epoch:2,position:700,window})).reused,true);
  for(const [epoch,position] of [[3,100],[4,2000]]){
   assert.notEqual((await a.command('prepare',{videoId:'abcdefghijk',epoch,position,window})).reused,true);
   assert.equal(loads().at(-1).positionMs,position*1000);
   await a.command('startAt',{epoch,startHomeNs:'123456789',position});
  }
 }finally{await r.clean();}
});
