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
 }finally{server.kill();await new Promise(r=>server.once('exit',r));fs.rmSync(dir,{recursive:true,force:true});}
});
