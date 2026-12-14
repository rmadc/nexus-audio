import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';
import {openStore} from '../store.mjs';import {createCacheManager} from '../cache-manager.mjs';import {usedBytes,makeRoom} from '../capacity.mjs';
const ids=['aaaaaaaaaaa','bbbbbbbbbbb','ccccccccccc','ddddddddddd'];
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-cache-'));const db=openStore(dir);return {dir,db,audio:path.join(dir,'audio'),close(){db.close();fs.rmSync(dir,{recursive:true,force:true});}};}
function add(f,id,content,date){fs.writeFileSync(path.join(f.audio,id+'.webm'),content);f.db.prepare('INSERT INTO songs VALUES (?,?,?,?,?,?,?,?)').run(id,id,null,null,null,null,id+'.webm',date);}
function fakeDownload(bytes,record){return id=>{
 record.push(id);const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();let closed=false;
 const finish=code=>{if(!closed){closed=true;child.emit('close',code);}};
 child.kill=()=>{child.stdout.destroy();finish(1);};
 child.stdout.on('end',()=>finish(0));setImmediate(()=>{child.stdout.end(Buffer.alloc(bytes,1));child.stderr.end();});return child;
};}
const wait=async(manager)=>{for(let i=0;i<100&&manager.isBusy();i++)await new Promise(r=>setTimeout(r,10));assert.equal(manager.isBusy(),false);};
const metadata=async id=>({id,ext:'webm',title:'track'});
test('sticky songs are evicted only after non-sticky songs',()=>{
 const f=fixture();try{
  add(f,ids[0],'aaa','2020-01-01T00:00:00Z');add(f,ids[1],'bbb','2025-01-01T00:00:00Z');
  f.db.prepare('INSERT INTO song_preferences VALUES (?,1)').run(ids[0]);
  let used=makeRoom({db:f.db,audioDir:f.audio,protectedIds:new Set(),needed:3,used:6,limit:6});
  assert.equal(fs.existsSync(path.join(f.audio,ids[0]+'.webm')),true);
  assert.equal(fs.existsSync(path.join(f.audio,ids[1]+'.webm')),false);
  used=makeRoom({db:f.db,audioDir:f.audio,protectedIds:new Set(),needed:6,used,limit:6});
  assert.equal(used,0);assert.equal(fs.existsSync(path.join(f.audio,ids[0]+'.webm')),false);
 }finally{f.close();}
});
test('evicts the highest age/frequency score and preserves history and protected files',async()=>{
 const f=fixture();try{
  const now=Date.now();add(f,ids[0],'aaa',new Date(now-30*86400000).toISOString());add(f,ids[1],'bbb',new Date(now-60*86400000).toISOString());
  for(let i=0;i<3;i++)f.db.prepare('INSERT INTO play_events VALUES (?,?,?,?)').run('event'+i,ids[1],new Date(now-60*86400000).toISOString(),10);
  const calls=[];const m=createCacheManager({db:f.db,dataDir:f.dir,limit:8,getMetadata:metadata,startDownload:fakeDownload(4,calls),log:()=>{}});
  m.request(ids[2],null);await wait(m);
  assert.deepEqual(calls,[ids[2]]);assert.equal(fs.existsSync(path.join(f.audio,ids[0]+'.webm')),false);
  assert.equal(fs.existsSync(path.join(f.audio,ids[1]+'.webm')),true);assert.equal(usedBytes(f.audio),7);
  assert.equal(f.db.prepare('SELECT count(*) n FROM songs').get().n,3);
  assert.equal(f.db.prepare('SELECT count(*) n FROM play_events').get().n,3);
 }finally{f.close();}
});
test('stops cleanly when protected tracks consume the budget',async()=>{
 const f=fixture();try{add(f,ids[0],'aaaaaa',new Date().toISOString());const calls=[];const logs=[];
  const m=createCacheManager({db:f.db,dataDir:f.dir,limit:8,getMetadata:metadata,startDownload:fakeDownload(4,calls),log:x=>logs.push(x)});
  m.request(ids[0],ids[2]);await wait(m);assert.equal(usedBytes(f.audio),6);
  assert.equal(fs.existsSync(path.join(f.audio,ids[2]+'.webm')),false);assert.ok(logs.some(x=>x.includes('full')));
 }finally{f.close();}
});
test('duplicate requests download once and active streams cannot be evicted',async()=>{
 const f=fixture();try{add(f,ids[0],'aaaaaa',new Date().toISOString());const calls=[];
  const m=createCacheManager({db:f.db,dataDir:f.dir,limit:8,getMetadata:metadata,startDownload:fakeDownload(4,calls),log:()=>{}});
  m.streamStart(ids[0]);m.streamStart(ids[0]);m.streamEnd(ids[0]);m.request(ids[2],ids[2]);await wait(m);
  assert.equal(fs.existsSync(path.join(f.audio,ids[0]+'.webm')),true);assert.equal(usedBytes(f.audio),6);
  m.streamEnd(ids[0]);m.request(ids[2],ids[2]);await wait(m);
  assert.equal(fs.existsSync(path.join(f.audio,ids[0]+'.webm')),false);assert.equal(usedBytes(f.audio),4);
 }finally{f.close();}
});

test('current and next each download once and metadata is retained',async()=>{
 const f=fixture();try{const calls=[];const m=createCacheManager({db:f.db,dataDir:f.dir,limit:30,getMetadata:metadata,startDownload:fakeDownload(4,calls),log:()=>{}});
  m.request(ids[2],ids[3]);m.request(ids[2],ids[3]);await wait(m);
  assert.deepEqual(calls,ids.slice(2));assert.equal(usedBytes(f.audio),8);
  assert.equal(f.db.prepare('SELECT count(*) n FROM songs').get().n,2);
 }finally{f.close();}
});
test('failed downloads leave no partial file or catalogue entry',async()=>{
 const f=fixture();try{const m=createCacheManager({db:f.db,dataDir:f.dir,limit:30,getMetadata:metadata,startDownload:()=>{throw Error('offline');},log:()=>{}});
  m.request(ids[2],null);await wait(m);assert.equal(usedBytes(f.audio),0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM songs').get().n,0);
 }finally{f.close();}
});
test('a refused song is tried twice more while it is still wanted',async()=>{
 const f=fixture();try{let lookups=0;const calls=[];
  const refusing=async id=>{if(++lookups<3)throw Error('ERROR: Sign in to confirm you are not a bot');return metadata(id);};
  const m=createCacheManager({db:f.db,dataDir:f.dir,getMetadata:refusing,startDownload:fakeDownload(4,calls),log:()=>{},retryMs:[5,5]});
  m.request(ids[0],null);await new Promise(r=>setTimeout(r,100));await wait(m);
  assert.equal(lookups,3);assert.deepEqual(calls,[ids[0]]);
  lookups=-10;m.request(ids[1],null);await new Promise(r=>setTimeout(r,100));await wait(m);
  assert.equal(lookups,-7);
 }finally{f.close();}
});
test('a song that is no longer wanted, or failed otherwise, is not retried',async()=>{
 const f=fixture();try{const seen=[];
  const failing=async id=>{seen.push(id);throw Error(id===ids[0]?'Sign in to confirm':'no such video');};
  const m=createCacheManager({db:f.db,dataDir:f.dir,getMetadata:failing,log:()=>{},retryMs:[30]});
  m.request(ids[0],null);await wait(m);m.request(ids[1],null);await new Promise(r=>setTimeout(r,100));await wait(m);
  assert.deepEqual(seen,[ids[0],ids[1]]);
 }finally{f.close();}
});
