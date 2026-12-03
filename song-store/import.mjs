// Run inside the container with metadata as a base64 argument and audio on stdin.
import fs from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {LIMIT_BYTES,usedBytes,lockWriter} from './capacity.mjs';
import {dataDir,openStore,validId} from './store.mjs';
const info=JSON.parse(Buffer.from(process.argv[2]||'','base64').toString('utf8'));
if(!validId(info.id))throw Error('Invalid video ID');
const db=openStore();
const ext=typeof info.ext==='string' && /^[a-z0-9]{1,6}$/.test(info.ext)?info.ext:'bin';
const filename=info.id+'.'+ext;
const target=path.join(dataDir,'audio',filename);
const existing=db.prepare('SELECT filename FROM songs WHERE video_id=?').get(info.id);
if(existing&&fs.existsSync(path.join(dataDir,'audio',existing.filename)))throw Error('Song already exists');
const temporary=path.join(dataDir,'audio',info.id+'.partial');
let unlock;
try{
 unlock=lockWriter(dataDir);let used=usedBytes(path.join(dataDir,'audio'));
 const gate=new Transform({transform(chunk,_enc,callback){used+=chunk.length;if(used>LIMIT_BYTES)callback(Error('Song store is full'));else callback(null,chunk);}});
 await pipeline(process.stdin,gate,fs.createWriteStream(temporary,{flags:'wx'}));
 if(fs.statSync(temporary).size===0)throw Error('Empty audio');
 fs.renameSync(temporary,target);
 try{db.prepare('INSERT INTO songs VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,artwork_url=excluded.artwork_url,filename=excluded.filename,added_at=excluded.added_at').run(info.id,info.track||info.title||null,info.artist||null,info.album||null,Number.isFinite(info.duration)?info.duration:null,info.thumbnail||null,filename,new Date().toISOString());}
 catch(e){fs.unlinkSync(target);throw e;}
 console.log('Imported '+info.id);
}catch(e){if(unlock)try{fs.unlinkSync(temporary);}catch{} throw e;}finally{if(unlock)unlock();db.close();}
