import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {openStore} from '../store.mjs';
import {createS3Archive} from '../s3archive.mjs';
import {createCacheManager} from '../cache-manager.mjs';

const ids=['aaaaaaaaaaa','bbbbbbbbbbb','ccccccccccc'];
const DAY=86400000;
function fixture(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-s3archive-'));const db=openStore(dir);
 return {dir,db,audio:path.join(dir,'audio'),close(){db.close();fs.rmSync(dir,{recursive:true,force:true});}};
}
function add(f,id,content,daysAgo){
 fs.writeFileSync(path.join(f.audio,id+'.webm'),content);
 f.db.prepare('INSERT INTO songs VALUES (?,?,?,?,?,?,?,?)').run(id,id,null,null,null,null,id+'.webm',new Date(Date.now()-daysAgo*DAY).toISOString());
}
function memoryBucket(){
 const objects=new Map(),puts=[];
 const bucket={objects,puts,down:false,
  check(){if(bucket.down)throw Error('connect timed out');},
  async list(){bucket.check();return [...objects].map(([key,data])=>({key,size:data.length}));},
  async put(key,file){bucket.check();objects.set(key,fs.readFileSync(file));puts.push(key);},
  async get(key){bucket.check();return objects.has(key)?Readable.from([objects.get(key)]):null;},
  async remove(key){bucket.check();objects.delete(key);}
 };
 return bucket;
}
const audioKeys=bucket=>[...bucket.objects.keys()].filter(k=>k.startsWith('audio/')).sort();
const key=id=>`audio/${id}.webm`;
const wait=async manager=>{for(let i=0;i<100&&manager.isBusy();i++)await new Promise(r=>setTimeout(r,10));assert.equal(manager.isBusy(),false);};

test('sticky songs take priority in a full archive',async()=>{
 const f=fixture();try{
  add(f,ids[0],'aaaa',30);add(f,ids[1],'bbbb',1);
  f.db.prepare('INSERT INTO song_preferences VALUES (?,1)').run(ids[0]);
  const bucket=memoryBucket();const a=createS3Archive({db:f.db,dataDir:f.dir,log:()=>{},targets:[{name:'a',bucket,limit:4}]});
  await a.sync();assert.deepEqual(audioKeys(bucket),[key(ids[0])]);
 }finally{f.close();}
});

test('deleted audio is removed when an offline archive returns',async()=>{
 const f=fixture();try{
  add(f,ids[0],'aaaa',1);const bucket=memoryBucket();
  const a=createS3Archive({db:f.db,dataDir:f.dir,log:()=>{},targets:[{name:'a',bucket,limit:100}]});
  await a.sync();bucket.down=true;fs.unlinkSync(path.join(f.audio,ids[0]+'.webm'));
  f.db.prepare('INSERT INTO deleted_audio VALUES (?,?)').run(ids[0],ids[0]+'.webm');
  await a.sync();assert.equal(f.db.prepare('SELECT count(*) n FROM deleted_audio').get().n,1);
  bucket.down=false;await a.sync();assert.deepEqual(audioKeys(bucket),[]);
  assert.equal(f.db.prepare('SELECT count(*) n FROM deleted_audio').get().n,0);
 }finally{f.close();}
});

test('each archive keeps the freshest songs up to its own limit, without re-uploading',async()=>{
 const f=fixture();try{
  add(f,ids[0],'aaaa',30);add(f,ids[1],'bbbb',20);add(f,ids[2],'cccc',10);
  const small=memoryBucket(),large=memoryBucket();
  const a=createS3Archive({db:f.db,dataDir:f.dir,log:()=>{},targets:[{name:'small',bucket:small,limit:8},{name:'large',bucket:large,limit:100}]});
  await a.sync();
  assert.deepEqual(audioKeys(small),[key(ids[1]),key(ids[2])]);
  assert.deepEqual(audioKeys(large),ids.map(key));
  const before=small.puts.length+large.puts.length;
  await a.sync();
  assert.equal(small.puts.length+large.puts.length,before);
  assert.deepEqual(a.status().map(s=>[s.name,s.reachable,s.songs,s.usedBytes]),[['small',true,2,8],['large',true,3,12]]);
 }finally{f.close();}
});

