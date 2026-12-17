import fs from 'node:fs';
import path from 'node:path';
export const LIMIT_BYTES=2*1024**3;
export function usedBytes(audioDir){return fs.readdirSync(audioDir,{withFileTypes:true}).filter(x=>x.isFile()).reduce((n,x)=>n+fs.statSync(path.join(audioDir,x.name)).size,0);}
// Eviction keeps a song's row, so only rows that still have a file count.
export function storeStats(db,audioDir,limit=LIMIT_BYTES){
 const songs=db.prepare('SELECT filename FROM songs').all().filter(row=>fs.existsSync(path.join(audioDir,row.filename))).length;
 return {songs,usedBytes:usedBytes(audioDir),limitBytes:limit};
}
// The stored songs for the dashboard, most recently played first. A song that was
// never played is placed by the time it was added.
export function storeSongs(db,audioDir){
 return db.prepare(`SELECT s.video_id,s.title,s.artist,s.artwork_url,s.duration,s.filename,s.added_at,l.loudness_db,COALESCE(pref.sticky,0) AS sticky,
 COUNT(p.event_id) AS plays,MAX(p.played_at) AS last_played
 FROM songs s LEFT JOIN play_events p ON p.video_id=s.video_id LEFT JOIN song_preferences pref ON pref.video_id=s.video_id LEFT JOIN loudness l ON l.video_id=s.video_id GROUP BY s.video_id
 ORDER BY COALESCE(MAX(p.played_at),s.added_at) DESC,s.video_id`).all().flatMap(row=>{
  let size;try{size=fs.statSync(path.join(audioDir,row.filename)).size;}catch(e){if(e.code==='ENOENT')return [];throw e;}
  return [{videoId:row.video_id,title:row.title,artist:row.artist,artworkUrl:row.artwork_url,duration:row.duration,sizeBytes:size,addedAt:row.added_at,plays:row.plays,lastPlayedAt:row.last_played,loudnessDb:row.loudness_db,sticky:!!row.sticky}];
 });
}
export function lockWriter(dir){
 const file=path.join(dir,'.writer-lock');const fd=fs.openSync(file,'wx');fs.writeFileSync(fd,String(process.pid));fs.closeSync(fd);
 return ()=>{try{fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}};
}
// Higher means less worth keeping: long unplayed and seldom played.
export function staleness(row,now=Date.now()){
 const age=Math.max(0,now-(Date.parse(row.last_played||row.added_at)||now));
 return age/(1+Math.log2(1+row.plays));
}
// Every song with what ranks it: when it was added and last played, how often, and
// whether it is kept for good.
export function rankingRows(db){
 return db.prepare(`SELECT s.video_id,s.filename,s.added_at,COALESCE(pref.sticky,0) AS sticky,COUNT(p.event_id) AS plays,MAX(p.played_at) AS last_played
 FROM songs s LEFT JOIN play_events p ON p.video_id=s.video_id LEFT JOIN song_preferences pref ON pref.video_id=s.video_id GROUP BY s.video_id`).all();
}
// Prefer recently played and frequently played songs. Never delete metadata or
// history; a missing file is a cache miss and may be downloaded again later.
export function makeRoom({db,audioDir,protectedIds,needed,used,limit=LIMIT_BYTES,now=Date.now()}){
 if(used+needed<=limit)return used;
 const rows=rankingRows(db);
 const candidates=rows.filter(row=>!protectedIds.has(row.video_id)).map(row=>({...row,score:staleness(row,now)}))
  .sort((a,b)=>a.sticky-b.sticky||b.score-a.score||a.video_id.localeCompare(b.video_id));
 for(const row of candidates){
  if(used+needed<=limit)break;
  const file=path.join(audioDir,row.filename);
  try{const size=fs.statSync(file).size;fs.unlinkSync(file);used=Math.max(0,used-size);}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 if(used+needed>limit)throw Error('Song store is full; remaining files are protected or untracked');
 return used;
}
