// Starts the real server.mjs on a free port with a throwaway data folder, then asks
// every kind of address it answers. A change that breaks the startup or a route
// fails here, not on the speakers. It needs no network: the YouTube receiver
// cannot reach YouTube here, and nothing in these checks depends on it.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const homeDir=fileURLToPath(new URL('../',import.meta.url));
const freePort=()=>new Promise((resolve,reject)=>{
  const probe=createServer();
  probe.on('error',reject);
  probe.listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>resolve(port));});
});

async function startHome(){
  const dir=await mkdtemp(join(tmpdir(),'home-startup-'));
  const port=await freePort();
  const child=spawn(process.execPath,['server.mjs'],{cwd:homeDir,stdio:['ignore','pipe','pipe'],
    env:{...process.env,HOME_DATA_DIR:dir,HOME_PORT:String(port),NEXUS_STORE_URL:'',NEXUS_CLOCK_PROBE:''}});
  let output='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output=(output+chunk).slice(-4000);});
  const exited=new Promise(done=>child.once('exit',done));
  const base=`http://127.0.0.1:${port}`;
  const giveUp=Date.now()+20000;
  for(;;){
    if(child.exitCode!==null)throw Error(`HOME exited while starting: ${output.slice(-600)}`);
    try{if((await fetch(`${base}/api/state`,{signal:AbortSignal.timeout(1000)})).ok)break;}catch{}
    if(Date.now()>giveUp){child.kill();throw Error(`HOME did not answer in 20 s: ${output.slice(-600)}`);}
    await new Promise(done=>setTimeout(done,100));
  }
  return {base,dir,async stop(){
    child.kill();await exited;
    await rm(dir,{recursive:true,force:true}).catch(()=>{});
  }};
}

let home;
before(async()=>{home=await startHome();});
after(async()=>{await home?.stop();});

