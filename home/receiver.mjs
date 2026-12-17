// The YouTube receiver: starting it, keeping it running, tracing it, and the
// player behaviour that sits on top of it.
import {readFile,writeFile} from 'node:fs/promises';
import {DataStore,DefaultPlaylistRequestHandler,AUTOPLAY_MODES} from 'yt-cast-receiver';


// Trace session calls without logging receiver IDs, tokens, URLs or messages.
export function traceSessionLifecycle(Session, log, now=Date.now) {
 const active=new WeakMap();let serial=0;
 let windowStart=now(),written=0,suppressed=0;
 function record(line){
  const at=now();
  if(at-windowStart>=1000){if(suppressed)log(`receiver-session suppressed ${suppressed} lines`);windowStart=at;written=0;suppressed=0;}
  if(written<20){written++;log(line);}else suppressed++;
 }
 for(const method of ['begin','end']){
  const original=Session.prototype[method];
  Session.prototype[method]=function(...args){
   let state=active.get(this);if(!state){state={begin:0,end:0};active.set(this,state);}
   const id=++serial,client=this.client?.name||'unknown';
   const before={...state};state[method]++;
   record(`receiver-session ${client} ${method} #${id} start activeBegin=${before.begin} activeEnd=${before.end}`);
   const finish=outcome=>{state[method]--;record(`receiver-session ${client} ${method} #${id} ${outcome} activeBegin=${state.begin} activeEnd=${state.end}`);};
   try{return Promise.resolve(original.apply(this,args)).then(value=>{finish('returned');return value;},error=>{finish('failed');throw error;});}
   catch(error){finish('failed');throw error;}
  };
 }
 const send=Session.prototype.sendMessage;
 if(typeof send==='function')Session.prototype.sendMessage=function(messages,...args){
  const relevant=(Array.isArray(messages)?messages:[messages]).filter(message=>message?.name==='nowPlaying'||message?.name==='onStateChange');
  const names=relevant.map(message=>message.name),response=relevant.some(message=>message.AID!=null);
  if(!names.length)return send.call(this,messages,...args);
  const started=now();
  return Promise.resolve(send.call(this,messages,...args)).then(value=>{
   const elapsed=now()-started;if(elapsed>=500)record(`receiver-state-send ${names.join('+')} elapsedMs=${elapsed} sent=${value===true} response=${response}`);
   return value;
  },error=>{
   const elapsed=now()-started;record(`receiver-state-send ${names.join('+')} elapsedMs=${elapsed} failed`);throw error;
  });
 };
}

// Keeps the YouTube receiver running. yt-cast-receiver stops the receiver
// before it reports 'terminate' (for example when YouTube cannot be reached
// during an internet outage) and never starts it again. This starts it again,
// waiting longer after each failure, so casting returns after an outage.
export function keepReceiverRunning({receiver,log,onError,onStarted=()=>{},firstWaitMs=5000,maxWaitMs=300000,timers=globalThis,networkProbe,probeIntervalMs=5000}){
  let waitMs=firstWaitMs,timer=null,probeTimer=null,networkUnavailable=false,stopped=false,generation=0;
  function probeLater(){
    if(!networkProbe||probeTimer||!timer||stopped)return;
    probeTimer=timers.setTimeout(async()=>{
      probeTimer=null;
      try{
        await networkProbe();
        if(stopped||!timer)return;
        if(networkUnavailable){networkUnavailable=false;timers.clearTimeout(timer);timer=null;log('Network returned; retrying YouTube receiver','info');void start();return;}
      }catch{if(stopped||!timer)return;networkUnavailable=true;}
      probeLater();
    },probeIntervalMs);
    probeTimer?.unref?.();
  }
  function later(){
    if(timer||stopped)return;
    const wait=waitMs;waitMs=Math.min(waitMs*2,maxWaitMs);
    log(`YouTube receiver stopped; restarting in ${wait/1000} s`,'warn');
    timer=timers.setTimeout(()=>{timer=null;void start();},wait);
    probeLater();
  }
  async function start(){
    if(stopped)return false;
    const startedGeneration=generation;
    try{await receiver.start();}
    catch(e){onError(e);later();return false;}
    if(stopped||generation!==startedGeneration)return false;
    waitMs=firstWaitMs;networkUnavailable=false;if(probeTimer)timers.clearTimeout(probeTimer);probeTimer=null;
    onStarted();log('YouTube receiver running','info');return true;
  }
  receiver.on('terminate',()=>{generation++;later();});
  return {start,stop(){stopped=true;if(timer)timers.clearTimeout(timer);if(probeTimer)timers.clearTimeout(probeTimer);timer=null;probeTimer=null;}};
}

// Keep pairing and receiver failures independent while preserving /api/state's
// single error field. A pairing response cannot prove the receiver is running.

// "Failed to start YouTubeApp" hides the real reason in the cause chain.
const causeChain=e=>{const out=[];for(let c=e?.cause;c&&out.length<4;c=c.cause)out.push(`${c.name||'Error'}: ${String(c.message||c).slice(0,300)}`);return out.join(' <- ');};

