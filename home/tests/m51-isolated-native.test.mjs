import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createNativeGroup} from '../home-native-group.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
test('real HOME runtime includes local clock calibration and native opt-in',()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-m51-'));try{
 const out=path.join(temp,'home');const r=spawnSync(process.execPath,[path.join(root,'build-runnable-home.mjs'),out],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);const server=fs.readFileSync(path.join(out,'server.mjs'),'utf8');
 assert.match(server,/NEXUS_NATIVE_CLOCK_CALIBRATE/);assert.ok(fs.existsSync(path.join(out,'native-clock-alignment.mjs')));
 const cfg=spawnSync(process.execPath,[path.join(root,'configure-isolated-native.mjs'),out,'192.168.1.37','192.168.1.35'],{encoding:'utf8'});
 assert.equal(cfg.status,0,cfg.stderr);assert.equal(JSON.parse(fs.readFileSync(path.join(out,'home-config.json'))).clients.length,2);
 const repeated=spawnSync(process.execPath,[path.join(root,'configure-isolated-native.mjs'),out,'192.168.1.37','192.168.1.35'],{encoding:'utf8'});assert.notEqual(repeated.status,0);
 }finally{fs.rmSync(temp,{recursive:true,force:true})}
});
test('native group translates shared HOME epoch using per-client clock offsets',async()=>{
 const sent=[];const clients=[{id:'INTEL'},{id:'THINKPAD'}];
 const backends={resolve:async()=>({family:'native-audio',commands:{prepare:true,startAt:true,stop:true,volume:true}}),dispatch:async(c,action,args)=>{sent.push({id:c.id,action,args});return action==='prepare'?{ok:true,ready:true}:{ok:true}}};
 const clock=()=>1000;const group=createNativeGroup({backends,clock,calibrateClientClock:async c=>({offsetMs:c.id==='THINKPAD'?50:0})});
 const r=await group.start({clients,videoId:'DpNa6b61daw',epoch:5});assert.equal(r.at,3500);
 assert.deepEqual(sent.filter(x=>x.action==='startAt').map(x=>x.args.at),[3500,3550]);
});
