import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openStore} from '../store.mjs';
import {createProbe,parseProbe} from '../probe.mjs';
const id='abcdefghijk';
const page=value=>Buffer.from(JSON.stringify(value)).toString('base64');
const output=['[youtube] Extracting URL',page({responseContext:{padding:'x'.repeat(100)}}),
 page({playerConfig:{audioConfig:{perceptualLoudnessDb:-21.65,loudnessTargetLkfs:-14,padding:'x'.repeat(100)}}}),JSON.stringify({id,title:'Example'})].join('\n');
test('reads the metadata and the loudness from one lookup',()=>{
 assert.deepEqual(parseProbe(output),{id,title:'Example',loudnessDb:-7.65});
 assert.equal(parseProbe(JSON.stringify({id})).loudnessDb,null);
 assert.equal(parseProbe([page({streamingData:{adaptiveFormats:[{},{loudnessDb:2.5,padding:'x'.repeat(100)}]}}),JSON.stringify({id})].join('\n')).loudnessDb,2.5);
 assert.throws(()=>parseProbe('nothing'),/no metadata/);
});
test('keeps the loudness and shares a lookup that is running',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-probe-'));const db=openStore(dir);let calls=0;
 try{
  const store=createProbe({db,lookup:async()=>{calls++;return output;}});
  const [info,value]=await Promise.all([store.probe(id),store.loudness(id)]);
  assert.equal(info.title,'Example');assert.equal(value,-7.65);assert.equal(await store.loudness(id),-7.65);assert.equal(calls,1);
 }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
});
