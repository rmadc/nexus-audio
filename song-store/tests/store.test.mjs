import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {openStore} from '../store.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-store-'));
const env={...process.env,STORE_DATA_DIR:dir,STORE_PORT:'32139'};
const metadata=Buffer.from(JSON.stringify({id:'abcdefghijk',title:'Example',artist:'Artist',album:'Album',duration:100,thumbnail:'https://example.test/a',ext:'webm'})).toString('base64');
test('imports a single song and serves its bytes and metadata',async()=>{
 const imported=spawnSync(process.execPath,['song-store/import.mjs',metadata],{env,input:Buffer.from('test audio')});
 assert.equal(imported.status,0,imported.stderr.toString());
 const duplicate=spawnSync(process.execPath,['song-store/import.mjs',metadata],{env,input:Buffer.from('other')});assert.notEqual(duplicate.status,0);
 const partial=path.join(dir,'audio','zzzzzzzzzzz.partial');fs.writeFileSync(partial,'active');fs.writeFileSync(path.join(dir,'.writer-lock'),'busy');
 const busyMeta=Buffer.from(JSON.stringify({id:'zzzzzzzzzzz',ext:'webm'})).toString('base64');
 const busy=spawnSync(process.execPath,['song-store/import.mjs',busyMeta],{env,input:Buffer.from('other')});
 assert.notEqual(busy.status,0);assert.equal(fs.readFileSync(partial,'utf8'),'active');
 fs.unlinkSync(partial);fs.unlinkSync(path.join(dir,'.writer-lock'));

 const db=openStore(dir);const row=db.prepare('SELECT * FROM songs').get();db.close();
 assert.equal(row.artist,'Artist');assert.equal(row.album,'Album');
 const server=spawn(process.execPath,['song-store/server.mjs'],{env,stdio:'ignore'});
 try{
  let response;for(let i=0;i<30;i++){try{response=await fetch('http://127.0.0.1:32139/health');break;}catch{await new Promise(r=>setTimeout(r,100));}}
  assert.equal(response?.status,200);
  assert.equal((await fetch('http://127.0.0.1:32139/songs/abcdefghijk/audio',{method:'HEAD'})).status,200);
  assert.equal(await (await fetch('http://127.0.0.1:32139/songs/abcdefghijk/audio')).text(),'test audio');
  assert.equal((await (await fetch('http://127.0.0.1:32139/songs/abcdefghijk/metadata')).json()).title,'Example');
  assert.equal((await fetch('http://127.0.0.1:32139/songs/zzzzzzzzzzz/audio')).status,404);
  const event={eventId:'b61a3905-8e59-4a63-a50c-37e8df42473c',videoId:'abcdefghijk',playedAt:'2026-01-01T00:00:00.000Z',listenedSeconds:90};
  const post=()=>fetch('http://127.0.0.1:32139/plays',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(event)});
  assert.equal((await post()).status,200);assert.equal((await post()).status,200);
  const history=await (await fetch('http://127.0.0.1:32139/songs/abcdefghijk/plays')).json();
  const stats=await (await fetch('http://127.0.0.1:32139/stats')).json();
  assert.deepEqual(stats,{songs:1,usedBytes:10,limitBytes:2*1024**3});
  assert.equal(history.count,1);assert.equal(history.plays[0].listened_seconds,90);
  const songs=await (await fetch('http://127.0.0.1:32139/songs')).json();
  assert.equal(songs.length,1);
  const {addedAt,...song}=songs[0];
  assert.ok(Date.parse(addedAt));
  assert.deepEqual(song,{videoId:'abcdefghijk',title:'Example',artist:'Artist',artworkUrl:'https://example.test/a',duration:100,sizeBytes:10,plays:1,lastPlayedAt:'2026-01-01T00:00:00.000Z',loudnessDb:null,sticky:false});
  const loudnessDb=openStore(dir);loudnessDb.prepare('INSERT INTO loudness VALUES (?,?)').run('abcdefghijk',3.5);loudnessDb.close();
  assert.equal((await (await fetch('http://127.0.0.1:32139/songs')).json())[0].loudnessDb,3.5);
  const sticky=await fetch('http://127.0.0.1:32139/songs/abcdefghijk/sticky',{method:'PUT',body:JSON.stringify({sticky:true})});assert.equal(sticky.status,200);
  assert.equal((await (await fetch('http://127.0.0.1:32139/songs')).json())[0].sticky,true);
  assert.equal((await fetch('http://127.0.0.1:32139/songs/abcdefghijk',{method:'DELETE'})).status,200);
  assert.equal((await (await fetch('http://127.0.0.1:32139/songs')).json()).length,0);
  assert.equal((await (await fetch('http://127.0.0.1:32139/songs/abcdefghijk/plays')).json()).count,1);
  const bad=await fetch('http://127.0.0.1:32139/plays',{method:'POST',body:'{}'});assert.equal(bad.status,400);

 }finally{server.kill();await new Promise(r=>server.once('exit',r));fs.rmSync(dir,{recursive:true,force:true});}
});
