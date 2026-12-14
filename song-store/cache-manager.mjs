import fs from 'node:fs';import path from 'node:path';
import {spawn} from 'node:child_process';
import {Transform} from 'node:stream';import {pipeline} from 'node:stream/promises';
import {LIMIT_BYTES,usedBytes,lockWriter,makeRoom} from './capacity.mjs';
import {createProbe} from './probe.mjs';
const args=['--no-playlist','--no-warnings','--quiet','--extractor-args','youtube:player_client=visionos','-f','bestaudio'];
const MAX_TRACK_BYTES=100*1024**2;
// YouTube sometimes refuses one lookup as a bot and accepts a later one. Two more
// tries, about 10 s and 30 s after the first, fit in the 60 s HOME waits.
const RETRY_MS=[10000,20000];
const refused=e=>/Sign in to confirm/.test(e.message);
const url=id=>'https://www.youtube.com/watch?v='+id;
function download(id){return spawn('yt-dlp',[...args,'-o','-',url(id)],{stdio:['ignore','pipe','pipe']});}
export function createCacheManager({db,dataDir,limit=LIMIT_BYTES,getMetadata=createProbe({db}).probe,startDownload=download,log=console.log,retryMs=RETRY_MS,restore=null,onStored=()=>{}}){
 const audioDir=path.join(dataDir,'audio');let wanted=[],protectedIds=new Set(),busy=false,activeStreams=new Map();
 const retries=new Map(),pending=new Map();
 // Only a song that is still wanted is asked for again.
 function retry(id){
  const done=retries.get(id)||0;
  if(done>=retryMs.length||pending.has(id)||!protectedIds.has(id))return;
  retries.set(id,done+1);
  const timer=setTimeout(()=>{pending.delete(id);if(!protectedIds.has(id))return;wanted.push(id);start();},retryMs[done]);
  timer.unref?.();pending.set(id,timer);
 }
 const start=()=>void run().catch(e=>log(`cache worker failed: ${e.message}`));
 // A container restart terminates its workers, so leftovers are safe to remove.
 try{fs.unlinkSync(path.join(dataDir,'.writer-lock'));}catch(e){if(e.code!=='ENOENT')throw e;}
 for(const name of fs.readdirSync(audioDir))if(name.endsWith('.partial'))fs.unlinkSync(path.join(audioDir,name));
 const has=id=>{const row=db.prepare('SELECT filename FROM songs WHERE video_id=?').get(id);return !!row&&fs.existsSync(path.join(audioDir,row.filename));};
 // Streams one song into place, making room as it grows.
 async function receive(id,source,filename,done){
  const tmp=path.join(audioDir,id+'.partial');
  try{
   let used=usedBytes(audioDir),received=0;
   const gate=new Transform({transform(chunk,_enc,callback){
    try{received+=chunk.length;if(received>MAX_TRACK_BYTES)throw Error('Song exceeds 100 MiB limit');used=makeRoom({db,audioDir,protectedIds:new Set([...protectedIds,...activeStreams.keys(),id]),needed:chunk.length,used,limit});used+=chunk.length;callback(null,chunk);}catch(e){callback(e);}
   }});
   await done(pipeline(source,gate,fs.createWriteStream(tmp,{flags:'wx'}),{signal:AbortSignal.timeout(120000)}));
   if(!fs.statSync(tmp).size)throw Error('Empty download');
   fs.renameSync(tmp,path.join(audioDir,filename));
  }finally{fs.rmSync(tmp,{force:true});}
 }
 // True when an archive still had a song this store has evicted.
 async function fromArchive(id){
  if(db.prepare('SELECT 1 FROM deleted_audio WHERE video_id=?').get(id))return false;
  const row=restore&&db.prepare('SELECT filename FROM songs WHERE video_id=?').get(id);
  if(!row)return false;
  const copy=await restore(row.filename);
  if(!copy)return false;
  try{await receive(id,copy.body,row.filename,x=>x);}
  catch(e){log(`restore ${id} failed: ${e.message}`);return false;}
  log(`restored ${id} from ${copy.name}`);return true;
 }
 async function run(){
  if(busy)return;busy=true;
  try{while(wanted.length){
   const id=wanted.shift();if(!protectedIds.has(id)||has(id))continue;
   let unlock,child,timer;
   try{
    unlock=lockWriter(dataDir);
    if(await fromArchive(id))continue;
    const info=await getMetadata(id);
    if(info.id!==id)throw Error('Metadata ID mismatch');
    if(Number.isFinite(info.filesize)&&info.filesize>MAX_TRACK_BYTES)throw Error('Song exceeds 100 MiB limit');
    const ext=typeof info.ext==='string'&&/^[a-z0-9]{1,6}$/.test(info.ext)?info.ext:'bin';
    const filename=id+'.'+ext;
    child=startDownload(id);child.stderr?.resume();
    timer=setTimeout(()=>child.kill(),120000);timer.unref();
    const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error(`yt-dlp exited ${code}`)));});
    await receive(id,child.stdout,filename,async written=>{
     try{await Promise.all([written,exit]);}
     catch(e){child.kill();await exit.catch(()=>{});throw e;}
    });
    try{db.prepare(`INSERT INTO songs VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,artwork_url=excluded.artwork_url,filename=excluded.filename,added_at=excluded.added_at`).run(id,info.track||info.title||null,info.artist||null,info.album||null,Number.isFinite(info.duration)?info.duration:null,info.thumbnail||null,filename,new Date().toISOString());}
    catch(e){fs.unlinkSync(path.join(audioDir,filename));throw e;}
    log(`cached ${id}`);onStored();
   }catch(e){log(`cache ${id} failed: ${e.message}`);if(refused(e))retry(id);}
   finally{if(timer)clearTimeout(timer);if(unlock)unlock();}
  }}finally{busy=false;}
 }
 return {
  request(current,next){protectedIds=new Set([current,next].filter(Boolean));wanted=[...protectedIds];
   for(const id of retries.keys())if(!protectedIds.has(id))retries.delete(id);
   start();},
  streamStart(id){activeStreams.set(id,(activeStreams.get(id)||0)+1);},streamEnd(id){const n=(activeStreams.get(id)||1)-1;if(n)activeStreams.set(id,n);else activeStreams.delete(id);},
  inUse(id){return protectedIds.has(id)||activeStreams.has(id)||wanted.includes(id)||fs.existsSync(path.join(audioDir,id+'.partial'));},
  isBusy(){return busy;}
 };
}
