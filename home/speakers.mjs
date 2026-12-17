// The speakers: what HOME knows about each, how commands reach them, the shared
// clock, volume and loudness, and the settings that go to every speaker.
import dgram from 'node:dgram';

// What HOME knows about each speaker: whether it answers, and what its adapter
// says it is doing. Commands and status polls write it; everything that sends to
// a speaker reads it.
export function createSpeakerState(){
  const speakers=new Map();
  const of=id=>{
    let s=speakers.get(id);
    if(!s){s={reachable:true,missed:false,adapter:null};speakers.set(id,s);}
    return s;
  };
  return Object.freeze({
    // The reply to a command, or the lack of one.
    answered(id,ok){of(id).reachable=ok;},
    // One status poll, null when it failed. True when the speaker is back after
    // a failed poll.
    polled(id,status){
      const s=of(id),back=Boolean(status)&&s.missed;
      s.reachable=Boolean(status);s.missed=!status;s.adapter=status?.adapter||null;
      return back;
    },
    reachable:id=>of(id).reachable,
    // Whether the adapter is already playing this playback.
    playing(id,epoch){const a=of(id).adapter;return a?.phase==='PLAYING'&&a.epoch===epoch;},
  });
}

// Later commands queue behind a pause, stop or volume change, so one dead speaker
// must not hold up the rest. A speaker that did not answer last time is still
// sent the command, but HOME does not wait for it.

export function createSpeakerWait(state=createSpeakerState()){
 const {answered,reachable}=state;
 function settle(clients,send){
  // With nobody else to hear from, wait: one of them may be back.
  const others=clients.some(c=>reachable(c.id));
  return Promise.allSettled(clients.map(c=>{
   const skip=others&&!reachable(c.id),sent=send(c);
   if(!skip)return sent;
   sent.catch(()=>{});
   return Promise.reject(Error(`${c.id} did not answer last time`));
  }));
 }
 return Object.freeze({answered,settle});
}

// Runs playback commands one at a time. A task that throws goes to onError and
// never rejects the returned promise: most callers do not await it, and an
// unhandled rejection would end the HOME process.
export function createDispatchQueue(){
  let tail=Promise.resolve();
  return (task,onError)=>{tail=tail.then(task).catch(onError);return tail;};
}

// The clock server's current time. HOME schedules every start on it, so all
// speakers get the same number and none of them converts it.

// One NCLK1 exchange: the server's offset from this process's clock, and the round trip.
function sample(host,port,timeoutMs){
  return new Promise((resolve,reject)=>{
    const socket=dgram.createSocket('udp4'),t1=process.hrtime.bigint();
    const finish=(error,value)=>{clearTimeout(timer);try{socket.close();}catch{}error?reject(error):resolve(value);};
    const timer=setTimeout(()=>finish(Error(`no clock reply in ${timeoutMs} ms`)),timeoutMs);
    socket.on('error',e=>finish(e));
    socket.on('message',data=>{
      const t4=process.hrtime.bigint();
      const parts=data.toString().trim().split(/\s+/);
      if(parts[0]!=='NCLK1'||parts[1]!=='1'||parts[2]!==String(t1)||parts.length!==5)return;
      const t2=BigInt(parts[3]),t3=BigInt(parts[4]);
      finish(null,{offsetNs:((t2-t1)+(t3-t4))/2n,rttNs:(t4-t1)-(t3-t2)});
    });
    socket.send(`NCLK1 1 ${t1}`,port,host,e=>{if(e)finish(e);});
  });
}

export async function readClockNs(host,port,{samples=3,timeoutMs=500}={}){
  const results=await Promise.allSettled(Array.from({length:samples},()=>sample(host,port,timeoutMs)));
  const good=results.filter(r=>r.status==='fulfilled').map(r=>r.value).sort((a,b)=>Number(a.rttNs-b.rttNs));
  if(!good.length)throw Error(`Clock server unavailable: ${results[0].reason.message}`);
  return process.hrtime.bigint()+good[0].offsetNs;
}

// How much of a song a speaker holds in memory, one setting for all of them, in
// whole minutes: the current song behind and ahead of where it plays, and the
// next song loaded ahead of time.
export const DEFAULT_WINDOW=Object.freeze({behind:1,ahead:5,next:1});
export const WINDOW_LIMITS=Object.freeze({behind:[1,30],ahead:[1,60],next:[1,60]});

export function parseWindow(value){
 const window={};
 for(const [name,[least,most]] of Object.entries(WINDOW_LIMITS)){
  const minutes=value?.[name];
  if(!Number.isInteger(minutes)||minutes<least||minutes>most)throw Error(`Invalid window: ${name} is ${least} to ${most} minutes`);
  window[name]=minutes;
 }
 return window;
}

// What a speaker command carries about the window.
export function windowArgs(window,action){
 const ms=minutes=>minutes*60000;
 if(action==='prepare')return {window:{behindMs:ms(window.behind),aheadMs:ms(window.ahead)}};
 if(action==='preload')return {window:{behindMs:ms(window.behind),aheadMs:ms(window.next)}};
 if(action==='startAt')return {window:{aheadMs:ms(window.ahead)}};
 return {};
}

