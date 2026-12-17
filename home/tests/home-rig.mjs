// Starts the real server.mjs on a free port with a throwaway data folder, and gives
// tests fake speakers and a fake clock server to talk to. Used by the tests that run
// HOME as a program.
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import http from 'node:http';
import dgram from 'node:dgram';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const homeDir=fileURLToPath(new URL('../',import.meta.url));
export const freePort=()=>new Promise((resolve,reject)=>{
  const probe=createServer();
  probe.on('error',reject);
  probe.listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>resolve(port));});
});

export async function startHome({clockPort=''}={}){
  const dir=await mkdtemp(join(tmpdir(),'home-test-'));
  const port=await freePort();
  const child=spawn(process.execPath,['server.mjs'],{cwd:homeDir,stdio:['ignore','pipe','pipe'],
    env:{...process.env,HOME_DATA_DIR:dir,HOME_PORT:String(port),NEXUS_STORE_URL:'',NEXUS_CLOCK_PROBE:clockPort?`127.0.0.1:${clockPort}`:''}});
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
  return {base,dir,output:()=>output,async stop(){
    child.kill();await exited;
    await rm(dir,{recursive:true,force:true}).catch(()=>{});
  }};
}

// Answers HOME's clock reads (NCLK1) with this process's own clock.
export function startClock(){
  return new Promise(resolve=>{
    const socket=dgram.createSocket('udp4');
    socket.on('message',(data,from)=>{
      const [name,version,t1]=data.toString().trim().split(/\s+/);
      if(name!=='NCLK1'||version!=='1')return;
      const now=process.hrtime.bigint();
      socket.send(`NCLK1 1 ${t1} ${now} ${now}`,from.port,from.address);
    });
    socket.bind(0,'127.0.0.1',()=>resolve({port:socket.address().port,stop:()=>socket.close()}));
  });
}

// A speaker's command and status addresses. It records every command it gets.
// fail.set('pause',1) makes the next pause answer with an error; Infinity makes
// every one fail.
export async function startSpeaker(){
  const commands=[],fail=new Map();
  const server=http.createServer((req,res)=>{
    const reply=(status,body)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(body));
    if(req.method==='GET'&&req.url==='/status')return reply(200,{adapter:{phase:'IDLE',epoch:0}});
    let raw='';
    req.on('data',chunk=>{raw+=chunk;});
    req.on('end',()=>{
      const {action,args}=JSON.parse(raw||'{}');
      commands.push({action,args});
      const left=fail.get(action)??0;
      if(left>0){fail.set(action,left-1);return reply(500,{ok:false,error:'forced failure'});}
      reply(200,{ok:true,ready:true,gain:1,applied:true});
    });
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const {port}=server.address();
  return {id:null,url:`http://127.0.0.1:${port}`,commands,fail,
    actions:()=>commands.map(c=>c.action),
    stop:()=>new Promise(done=>{server.closeAllConnections();server.close(done);})};
}

// An address nothing listens on: a speaker that is switched off.
export async function deadSpeakerUrl(){return `http://127.0.0.1:${await freePort()}`;}
