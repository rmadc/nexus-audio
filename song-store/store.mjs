import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const dataDir=process.env.STORE_DATA_DIR || '/data';
export const validId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{11}$/.test(id);
export function openStore(dir=dataDir){
 fs.mkdirSync(path.join(dir,'audio'),{recursive:true});
 const db=new DatabaseSync(path.join(dir,'library.sqlite'));
 db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS songs (
  video_id TEXT PRIMARY KEY, title TEXT, artist TEXT, album TEXT, duration REAL,
  artwork_url TEXT, filename TEXT NOT NULL, added_at TEXT NOT NULL
 ); CREATE TABLE IF NOT EXISTS play_events (
  event_id TEXT PRIMARY KEY, video_id TEXT NOT NULL, played_at TEXT NOT NULL,
  listened_seconds REAL NOT NULL
 ); CREATE TABLE IF NOT EXISTS loudness (
  video_id TEXT PRIMARY KEY, loudness_db REAL NOT NULL
 ); CREATE TABLE IF NOT EXISTS song_preferences (video_id TEXT PRIMARY KEY, sticky INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS deleted_audio (video_id TEXT PRIMARY KEY, filename TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS play_events_video_id ON play_events(video_id);
 `);
 return db;
}

// The extension a song's file gets, from yt-dlp's answer.
export const fileExt=info=>typeof info.ext==='string' && /^[a-z0-9]{1,6}$/.test(info.ext)?info.ext:'bin';

// Adds a song to the catalog, or replaces the row it already has.
export function saveSong(db,info,filename){
 db.prepare('INSERT INTO songs VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,artwork_url=excluded.artwork_url,filename=excluded.filename,added_at=excluded.added_at')
  .run(info.id,info.track||info.title||null,info.artist||null,info.album||null,Number.isFinite(info.duration)?info.duration:null,info.thumbnail||null,filename,new Date().toISOString());
}