// The phone's volume is the master. Each speaker has a factor, 0 to 100 percent,
// and plays that share of it. Both run from 0 to 1, so the product never passes 1;
// the clamp only guards against a bad phone value.
export const speakerLevel=(master,factor)=>Math.max(0,Math.min(100,Math.round((Number(master)||0)*factor/100)));

// YouTube's loudness value for each song, asked from the song store, as the gain
// that brings the song to YouTube's target. Every speaker gets the same gain.
const LIMIT_DB=12;
export const gainFor=loudnessDb=>Number.isFinite(loudnessDb)?Math.min(LIMIT_DB,Math.max(-LIMIT_DB,-loudnessDb))||0:null;

export function createSongGains({storeUrl,request=fetch,keep=200}){
 const known=new Map();
 // Resolves to the gain in dB, or null when the store cannot tell.
 return videoId=>{
  if(!storeUrl)return Promise.resolve(null);
  if(!known.has(videoId)){
   const asked=(async()=>{
    const reply=await request(new URL(`/songs/${videoId}/loudness`,storeUrl),{signal:AbortSignal.timeout(30000)});
    return reply.ok?gainFor((await reply.json()).loudnessDb):null;
   })().catch(()=>null);
   known.set(videoId,asked);
   // An unknown value is asked again next time.
   void asked.then(gain=>{if(gain===null)known.delete(videoId);});
   if(known.size>keep)known.delete(known.keys().next().value);
  }
  return known.get(videoId);
 };
}

// The speakers load the next song only once the song store has it, so that it
// comes from YouTube once. A store that cannot be reached, or does not have the
// song in time, does not hold them back: they then fetch it themselves.
//   'stored'      the store has it
//   'unreachable' the store did not answer
//   'late'        the store answered but did not have it within the limit
//   'stale'       the song is no longer wanted
export async function waitForStore({has,wanted,limitMs=60000,everyMs=2000,now=Date.now,
 sleep=ms=>new Promise(done=>setTimeout(done,ms).unref())}){
 const until=now()+limitMs;
 while(wanted()){
  let found;
  try{found=await has();}catch{return wanted()?'unreachable':'stale';}
  if(!wanted())break;
  if(found)return 'stored';
  if(now()>=until)return 'late';
  await sleep(everyMs);
 }
 return 'stale';
}

// The parts of an adapter's /status reply that are worth an event when they change.
export function describeSpeaker(status){
  const adapter=status?.adapter?.phase||'?';
  const error=status?.renderer?.error;
  return {
    text:`adapter ${adapter}, renderer ${status?.renderer?.alive?'running':'not running'}${error?`: ${error}`:''}`,
    level:error||adapter==='ERROR'?'error':'info',
  };
}

// One NCLK1 request. Resolves with the round trip in ms, or rejects.
export const pingClockServer=async(host,port,timeoutMs=1500)=>Number((await sample(host,port,timeoutMs)).rttNs)/1e6;

// Polls every speaker and the clock server. Rounds never overlap per target.
export function startMonitor({log,clients,clockAddress,intervalMs=3000,slowMs=1500,timeoutMs=8000,fetcher=fetch,ping=pingClockServer,onPoll=()=>{}}){
  const busy=new Set();
  const once=(key,work)=>{if(busy.has(key))return;busy.add(key);void work().finally(()=>busy.delete(key));};
  async function speaker(c){
    const started=Date.now();
    try{
      const reply=await fetcher(`${c.url}/status`,{signal:AbortSignal.timeout(timeoutMs)});
      if(!reply.ok)throw Error(`HTTP ${reply.status}`);
      const status=await reply.json(),took=Date.now()-started,summary=describeSpeaker(status);
      log.change(`reach:${c.id}`,c.id,'adapter reachable');
      onPoll(c,status);
      if(status.renderer)log.change(`state:${c.id}`,c.id,summary.text,summary.level);
      if(status.lastExit)log.change(`exit:${c.id}`,c.id,`ADAPTER CRASHED and was restarted: ${status.lastExit}`,'error');
      if(took>=slowMs)log.add(c.id,`slow status reply: ${took} ms`,'warn');
    }catch(e){
      log.change(`reach:${c.id}`,c.id,`adapter unreachable: ${e.name==='TimeoutError'?`no reply in ${timeoutMs} ms`:e.cause?.code||e.message}`,'error');
      onPoll(c,null);
    }
  }
  async function clock(){
    try{
      const rtt=await ping(clockAddress.host,clockAddress.port);
      log.change('clock','CLOCK','clock server answering');
      if(rtt>=50)log.add('CLOCK',`slow reply: ${Math.round(rtt)} ms`,'warn');
    }catch(e){log.change('clock','CLOCK',`clock server not answering: ${e.message}`,'error');}
  }
  const tick=()=>{
    for(const c of clients())once(c.id,()=>speaker(c));
    if(clockAddress)once('CLOCK',clock);
  };
  tick();
  const timer=setInterval(tick,intervalMs);timer.unref?.();
  return ()=>clearInterval(timer);
}