export function createReceiverStatus({receiver,pairing,emit,log,timers,networkProbe,onStarted=()=>{}}){
 let code=null,receiverError=null,pairingError=null;
 receiver.on('error',e=>{receiverError=e.message;emit('error',{error:receiverError});});
 receiver.on('terminate',e=>{code=null;receiverError=e.message;emit('terminated',{error:receiverError});});
 const keeper=keepReceiverRunning({receiver,log,timers,networkProbe,
  onError:e=>{code=null;receiverError=e.message;emit('startup-error',{error:receiverError,cause:causeChain(e)});},
  onStarted:()=>{pairing.start();onStarted();if(receiverError!==null){receiverError=null;emit('receiver-ready');}},
 });
 pairing.on('response',v=>{code=String(v).replace(/\D/g,'').replace(/(.{3})/g,'$1 ').trim();pairingError=null;emit('pairing-ready');});
 pairing.on('error',e=>{pairingError=e.message;emit('pairing-error',{error:pairingError});});
 return {get code(){return code;},get error(){return receiverError||pairingError;},start:()=>keeper.start(),stop:()=>keeper.stop()};
}

// Stops HOME without telling YouTube. receiver.stop() would end the cast session,
// so the phone would drop it; leaving the session alone lets a restarted HOME,
// which keeps the same screen ID, be found again. The speakers are stopped here
// because nothing else does it. The process has to be ended: the receiver still
// holds its connections to YouTube open.
export function createShutdown({stopTimers,stopSpeakers,closeServer,exit,waitMs=4000}){
  let closing=false;
  return async function shutdown(){
    if(closing)return;closing=true;
    stopTimers();
    let timer;
    const limit=new Promise(done=>{timer=setTimeout(done,waitMs);});
    try{await Promise.race([stopSpeakers(),limit]);}catch{}
    clearTimeout(timer);
    closeServer();
    exit(0);
  };
}

// yt-cast-receiver acts on Pause only when its player is already PLAYING, so a
// Pause sent while a song was starting or resuming was lost.
export function pauseWhileStarting(Base,{statuses,isStarting}){
  return class extends Base{
    async pause(AID){
      if(this.status===statuses.PLAYING||!isStarting())return super.pause(AID);
      this.pausedWhileStarting=true;
      if(!await this.doPause())return false;
      await this.notifyExternalStateChange(statuses.PAUSED);
      return true;
    }
    async play(video,position,AID){
      this.pausedWhileStarting=false;
      const result=await super.play(video,position,AID);
      // The library still reports PLAYING when the interrupted start returns.
      if(this.pausedWhileStarting)await this.notifyExternalStateChange(statuses.PAUSED);
      return result;
    }
    resume(AID){this.pausedWhileStarting=false;return super.resume(AID);}
  };
}

// Queue changes can precede Player.play(): don't attach the previous track's
// position or duration to the new queue entry while stop/loading is emitted.
export function pendingSong(current,requested,playingId){
 if(!current||current.id===playingId)return null;
 return {id:current.id,position:requested?.id===current.id?requested.position:0};
}

// Capture only the first few state updates after a track request. Song IDs and
// numeric positions are useful for diagnosing stale phone displays; payloads,
// account data and receiver session IDs are deliberately excluded.
export function tracePlayerState(player,{log=console.log,now=Date.now,windowMs=15000,maxEvents=25}={}){
 let until=null,count=0;
 player.on('state',({current})=>{
  if(until===null||now()>until||count>=maxEvents||!current)return;
  count++;
  const song=current.queue?.current;
  log(`receiver-player-state ${JSON.stringify({videoId:song?.id||null,queuePosition:song?.context?.index??null,position:current.position,status:current.status})}`);
 });
 return {begin(){until=now()+windowMs;count=0;}};
}

// The receiver's pairing data, one JSON file per key in the state folder.
export class Store extends DataStore {
  constructor(dir){super();this.dir=dir;}
  async get(key){try{return JSON.parse(await readFile(new URL(`${encodeURIComponent(key)}.json`,this.dir),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
  async set(key,value){await writeFile(new URL(`${encodeURIComponent(key)}.json`,this.dir),JSON.stringify(value),{mode:0o600});}
  async clear(){throw Error('Delete pairing state manually with HOME stopped');}
}

// Uses the queue it already has for the song before and after, and asks YouTube
// only at the end of an autoplay queue.
export class HomePlaylistRequestHandler extends DefaultPlaylistRequestHandler {
  async getPreviousNextVideos(target,playlist){
    const ids=playlist.videoIds;
    const index=target.context?.index;
    if(!Number.isInteger(index)||index<0||index>=ids.length||ids[index]!==target.id){
      console.log('HOME trace:',JSON.stringify({event:'playlist-local-fastpath-fallback',reason:'queue-index-mismatch',at:Date.now()}));
      return super.getPreviousNextVideos(target,playlist);
    }
    const localVideoAt=(position)=>({id:ids[position],client:target.client,context:{...target.context,index:position}});
    const previous=index>0?localVideoAt(index-1):null;
    if(index+1<ids.length){
      console.log('HOME trace:',JSON.stringify({event:'playlist-local-fastpath',at:Date.now(),queuePosition:index}));
      return {previous,next:localVideoAt(index+1)};
    }
    if(playlist.autoplayMode===AUTOPLAY_MODES.ENABLED){
      console.log('HOME trace:',JSON.stringify({event:'playlist-autoplay-boundary-lookup',at:Date.now(),queuePosition:index}));
      const remote=await super.getPreviousNextVideos(target,playlist);
      return {previous,next:remote.next||null};
    }
    console.log('HOME trace:',JSON.stringify({event:'playlist-queue-end',at:Date.now(),queuePosition:index}));
    return {previous,next:null};
  }
}
