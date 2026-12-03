// Run inside the container with metadata as a base64 argument and audio on stdin.
import fs from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {dataDir,openStore,validId} from './store.mjs';
const info=JSON.parse(Buffer.from(process.argv[2]||'','base64').toString('utf8'));
if(!validId(info.id))throw Error('Invalid video ID');
const db=openStore();
const ext=typeof info.ext==='string' && /^[a-z0-9]{1,6}$/.test(info.ext)?info.ext:'bin';
const filename=info.id+'.'+ext;
const target=path.join(dataDir,'audio',filename);
if(fs.existsSync(target))throw Error('Song already exists');
const temporary=target+'.partial-'+process.pid;
try{
 await pipeline(process.stdin,fs.createWriteStream(temporary,{flags:'wx'}));
 if(fs.statSync(temporary).size===0)throw Error('Empty audio');
 fs.renameSync(temporary,target);
 try{db.prepare('INSERT INTO songs VALUES (?,?,?,?,?,?,?,?)').run(info.id,info.track||info.title||null,info.artist||null,info.album||null,Number.isFinite(info.duration)?info.duration:null,info.thumbnail||null,filename,new Date().toISOString());}
 catch(e){fs.unlinkSync(target);throw e;}
 console.log('Imported '+info.id);
}catch(e){try{fs.unlinkSync(temporary);}catch{} throw e;}finally{db.close();}