const get=path=>fetch(home.base+path,{signal:AbortSignal.timeout(5000)});
const send=(method,path,body,headers={})=>fetch(home.base+path,{method,signal:AbortSignal.timeout(5000),
  headers:{'content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
const foreign={origin:'http://other-site.test'};

test('serves each dashboard file with its content type and size',async()=>{
  const files={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css'],
    '/favicon-heart-32.png':['favicon-heart-32.png','image/png'],'/manifest.webmanifest':['manifest.webmanifest','application/manifest+json'],
    '/icon-192.png':['icon-192.png','image/png'],'/icon-512.png':['icon-512.png','image/png']};
  for(const [url,[file,type]] of Object.entries(files)){
    const reply=await get(url);
    assert.equal(reply.status,200,url);
    assert.ok(reply.headers.get('content-type').startsWith(type),`${url} is ${reply.headers.get('content-type')}`);
    assert.equal(reply.headers.get('cache-control'),'no-store',url);
    const bytes=Buffer.from(await reply.arrayBuffer());
    assert.equal(bytes.length,(await stat(join(homeDir,'ui',file))).size,`${url} size`);
  }
});

test('only the dashboard page carries the content security policy',async()=>{
  assert.match((await get('/')).headers.get('content-security-policy')||'',/default-src 'self'/);
  assert.equal((await get('/app.js')).headers.get('content-security-policy'),null);
});

test('/api/state describes an idle HOME with nothing configured',async()=>{
  const state=await (await get('/api/state')).json();
  assert.equal(state.ok,true);
  assert.deepEqual(state.audioWindow,{behind:1,ahead:5,next:1});
  assert.deepEqual(state.clients,[]);
  assert.equal(state.playback.paused,true);
  assert.equal(state.playback.videoId,null);
  assert.equal(state.phoneCount,0);
  for(const key of ['groupHealth','syncMonitor','revision','started'])assert.ok(key in state,key);
});

test('/api/log lists events, and only those after a given number',async()=>{
  const all=await (await get('/api/log')).json();
  assert.ok(all.events.some(e=>e.text==='HOME started'));
  const later=await (await get(`/api/log?after=${all.last}`)).json();
  assert.deepEqual(later.events,[]);
});

test('/api/versions lists HOME and the clock server',async()=>{
  const {devices}=await (await get('/api/versions')).json();
  assert.ok(devices.some(d=>d.id==='home'));
  assert.ok(devices.some(d=>d.id==='clock'));
});

test('without a song store, the store routes say so',async()=>{
  assert.deepEqual(await (await get('/api/store')).json(),{configured:false});
  assert.equal((await get('/api/store/songs')).status,404);
});

test('the track lookup rejects an ID that is not 11 characters',async()=>{
  assert.equal((await get('/api/track-info?id=bad')).status,400);
});

test('an unknown address is 404',async()=>{
  assert.equal((await get('/no-such-page')).status,404);
  assert.equal((await send('PUT','/api/no-such-route',{})).status,404);
});

test('every change from another site\'s page is refused with 403',async()=>{
  const changes=[['PUT','/api/volume',{level:50}],['PUT','/api/playback',{paused:true}],['PUT','/api/window',{behind:1,ahead:5,next:1}],
    ['PUT','/api/clients',{clients:[]}],['POST','/api/store/play',{videoId:'abcdefghijk'}],
    ['PUT','/api/store/songs/abcdefghijk/sticky',{sticky:true}],['DELETE','/api/store/songs/abcdefghijk']];
  for(const [method,path,body] of changes)assert.equal((await send(method,path,body,foreign)).status,403,`${method} ${path}`);
});

test('the master volume, play and pause and the song picker check what they are sent',async()=>{
  assert.equal((await send('PUT','/api/volume',{level:101})).status,400);
  assert.equal((await send('PUT','/api/volume',{level:'loud'})).status,400);
  assert.equal((await send('PUT','/api/playback',{paused:'yes'})).status,400);
  assert.equal((await send('POST','/api/store/play',{videoId:'x'})).status,400);
});

test('the audio window is checked, applied and kept',async()=>{
  assert.equal((await send('PUT','/api/window',{behind:0,ahead:5,next:1})).status,400);
  const reply=await send('PUT','/api/window',{behind:2,ahead:6,next:3});
  assert.equal(reply.status,200);
  assert.deepEqual((await reply.json()).audioWindow,{behind:2,ahead:6,next:3});
  assert.deepEqual((await (await get('/api/state')).json()).audioWindow,{behind:2,ahead:6,next:3});
  const saved=JSON.parse(await readFile(join(home.dir,'.home-state','audio-window.json'),'utf8'));
  assert.deepEqual(saved,{behind:2,ahead:6,next:3});
});

test('the speaker list is checked, saved to home-config.json and shown by /api/state',async()=>{
  const bad=[{clients:'none'},{clients:[{id:'a b',url:'http://127.0.0.1:9000',selected:false,delayMs:0}]},
    {clients:[{id:'A',url:'http://example.com:9',selected:false,delayMs:0}]},
    {clients:[{id:'A',url:'http://127.0.0.1:9000',selected:false,delayMs:20000}]},
    {clients:[{id:'A',url:'http://127.0.0.1:9000',selected:false,delayMs:0,volumeScale:101}]}];
  for(const body of bad)assert.equal((await send('PUT','/api/clients',body)).status,400,JSON.stringify(body));
  const reply=await send('PUT','/api/clients',{clients:[{id:'TEST',url:'http://127.0.0.1:9000',selected:false,delayMs:40}]});
  assert.equal(reply.status,200);
  const [client]=(await (await get('/api/state')).json()).clients;
  assert.deepEqual(client,{id:'TEST',url:'http://127.0.0.1:9000',selected:false,delayMs:40,volumeScale:100,muted:false,balance:50});
  const saved=JSON.parse(await readFile(join(home.dir,'home-config.json'),'utf8'));
  assert.equal(saved.clients[0].id,'TEST');
  assert.equal((await send('PUT','/api/clients',{clients:[]})).status,200);
});

test('a speaker report from an unknown speaker is refused',async()=>{
  const reply=await send('POST','/api/observation',{clientId:'nobody',videoId:'abcdefghijk',epoch:1,sequence:1,event:'playing',position:0,duration:10});
  assert.equal(reply.status,403);
});

test('/api/events opens a stream whose first message is the state',async()=>{
  const controller=new AbortController();
  const reply=await fetch(`${home.base}/api/events`,{signal:controller.signal});
  assert.equal(reply.status,200);
  assert.ok(reply.headers.get('content-type').startsWith('text/event-stream'));
  const {value}=await reply.body.getReader().read();
  controller.abort();
  const text=Buffer.from(value).toString('utf8');
  assert.ok(text.startsWith('data: {'));
  assert.equal(JSON.parse(text.slice(6)).ok,true);
});

test('a song picked on the dashboard becomes the current one, and speaker reports move its position',async()=>{
  assert.equal((await send('POST','/api/store/play',{videoId:'abcdefghijk'})).status,202);
  let state;
  for(const giveUp=Date.now()+8000;;){
    state=await (await get('/api/state')).json();
    if(state.playback.videoId==='abcdefghijk'&&!state.playback.starting)break;
    assert.ok(Date.now()<giveUp,'the picked song never became current');
    await new Promise(done=>setTimeout(done,100));
  }
  // The speaker that reports is selected, but nothing is sent to it: no group is running.
  assert.equal((await send('PUT','/api/clients',{clients:[{id:'TEST',url:'http://127.0.0.1:9000',selected:true,delayMs:0}]})).status,200);
  const {epoch}=state.playback;
  const report=(extra={})=>send('POST','/api/observation',{clientId:'TEST',videoId:'abcdefghijk',epoch,sequence:1,event:'playing',position:12.5,duration:200,...extra});
  assert.equal((await report({videoId:'short'})).status,400);
  assert.equal((await report({event:'seeking'})).status,400);
  assert.deepEqual(await (await report({epoch:epoch-1})).json(),{ok:true,ignored:'stale-epoch'});
  assert.deepEqual(await (await report({videoId:'zzzzzzzzzzz'})).json(),{ok:true,ignored:'not-current'});
  assert.deepEqual(await (await report({sequence:2})).json(),{ok:true});
  assert.deepEqual(await (await report({sequence:2})).json(),{ok:true,ignored:'duplicate'});
  const after=(await (await get('/api/state')).json()).playback;
  assert.equal(after.duration,200);
  assert.equal(after.paused,false);
  assert.ok(after.position>=12.5&&after.position<20,`position ${after.position}`);
  assert.equal((await send('PUT','/api/clients',{clients:[]})).status,200);
});
