// Copies the store to one or more S3 archives, each with its own size limit, and
// fetches a song back when the local file is gone. An archive that does not
// answer is skipped, so the store works alone and catches up later.
//
// A bucket is {list(), put(key, file), get(key), remove(key)}; see s3-bucket.mjs.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {staleness} from './capacity.mjs';

const CATALOG_COPIES=7;

// targets: [{name, bucket, limit}]
export function createS3Archive({db,dataDir,targets,log=console.log,now=Date.now}){
 const audioDir=path.join(dataDir,'audio');
 const states=new Map(targets.map(t=>[t.name,{reachable:null,songs:null,usedBytes:null,syncedAt:null,catalog:''}]));
 let running=null,again=false;

 function localSize(filename){
  try{return fs.statSync(path.join(audioDir,filename)).size;}catch(e){if(e.code==='ENOENT')return null;throw e;}
 }

 // Which songs this archive should hold: the freshest and most played that fit.
 // Deciding first, then copying, stops a song from being uploaded and evicted in turn.
 function plan(listed,limit){
  const rows=db.prepare(`SELECT s.video_id,s.filename,s.added_at,COALESCE(pref.sticky,0) AS sticky,COUNT(p.event_id) AS plays,MAX(p.played_at) AS last_played
  FROM songs s LEFT JOIN play_events p ON p.video_id=s.video_id LEFT JOIN song_preferences pref ON pref.video_id=s.video_id GROUP BY s.video_id`).all();
  const deleted=new Set(db.prepare('SELECT filename FROM deleted_audio').all().map(row=>'audio/'+row.filename));
  const known=new Set(rows.map(row=>'audio/'+row.filename));
  const songs=rows.map(row=>{
   const key='audio/'+row.filename,local=localSize(row.filename);
   return {key,filename:row.filename,local,size:local??listed.get(key),sticky:row.sticky,score:staleness(row,now())};
  }).filter(song=>song.size!=null&&!deleted.has(song.key)).sort((a,b)=>b.sticky-a.sticky||a.score-b.score||a.key.localeCompare(b.key));
  // Audio the catalog does not know is kept only while there is room for it.
  for(const [key,size] of listed)if(key.startsWith('audio/')&&!known.has(key)&&!deleted.has(key))songs.push({key,local:null,size});
  const keep=new Map();let used=0;
  for(const song of songs)if(used+song.size<=limit){keep.set(song.key,song);used+=song.size;}
  return {keep,used};
 }

 // A dated copy of the database. Older days stay, so an emptied or new store
 // cannot replace the only good copy.
 async function saveCatalog({name,bucket},listed){
  if(!db.prepare('SELECT COUNT(*) AS n FROM songs').get().n)return;
  const snapshot=path.join(dataDir,'catalog-snapshot.sqlite');
  fs.rmSync(snapshot,{force:true});
  try{
   db.prepare('VACUUM INTO ?').run(snapshot);
   const key=`catalog/library-${new Date(now()).toISOString().slice(0,10)}.sqlite`;
   const digest=key+' '+createHash('sha256').update(fs.readFileSync(snapshot)).digest('hex');
   const state=states.get(name);
   if(state.catalog===digest&&listed.has(key))return;
   await bucket.put(key,snapshot);state.catalog=digest;
   const old=[...new Set([...listed.keys(),key])].filter(k=>k.startsWith('catalog/')).sort().slice(0,-CATALOG_COPIES);
   for(const k of old)await bucket.remove(k);
  }finally{fs.rmSync(snapshot,{force:true});}
 }

 async function syncTarget(target){
  const {name,bucket,limit}=target,state=states.get(name);
  try{
   const listed=new Map((await bucket.list()).map(o=>[o.key,o.size]));
   const {keep,used}=plan(listed,limit);
   for(const key of listed.keys())if(key.startsWith('audio/')&&!keep.has(key))await bucket.remove(key);
   let copied=0;
   for(const song of keep.values()){
    if(song.local==null||listed.get(song.key)===song.local)continue;
    // The store may evict the file while earlier songs are still uploading.
    if(localSize(song.filename)==null)continue;
    await bucket.put(song.key,path.join(audioDir,song.filename));copied++;
   }
   await saveCatalog(target,listed);
   if(state.reachable===false)log(`s3archive ${name} is back`);
   if(copied)log(`s3archive ${name}: copied ${copied} song(s)`);
   Object.assign(state,{reachable:true,songs:keep.size,usedBytes:used,syncedAt:new Date(now()).toISOString()});
   return true;
  }catch(e){
   // Said once per outage, not on every retry.
   if(state.reachable!==false)log(`s3archive ${name} failed: ${e.message}`);
   state.reachable=false;
   return false;
  }
 }

 return {
  // One sync runs at a time. A call during a run asks for one more.
  sync(){
   again=true;
   running??=(async()=>{
    try{while(again){again=false;const deleted=db.prepare('SELECT video_id,filename FROM deleted_audio').all();let ok=true;for(const target of targets)if(!await syncTarget(target))ok=false;
     if(ok)for(const row of deleted)db.prepare('DELETE FROM deleted_audio WHERE video_id=? AND filename=?').run(row.video_id,row.filename);
    }}
    finally{running=null;}
   })();
   return running;
  },
  // The first archive that has the file, as {name, body}, or null.
  async restore(filename){
   for(const {name,bucket} of targets){
    try{const body=await bucket.get('audio/'+filename);if(body)return {name,body};}
    catch(e){log(`s3archive ${name} could not give ${filename}: ${e.message}`);}
   }
   return null;
  },
  status(){return targets.map(({name,limit})=>{const {catalog,...state}=states.get(name);return {name,limitBytes:limit,...state};});}
 };
}
