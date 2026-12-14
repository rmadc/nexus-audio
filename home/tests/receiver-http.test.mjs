import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

const source=dirname(dirname(fileURLToPath(import.meta.url)));
async function unusedPort(){
 const server=createServer();await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;
}
test('real HOME state keeps receiver and pairing failures independent',async(t)=>{
 const dir=await mkdtemp(join(tmpdir(),'nexus-receiver-test-'));
 let child;
 t.after(async()=>{
  if(child&&child.exitCode===null&&child.signalCode===null){child.kill();await new Promise(resolve=>child.once('exit',resolve));}
  await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 });
 await cp(source,dir,{recursive:true,filter:path=>!['node_modules','tests','.home-state','home-config.json'].includes(basename(path))});
 const pkg=join(dir,'node_modules','yt-cast-receiver');
 await mkdir(join(pkg,'lib','app'),{recursive:true});
 await writeFile(join(pkg,'package.json'),JSON.stringify({name:'yt-cast-receiver',type:'module',main:'index.js'}));
 await writeFile(join(pkg,'index.js'),`
 import {EventEmitter} from 'node:events';
 export class Player extends EventEmitter { constructor(){super();this.queue={getState:()=>({}),updateByMessage:async()=>{}};} }
 export class DataStore { setLogger(){} }
 export class DefaultLogger { setLevel(){} }
 export class DefaultPlaylistRequestHandler {}
 export const AUTOPLAY_MODES={ENABLED:1}, PLAYER_STATUSES={PLAYING:1,PAUSED:2};
 `);
 await writeFile(join(pkg,'lib','app','Session.js'),`export default class Session { async begin(){} async end(){} }`);
 await writeFile(join(pkg,'lib','app','YouTubeApp.js'),`
 import {EventEmitter} from 'node:events';
 export default class YouTubeApp extends EventEmitter {
  constructor(){super();this.connectedSenders=[];this.pairing=new EventEmitter();
   this.pairing.start=()=>this.pairing.emit('response','123456789');this.pairing.stop=()=>{};
   process.on('message',m=>{if(m==='terminate')this.emit('terminate',Error('receiver down'));
    if(m==='pairing-response')this.pairing.emit('response','123456789');
    if(m==='pairing-error')this.pairing.emit('error',Error('pairing down'));
    if(m==='restore-sender')this.connectedSenders=[{}];});
  }
  getPairingCodeRequestService(){return this.pairing;}
  async start(){} async stop(){}
 }
 `);
 const port=await unusedPort();
 child=spawn(process.execPath,[join(dir,'server.mjs')],{cwd:dir,env:{...process.env,HOME_PORT:String(port),HOME_DATA_DIR:join(dir,'data'),NEXUS_CLOCK_PROBE:''},stdio:['ignore','ignore','pipe','ipc']});
 let stderr='';child.stderr.on('data',data=>{stderr+=data;});
 async function state(){return (await fetch(`http://127.0.0.1:${port}/api/state`)).json();}
 async function until(predicate,timeout=3000){
  const end=Date.now()+timeout;let last;
  while(Date.now()<end){try{last=await state();if(predicate(last))return last;}catch{}await delay(30);}
  assert.fail(`HOME did not reach expected state: ${JSON.stringify(last)} ${stderr}`);
 }
 await until(s=>s.pairingCode&&!s.error);
 child.send('terminate');await until(s=>s.error==='receiver down');
 child.send('pairing-response');await delay(100);
 assert.equal((await state()).error,'receiver down');
 child.send('pairing-error');await delay(100);
 // A successful retry starts pairing again; the mock immediately returns a
 // fresh code, clearing the earlier pairing error.
 await until(s=>s.error===null&&s.pairingCode,7000);
 child.send('restore-sender');child.send('terminate');
 await until(s=>s.error==='receiver down');
 await until(s=>s.error===null&&s.phoneCount===1,7000);
 const invalid=await fetch(`http://127.0.0.1:${port}/api/clients`,{method:'PUT',body:'secret-body is not JSON'});
 assert.equal(invalid.status,400);assert.equal((await invalid.json()).error,'Invalid JSON body');
 const missing=await fetch(`http://127.0.0.1:${port}/missing?token=secret-query`);
 assert.equal(missing.status,404);
 for(let i=0;i<30&&!stderr.includes('"path":"/missing"');i++)await delay(20);
 const failures=stderr.split('\n').filter(line=>line.startsWith('HOME request failure:')).map(line=>JSON.parse(line.slice('HOME request failure:'.length)));
 assert.deepEqual(failures.map(({method,path,status})=>({method,path,status})),[
  {method:'PUT',path:'/api/clients',status:400},{method:'GET',path:'/missing',status:404}
 ]);
 assert.notEqual(failures[0].id,failures[1].id);
 assert.equal(failures[0].causes[0].name,'SyntaxError');assert.match(failures[0].causes[0].stack,/Invalid JSON body/);
 assert.doesNotMatch(stderr,/secret-body|secret-query/);
 const log=await (await fetch(`http://127.0.0.1:${port}/api/log`)).json();
 assert.ok(log.events.some(e=>e.text.includes('PUT /api/clients failed (400): Invalid JSON body')));
});