test('a song gone from the store stays in an archive that has room for it',async()=>{
 const f=fixture();try{
  add(f,ids[0],'aaaa',1);const bucket=memoryBucket();
  const a=createS3Archive({db:f.db,dataDir:f.dir,log:()=>{},targets:[{name:'intel',bucket,limit:100}]});
  await a.sync();fs.unlinkSync(path.join(f.audio,ids[0]+'.webm'));await a.sync();
  assert.deepEqual(audioKeys(bucket),[key(ids[0])]);
 }finally{f.close();}
});

test('an archive that is away does not stop the others and catches up',async()=>{
 const f=fixture();try{
  add(f,ids[0],'aaaa',1);const away=memoryBucket(),awake=memoryBucket(),logs=[];away.down=true;
  const a=createS3Archive({db:f.db,dataDir:f.dir,log:x=>logs.push(x),targets:[{name:'intel',bucket:away,limit:100},{name:'thinkpad',bucket:awake,limit:100}]});
  await a.sync();await a.sync();
  assert.deepEqual(audioKeys(awake),[key(ids[0])]);
  assert.equal(logs.filter(x=>x.includes('intel failed')).length,1);
  assert.equal((await a.restore(ids[0]+'.webm')).name,'thinkpad');
  away.down=false;await a.sync();
  assert.deepEqual(audioKeys(away),[key(ids[0])]);
  assert.ok(logs.includes('s3archive intel is back'));
 }finally{f.close();}
});

test('the database is copied by date, seven are kept, and an empty store writes none',async()=>{
 const f=fixture();try{
  const bucket=memoryBucket();let day=Date.parse('2026-01-01T12:00:00Z');
  const a=createS3Archive({db:f.db,dataDir:f.dir,log:()=>{},now:()=>day,targets:[{name:'intel',bucket,limit:100}]});
  await a.sync();assert.equal(bucket.objects.size,0);
  add(f,ids[0],'aaaa',1);
  for(let i=0;i<9;i++){await a.sync();day+=DAY;}
  const copies=[...bucket.objects.keys()].filter(k=>k.startsWith('catalog/')).sort();
  assert.equal(copies.length,7);assert.equal(copies[0],'catalog/library-2026-01-03.sqlite');
  assert.equal(bucket.objects.get(copies[6]).subarray(0,15).toString(),'SQLite format 3');
 }finally{f.close();}
});

test('the store takes an evicted song from the archive instead of YouTube',async()=>{
 const f=fixture();try{
  add(f,ids[0],'aaaa',1);const bucket=memoryBucket(),logs=[],asked=[];
  const a=createS3Archive({db:f.db,dataDir:f.dir,log:()=>{},targets:[{name:'intel',bucket,limit:100}]});
  await a.sync();fs.unlinkSync(path.join(f.audio,ids[0]+'.webm'));
  const manager=createCacheManager({db:f.db,dataDir:f.dir,limit:100,log:x=>logs.push(x),restore:a.restore,
   getMetadata:async id=>{asked.push(id);throw Error('offline');}});
  manager.request(ids[0],null);await wait(manager);
  assert.equal(fs.readFileSync(path.join(f.audio,ids[0]+'.webm'),'utf8'),'aaaa');
  assert.deepEqual(asked,[]);assert.deepEqual(logs,[`restored ${ids[0]} from intel`]);
  // With the archive away as well, the store goes to YouTube as before.
  fs.unlinkSync(path.join(f.audio,ids[0]+'.webm'));bucket.down=true;
  manager.request(ids[0],null);await wait(manager);
  assert.deepEqual(asked,[ids[0]]);
 }finally{f.close();}
});
