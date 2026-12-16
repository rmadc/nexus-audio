import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {dataDir,openStore,validId} from './store.mjs';
import {createCacheManager} from './cache-manager.mjs';
import {createProbe} from './probe.mjs';
import {storeStats,storeSongs} from './capacity.mjs';
import {createS3Archive} from './s3archive.mjs';
const db=openStore();
const songs=createProbe({db});
// The S3 library is loaded only when an archive is configured.
const targets=process.env.S3ARCHIVE_NAMES?(await import('./s3-bucket.mjs')).s3ArchiveTargets():[];
const archive=targets.length?createS3Archive({db,dataDir,targets}):null;
const cache=createCacheManager({db,dataDir,getMetadata:songs.probe,
 restore:archive&&archive.restore,onStored:()=>void archive?.sync()});
// Also on a timer, so an archive that was asleep catches up.
if(archive){void archive.sync();setInterval(()=>void archive.sync(),5*60000).unref();}
// Written into the release by deploy.ps1.
let buildVersion={};try{buildVersion=JSON.parse(fs.readFileSync(new URL('./version.json',import.meta.url),'utf8'));}catch{}
const server=http.createServer((req,res)=>{
 const pathname=new URL(req.url,'http://localhost').pathname;
 if(pathname==='/health' && req.method==='GET'){res.writeHead(200);return res.end('ok');}
 if(pathname==='/version' && req.method==='GET'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify(buildVersion));}
 if(pathname==='/stats' && req.method==='GET'){
  let body;try{body=JSON.stringify({...storeStats(db,path.join(dataDir,'audio')),...(archive&&{s3archives:archive.status()})});}catch(e){console.error(`stats: ${e.message}`);res.writeHead(500);return res.end();}
  res.writeHead(200,{'content-type':'application/json'});return res.end(body);
 }
 if(pathname==='/songs' && req.method==='GET'){
  let body;try{body=JSON.stringify(storeSongs(db,path.join(dataDir,'audio')));}catch(e){console.error(`songs: ${e.message}`);res.writeHead(500);return res.end();}
  res.writeHead(200,{'content-type':'application/json'});return res.end(body);
 }
 const manage=/^\/songs\/([A-Za-z0-9_-]{11})(?:\/(sticky))?$/.exec(pathname);
 if(manage && req.method==='PUT' && manage[2]==='sticky'){
  let body='';req.setEncoding('utf8');req.on('data',chunk=>{body+=chunk;if(body.length>1024)req.destroy();});
  req.on('end',()=>{let value;try{value=JSON.parse(body);}catch{res.writeHead(400);return res.end();}
   if(typeof value?.sticky!=='boolean'){res.writeHead(400);return res.end();}
   if(!db.prepare('SELECT 1 FROM songs WHERE video_id=?').get(manage[1])){res.writeHead(404);return res.end();}
   db.prepare('INSERT INTO song_preferences(video_id,sticky) VALUES (?,?) ON CONFLICT(video_id) DO UPDATE SET sticky=excluded.sticky').run(manage[1],Number(value.sticky));
   void archive?.sync();res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,sticky:value.sticky}));});return;
 }
 if(manage && req.method==='DELETE' && !manage[2]){
  const song=db.prepare('SELECT filename FROM songs WHERE video_id=?').get(manage[1]);
  if(!song){res.writeHead(404);return res.end();}
  if(cache.inUse(manage[1])){res.writeHead(409,{'content-type':'application/json'});return res.end(JSON.stringify({error:'Song is currently playing, queued, or being downloaded'}));}
  try{
   if(archive)db.prepare('INSERT INTO deleted_audio VALUES (?,?) ON CONFLICT(video_id) DO UPDATE SET filename=excluded.filename').run(manage[1],song.filename);
   fs.rmSync(path.join(dataDir,'audio',song.filename),{force:true});
   db.prepare('DELETE FROM song_preferences WHERE video_id=?').run(manage[1]);
   void archive?.sync();res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({ok:true,archivePending:!!archive}));
  }catch(e){console.error(`delete ${manage[1]}: ${e.message}`);res.writeHead(500);return res.end();}
 }
 if(pathname==='/cache' && req.method==='POST'){
  let body='';req.setEncoding('utf8');req.on('data',chunk=>{body+=chunk;if(body.length>1024)req.destroy();});
  req.on('end',()=>{let request;try{request=JSON.parse(body);}catch{res.writeHead(400);return res.end();}
   if(!request||!validId(request.current)||(request.next!=null&&!validId(request.next))){res.writeHead(400);return res.end();}
   cache.request(request.current,request.next);res.writeHead(202);res.end();});return;
 }
 if(pathname==='/plays' && req.method==='POST'){
  let body='';req.setEncoding('utf8');req.on('data',chunk=>{body+=chunk;if(body.length>4096)req.destroy();});
  req.on('end',()=>{
   let event;try{event=JSON.parse(body);}catch{res.writeHead(400);return res.end();}
   if(!event || typeof event.eventId!=='string' || !/^[a-f0-9-]{36}$/.test(event.eventId) || !validId(event.videoId) ||
      typeof event.playedAt!=='string' || !Number.isFinite(Date.parse(event.playedAt)) ||
      !Number.isFinite(event.listenedSeconds) || event.listenedSeconds<=0 || event.listenedSeconds>86400){res.writeHead(400);return res.end();}
   db.prepare('INSERT OR IGNORE INTO play_events VALUES (?,?,?,?)').run(event.eventId,event.videoId,event.playedAt,event.listenedSeconds);
   res.writeHead(200,{'content-type':'application/json'});return res.end('{\"ok\":true}');
  });return;
 }
 const history=/^\/songs\/([A-Za-z0-9_-]{11})\/plays$/.exec(pathname);
 if(history && req.method==='GET'){
  const plays=db.prepare('SELECT played_at,listened_seconds FROM play_events WHERE video_id=? ORDER BY played_at DESC').all(history[1]);
  res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({videoId:history[1],count:plays.length,plays}));
 }

 const loud=/^\/songs\/([A-Za-z0-9_-]{11})\/loudness$/.exec(pathname);
 if(loud && req.method==='GET'){
  // Answers for any song: a lookup runs when the value is not stored yet.
  songs.loudness(loud[1]).then(loudnessDb=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({videoId:loud[1],loudnessDb}));},
   e=>{console.error(`loudness ${loud[1]}: ${e.message.slice(-300)}`);res.writeHead(502);res.end();});return;
 }

 const match=/^\/songs\/([A-Za-z0-9_-]{11})\/(audio|metadata)$/.exec(pathname);
 if(!match || !validId(match[1]) || !['GET','HEAD'].includes(req.method)){res.writeHead(404);return res.end();}
 const song=db.prepare('SELECT songs.*,loudness.loudness_db FROM songs LEFT JOIN loudness USING (video_id) WHERE video_id=?').get(match[1]);
 if(!song){res.writeHead(404);return res.end();}
 if(match[2]==='metadata'){
  const body=JSON.stringify(song);res.writeHead(200,{'content-type':'application/json','content-length':Buffer.byteLength(body)});
  return res.end(req.method==='HEAD'?undefined:body);
 }
 const file=path.join(dataDir,'audio',song.filename);
 let stat;try{stat=fs.statSync(file);if(!stat.isFile())throw Error('not a file');}catch{res.writeHead(404);return res.end();}
 res.writeHead(200,{'content-type':({'webm':'audio/webm','m4a':'audio/mp4','mp3':'audio/mpeg','ogg':'audio/ogg','opus':'audio/ogg'})[path.extname(file).slice(1)]||'application/octet-stream','content-length':stat.size});
 if(req.method==='HEAD')return res.end();
 cache.streamStart(match[1]);res.once('close',()=>cache.streamEnd(match[1]));
 const stream=fs.createReadStream(file);stream.on('error',()=>res.destroy());stream.pipe(res);
});
server.listen(Number(process.env.STORE_PORT||32130),'0.0.0.0');
