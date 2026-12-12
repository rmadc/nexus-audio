import fs from 'node:fs';import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Transform} from 'node:stream';import {pipeline} from 'node:stream/promises';
import {LIMIT_BYTES,usedBytes,lockWriter,makeRoom} from './capacity.mjs';
const execFileAsync=promisify(execFile);
const args=['--no-playlist','--no-warnings','--quiet','--extractor-args','youtube:player_client=visionos','-f','bestaudio'];
const MAX_TRACK_BYTES=100*1024**2;
const url=id=>'https://www.youtube.com/watch?v='+id;
async function metadata(id){const {stdout}=await execFileAsync('yt-dlp',[...args,'--dump-single-json','--skip-download',url(id)],{timeout:90000,maxBuffer:2*1024*1024});return JSON.parse(stdout);}
function download(id){return spawn('yt-dlp',[...args,'-o','-',url(id)],{stdio:['ignore','pipe','pipe']});}
export function createCacheManager({db,dataDir,limit=LIMIT_BYTES,getMetadata=metadata,startDownload=download,log=console.log}){
 const audioDir=path.join(dataDir,'audio');let wanted=[],protectedIds=new Set(),busy=false,activeStreams=new Map();
 // A container restart terminates its workers, so leftovers are safe to remove.
 try{fs.unlinkSync(path.join(dataDir,'.writer-lock'));}catch(e){if(e.code!=='ENOENT')throw e;}
 for(const name of fs.readdirSync(audioDir))if(name.endsWith('.partial'))fs.unlinkSync(path.join(audioDir,name));
 const has=id=>{const row=db.prepare('SELECT filename FROM songs WHERE video_id=?').get(id);return !!row&&fs.existsSync(path.join(audioDir,row.filename));};
 async function run(){
  if(busy)return;busy=true;
  try{while(wanted.length){
   const id=wanted.shift();if(!protectedIds.has(id)||has(id))continue;
   let unlock,child,tmp,timer;
   try{
    unlock=lockWriter(dataDir);
    const info=await getMetadata(id);
    if(info.id!==id)throw Error('Metadata ID mismatch');
    if(Number.isFinite(info.filesize)&&info.filesize>MAX_TRACK_BYTES)throw Error('Song exceeds 100 MiB limit');
    const ext=typeof info.ext==='string'&&/^[a-z0-9]{1,6}$/.test(info.ext)?info.ext:'bin';
    const filename=id+'.'+ext;tmp=path.join(audioDir,id+'.partial');
    let used=usedBytes(audioDir),downloaded=0;
    child=startDownload(id);child.stderr?.resume();
    timer=setTimeout(()=>child.kill(),120000);timer.unref();
    const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error(`yt-dlp exited ${code}`)));});
    const gate=new Transform({transform(chunk,_enc,callback){
     try{downloaded+=chunk.length;if(downloaded>MAX_TRACK_BYTES)throw Error('Song exceeds 100 MiB limit');used=makeRoom({db,audioDir,protectedIds:new Set([...protectedIds,...activeStreams.keys(),id]),needed:chunk.length,used,limit});used+=chunk.length;callback(null,chunk);}catch(e){callback(e);}
    }});
    try{await Promise.all([pipeline(child.stdout,gate,fs.createWriteStream(tmp,{flags:'wx'})),exit]);}
    catch(e){child.kill();await exit.catch(()=>{});throw e;}
    if(!fs.statSync(tmp).size)throw Error('Empty download');
    fs.renameSync(tmp,path.join(audioDir,filename));tmp=null;
    try{db.prepare(`INSERT INTO songs VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,artwork_url=excluded.artwork_url,filename=excluded.filename,added_at=excluded.added_at`).run(id,info.track||info.title||null,info.artist||null,info.album||null,Number.isFinite(info.duration)?info.duration:null,info.thumbnail||null,filename,new Date().toISOString());}
    catch(e){fs.unlinkSync(path.join(audioDir,filename));throw e;}
    log(`cached ${id}`);
   }catch(e){log(`cache ${id} failed: ${e.message}`);}
   finally{if(timer)clearTimeout(timer);if(tmp)try{fs.unlinkSync(tmp);}catch{} if(unlock)unlock();}
  }}finally{busy=false;}
 }
 return {
  request(current,next){protectedIds=new Set([current,next].filter(Boolean));wanted=[...protectedIds];void run().catch(e=>log(`cache worker failed: ${e.message}`));},
  streamStart(id){activeStreams.set(id,(activeStreams.get(id)||0)+1);},streamEnd(id){const n=(activeStreams.get(id)||1)-1;if(n)activeStreams.set(id,n);else activeStreams.delete(id);},
  isBusy(){return busy;}
 };
}
