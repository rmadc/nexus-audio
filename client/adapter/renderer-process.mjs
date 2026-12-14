// One running renderer and its pipe protocol: one JSON object per line.
import {createInterface} from 'node:readline';

export const PROTOCOL=1;

export class RendererProcess {
 constructor(child,{now=()=>performance.now()}={}){
  this.child=child;this.now=now;this.nextId=0;this.waiting=new Map();
  this.state=null;this.telemetry=null;this.error='';this.peakMs=0;this.tracks=new Map();this.deviceReady=false;
  this.submitted=0;this.advancedAt=null;this.exitCode=undefined;this.requested=false;this.listeners=new Set();
  // Both pipes are always read: a full one would freeze the renderer. Its
  // console messages are not needed; failures are in logs/renderer-errors.log.
  child.stderr?.resume();
  child.stdin?.on('error',()=>{});
  createInterface({input:child.stdout}).on('line',line=>this.receive(line));
  this.exited=new Promise(resolve=>{
   const end=code=>{if(this.exitCode!==undefined)return;this.exitCode=code;
    for(const [,waiter] of this.waiting)waiter.reject(Error(this.error||`Renderer exited with code ${code}`));
    this.waiting.clear();resolve(code);this.changed();};
   child.on('exit',(code,signal)=>end(code??signal));
   child.on('error',error=>{this.error=error.message;end(-1);});
  });
 }
 get alive(){return this.exitCode===undefined;}
 changed(){for(const listener of this.listeners)listener();}
 receive(line){
  let message;try{message=JSON.parse(line);}catch{return;}
  if(message.type==='hello'){if(message.protocol!==PROTOCOL){this.error=`Renderer protocol ${message.protocol}, expected ${PROTOCOL}`;this.kill();}}
  else if(message.type==='state')this.state=message;
  else if(message.type==='deviceReady')this.deviceReady=true;
  else if(message.type==='trackReady')this.tracks.set(message.trackId,{ready:true});
  else if(message.type==='trackError')this.tracks.set(message.trackId,{ready:false,error:String(message.error||'Track failed')});
  // No output device for now: the renderer is reopening one, not stuck.
  else if(message.type==='waitingForDevice'){this.deviceReady=false;if(this.advancedAt!==null)this.advancedAt=this.now();}
  else if(message.type==='error')this.error=String(message.message);
  else if(message.type==='telemetry'){
   if(message.submittedFrames>this.submitted){this.submitted=message.submittedFrames;this.advancedAt=this.now();}
   // The largest error since the last report that HOME accepted.
   if(this.telemetry?.startHomeNs!==message.startHomeNs)this.peakMs=0;
   if(Math.abs(message.peakErrorMs)>Math.abs(this.peakMs))this.peakMs=message.peakErrorMs;
   this.telemetry=message;this.telemetryAt=this.now();
  }else if(message.type==='reply'){
   const waiter=this.waiting.get(message.id);if(!waiter)return;this.waiting.delete(message.id);
   message.ok?waiter.resolve():waiter.reject(Error(message.error||'Renderer refused the command'));
  }
  this.changed();
 }
 // Resolves when the renderer has applied the command.
 send(cmd,fields={},timeoutMs=2000){
  if(!this.alive)return Promise.reject(Error(this.error||'Renderer is not running'));
  const id=++this.nextId;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.waiting.delete(id);reject(Error(`Renderer did not answer ${cmd} in ${timeoutMs} ms`));},timeoutMs);
   this.waiting.set(id,{resolve:()=>{clearTimeout(timer);resolve();},reject:error=>{clearTimeout(timer);reject(error);}});
   this.child.stdin.write(`${JSON.stringify({id,cmd,...fields})}\n`);
  });
 }
 // Resolves true once check() holds, false at the deadline. Rejects on exit.
 until(check,timeoutMs){
  return new Promise((resolve,reject)=>{
   const finish=(settle,value)=>{clearTimeout(timer);this.listeners.delete(look);settle(value);};
   const look=()=>{if(!this.alive)finish(reject,Error(this.error||`Renderer exited with code ${this.exitCode}`));else if(check())finish(resolve,true);};
   const timer=setTimeout(()=>finish(resolve,false),timeoutMs);
   this.listeners.add(look);look();
  });
 }
 // Forced on every system: a renderer that hangs must not keep playing.
 kill(){this.requested=true;if(this.alive)this.child.kill('SIGKILL');}
 // Ends it: asked first, killed if it does not go. Its job object ends yt-dlp and ffmpeg.
 async quit(timeoutMs=1000){
  this.requested=true;if(!this.alive)return;
  this.send('quit',{},timeoutMs).catch(()=>{});
  let timer;const left=await Promise.race([this.exited.then(()=>true),new Promise(done=>{timer=setTimeout(done,timeoutMs,false);})]);
  clearTimeout(timer);
  if(!left){this.kill();await this.exited;}
 }
}
