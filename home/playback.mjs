// What is playing: choosing a song, keeping the queue, skipping songs that will
// not play, counting listening time and starting the group of speakers.
import {randomUUID} from 'node:crypto';

// Plays a song chosen on the dashboard. A song in the phone's queue is a jump in
// that queue. Any other song is a detour: it borrows the current song's place, so
// that the queue goes on after it.
export function pickSong(Base){
  return class extends Base{
    constructor(...args){
      super(...args);
      // A queue update from the phone drops a current song it does not list, and
      // the library then stops playback. Show it the interrupted song meanwhile.
      const update=this.queue.updateByMessage.bind(this.queue);
      this.queue.updateByMessage=async(message,client)=>{
        const resume=message.name==='updatePlaylist'&&this.onDetour()?this.detour.resume:null;
        if(!resume)return update(message,client);
        this.queue.setAsCurrent(resume);
        await update(message,client);
        if(!this.queue.current)return;
        this.detour.resume=this.queue.current;
        this.queue.setAsCurrent(this.detour.video);
      };
    }
    onDetour(){return !!this.detour&&this.queue.current?.id===this.detour.video.id;}
    async pick(videoId){
      await this.restoreQueue?.();
      const {current,id,videoIds}=this.queue;
      if(current?.id===videoId)return this.play(current,0);
      const index=videoIds.indexOf(videoId);
      if(id&&index>=0){
        const {ctt,params}=current?.context||{};
        this.detour=null;
        await this.queue.updateByMessage({name:'setPlaylist',payload:{listId:id,videoIds:videoIds.join(','),videoId,currentIndex:String(index),ctt,params}},current?.client);
        return this.play(this.queue.current,0);
      }
      const resume=this.onDetour()?this.detour.resume:current;
      const video={id:videoId,client:resume?.client,...(resume?.context&&{context:{...resume.context}})};
      this.detour=resume?{video,resume}:null;
      return this.play(video,0);
    }
    // Previous goes back to the interrupted song.
    previous(AID){return this.onDetour()?this.play(this.detour.resume,0,AID):super.previous(AID);}
    // A receiver restart keeps the phone's song, not the detour.
    reset(AID){if(this.onDetour())this.queue.setAsCurrent(this.detour.resume);this.detour=null;return super.reset(AID);}
  };
}

// A receiver restart (after a network outage) resets the library's player. The
// phone still believes its queue is loaded and sends only play, next or
// previous, which then did nothing. Keep the queue and put it back on demand.
export function keepQueue(Base,{position}){
  return class extends Base{
    // What it takes to put the queue back, as plain data; null without a queue.
    snapshot(){
      const {current,id,videoIds}=this.queue;
      if(!current||!id)return null;
      const {index,ctt,params}=current.context||{};
      return {client:current.client,position:position(),payload:{listId:id,videoIds:videoIds.join(','),videoId:current.id,currentIndex:String(index??Math.max(0,videoIds.indexOf(current.id))),ctt,params}};
    }
    reset(AID){
      this.kept=this.snapshot()||this.kept;
      return super.reset(AID);
    }
    // Returns the saved position when it put a queue back, otherwise null.
    async restoreQueue(){
      if(this.queue.current||!this.kept)return null;
      const {client,payload,position:at}=this.kept;
      this.kept=null;
      await this.queue.updateByMessage({name:'setPlaylist',payload},client);
      return at;
    }
    // After a restart of HOME: takes back a saved queue, and plays it when it
    // was playing. A queue the phone has sent meanwhile wins.
    async restart(kept,playing){
      if(this.queue.current||!kept)return false;
      this.kept=kept;
      if(!playing)return false;
      const at=await this.restoreQueue();
      return at===null?false:this.play(this.queue.current,at);
    }
    async resume(AID){
      const at=await this.restoreQueue();
      return at===null?super.resume(AID):this.play(this.queue.current,at,AID);
    }
    async next(AID){await this.restoreQueue();return super.next(AID);}
    async previous(AID){await this.restoreQueue();return super.previous(AID);}
  };
}

// A song no speaker can play (for example an age-restricted one) must not end
// playback: move on to the next. The cap keeps an outage, where every song
// fails, from running through the whole queue. A song that starts resets it.
export function createUnplayableSkipper({next,epoch,log,max=2,delayMs=1000,timers=globalThis}){
 let skipped=0;
 return {
  started(){skipped=0;},
  failed(){
   if(skipped>=max){log('no song would start; staying stopped','warn');return;}
   skipped++;
   const failedAt=epoch();
   // Wait for the library to report "stopped". Any newer command wins.
   timers.setTimeout(()=>{
    if(epoch()!==failedAt)return;
    log('song would not start; skipping to the next','warn');
    Promise.resolve(next()).catch(e=>log(`next song failed: ${e.message}`,'error'));
   },delayMs);
  },
 };
}

// A single HOME-owned listening session. Observations are accepted only from
// the current reporting speaker; a changed epoch, speaker, pause or seek resets the
// baseline so jumps and gaps cannot masquerade as listening time.
export function createListeningTracker({completed,now=()=>performance.now(),id=()=>randomUUID()}){
 let session=null,previous=null;
 return {
  start(videoId){session={videoId,key:id(),listened:0,duration:0,counted:false};previous=null;},
  break(){previous=null;},
  observe({videoId,epoch,clientId,position,duration,muted=false}){
   if(!session||session.videoId!==videoId||session.counted||!Number.isFinite(position)||position<0)return;
   if(Number.isFinite(duration)&&duration>0)session.duration=duration;
   const time=now();
   if(previous&&previous.epoch===epoch&&previous.clientId===clientId&&!previous.muted&&!muted){
    const elapsed=(time-previous.time)/1000,advance=position-previous.position;
    // Ignore long gaps, backward jumps and forward seeks. Allow small timing
    // jitter but never credit more than the actual elapsed time.
    if(elapsed>0&&elapsed<=5&&advance>0&&advance<=elapsed+0.35)
     session.listened+=Math.min(advance,elapsed);
   }
   previous={epoch,clientId,position,time,muted};
   if(session.duration>0&&session.listened>=session.duration*0.8){
    session.counted=true;
    completed({eventId:session.key,videoId,playedAt:new Date().toISOString(),listenedSeconds:session.listened});
   }
  }
 };
}

// One muted speaker does not mean the entire group is silent. Only count when at
// least one selected speaker has a recent unmuted observation and positive gain.
export function groupIsAudible(clients,timing,gains,epoch,now){
 return clients.some(client=>{
  const observation=timing[client.id]?.last;
  return observation?.epoch===epoch && now-observation.receivedAt>=0 && now-observation.receivedAt<3500 &&
   observation.muted===false && Number.isFinite(gains[client.id]) && gains[client.id]>0;
 });
}

// A reporting reference is a convenience for HOME's single position display,
// never a clock or playback authority. Any fresh participating speaker may
// become the reference; keep it stable until its reports go stale.
export function selectReference(current,incoming,reports,selected,epoch,now,maxAge=3500){
 const prior=reports[current]?.last;
 const fresh=selected.some(c=>c.id===current) && prior?.epoch===epoch &&
   now-prior.receivedAt>=0 && now-prior.receivedAt<maxAge && prior.event!=='ended';
 return fresh?current:incoming;
}

// Native Audio group start: each speaker starts as soon as it is ready.
// This module is side-effect-free until a caller explicitly invokes its methods.
// HOME sends a {level,muted} volume envelope to the native adapter.
// Numeric HOME client volumes are percentages, not normalized gains.
export function normalizeHomeVolume(value){
 const raw=typeof value==='number'?{level:value,muted:false}:value;
 if(!raw||typeof raw.level!=='number'||!Number.isFinite(raw.level)||raw.level<0||raw.level>100||typeof raw.muted!=='boolean')throw new GroupStartError('Invalid HOME volume');
 const balance=raw.balance??50;
 if(!Number.isInteger(balance)||balance<0||balance>100)throw new GroupStartError('Invalid balance');
 return {level:raw.level,muted:raw.muted,balance};
}
// Speakers play a song at 0 dB unless told otherwise.
const songGain=gainDb=>gainDb?{gainDb}:{};
export class GroupStartError extends Error {constructor(message,details={}){super(message);this.name='GroupStartError';this.details=details;}}
const distinct=clients=>Array.isArray(clients)&&clients.length>0&&clients.every(c=>typeof c?.id==='string'&&c.id.length>0)&&new Set(clients.map(c=>c.id)).size===clients.length;
export function createNativeGroup({send,clock=()=>Date.now(),startLeadMs=0,prepareTimeoutMs=120000,gainWaitMs=150,clockNs}={}){
 if(typeof send!=='function')throw new TypeError('Speaker sender required');
 if(typeof clockNs!=='function')throw new TypeError('Clock reader required');
 if(!Number.isFinite(startLeadMs)||startLeadMs<0||!Number.isFinite(prepareTimeoutMs)||prepareTimeoutMs<=0)throw new TypeError('Invalid timing');
 async function stopAll(clients){return Promise.allSettled(clients.map(c=>send(c,'stop',{})));}
 async function start({clients,videoId,epoch,position=0,volumeById={},fixedDelayMsById={},gainDb=null,stillCurrent=()=>true,onMember=()=>{},signal}){
  if(!distinct(clients))throw new GroupStartError('Group requires unique registered client IDs');
  if(typeof videoId!=='string'||!/^[\w-]{11}$/.test(videoId)||!Number.isSafeInteger(epoch))throw new GroupStartError('Invalid playback identity');
  if(!Number.isFinite(position)||position<0)throw new GroupStartError('Invalid start position');
  const members=[...clients],failed=[];let anchorPromise;
  const current=c=>{if(signal?.aborted||!stillCurrent(c))throw new GroupStartError('Playback changed');};
  const anchor=()=>anchorPromise||(anchorPromise=(async()=>{
   // A song gain that is not known by now is applied later, while it plays.
   let timer;const gain=await Promise.race([gainDb,new Promise(done=>{timer=setTimeout(done,gainWaitMs,null);})]);clearTimeout(timer);
   current();const startNs=(await clockNs())+BigInt(Math.round(startLeadMs*1e6));current();
   const at=clock()+startLeadMs;
   console.log('HOME native timing:',JSON.stringify({phase:'committing',at:clock(),scheduledAt:at}));
   return {startNs,at,gainDb:Number.isFinite(gain)?gain:0};
  })());
  const timed=(promise)=>new Promise((resolve,reject)=>{
   let finished=false;
   const finish=(fn,value)=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',cancelPrepare);fn(value);};
   const cancelPrepare=()=>finish(reject,new GroupStartError('Playback changed'));
   const timer=setTimeout(()=>finish(reject,Error('prepare timeout')),prepareTimeoutMs);
   if(signal?.aborted)cancelPrepare();else signal?.addEventListener('abort',cancelPrepare,{once:true});
   Promise.resolve(promise).then(value=>finish(resolve,value),error=>finish(reject,error));
  });
  console.log('HOME native timing:',JSON.stringify({phase:'preparing',at:clock()}));
  const tasks=members.map(async c=>{
   let step='prepare';
   try{
    current(c);const prep=await timed(send(c,'prepare',{videoId,epoch,position}));current(c);
    if(prep?.ok!==true||prep.ready!==true)throw Error('not acknowledged');
    step='volume';if(volumeById[c.id]!==undefined){const volume=await send(c,'volume',{volume:normalizeHomeVolume(volumeById[c.id])});current(c);if(volume?.ok!==true)throw Error('not acknowledged');}
    step='startAt';const time=await anchor();current(c);
    const result=await send(c,'startAt',{epoch,at:time.at,position,...songGain(time.gainDb),startHomeNs:String(time.startNs+BigInt(Math.round((fixedDelayMsById[c.id]||0)*1e6)))});current(c);
    if(result?.ok!==true)throw Error('not acknowledged');
    onMember({id:c.id,ok:true});return {id:c.id,...time};
   }catch(error){
    if(!signal?.aborted&&stillCurrent(c)){
     const failure={id:c.id,error:`${step}: ${error.message}`};failed.push(failure);onMember({id:c.id,ok:false,error:failure.error});
    }else onMember({id:c.id,ok:false,cancelled:true});
    throw error;
   }
  });
  const settled=Promise.allSettled(tasks);
  let cancel;
  const cancelled=new Promise((_,reject)=>{cancel=()=>reject(new GroupStartError('Playback changed'));
   if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});});
  try{
   const first=await Promise.race([Promise.any(tasks),cancelled]);
   return {phase:'PLAYING',videoId,epoch,clients:members.map(c=>c.id),started:[first.id],failed:[],gainDb:first.gainDb,
    startNs:String(first.startNs),at:first.at,position,fixedDelayMsById:{...fixedDelayMsById},settled};
  }catch(error){
   if(signal?.aborted||!stillCurrent())throw new GroupStartError('Playback changed');
   throw new GroupStartError('Native group start failed',{failed});
  }finally{signal?.removeEventListener('abort',cancel);}
 }
 // Brings one speaker into a playback that is already running. It gets the
 // same start time, so its renderer joins in step.
 async function join({client,session,volume,delayMs=0,stillCurrent=()=>true}){
  const must=async(action,args)=>{if(!stillCurrent())throw new GroupStartError('Playback changed');const r=await send(client,action,args);if(r?.ok!==true)throw new GroupStartError(`${action} not acknowledged`);return r;};
  try{
   await must('prepare',{videoId:session.videoId,epoch:session.epoch,position:session.position});
   await must('volume',{volume:normalizeHomeVolume(volume)});
   await must('startAt',{epoch:session.epoch,at:session.at,position:session.position,...songGain(session.gainDb),startHomeNs:String(BigInt(session.startNs)+BigInt(Math.round(delayMs*1e6)))});
   // A pause or a new song may have arrived while the start was on its way.
   if(!stillCurrent())throw new GroupStartError('Playback changed');
  }catch(e){await stopAll([client]);throw e;}
 }
 // Moves one speaker's start while it plays: the same playback with its new delay.
 async function retime({client,session,delayMs}){
  const r=await send(client,'startAt',{epoch:session.epoch,at:session.at,position:session.position,...songGain(session.gainDb),startHomeNs:String(BigInt(session.startNs)+BigInt(Math.round(delayMs*1e6)))});
  if(r?.ok!==true)throw new GroupStartError('delay change not acknowledged');
 }
 return Object.freeze({start,join,retime});
}

// Moves to the next song when a speaker reports the end of one. While the queue
// is updating it tries again every 250 ms, up to 20 times.
export function createNaturalAdvance({epoch,player,playing}){
  let inFlight=false,lastKey='',retryKey='',retryCount=0,retryTimer=null;
  return async function naturalAdvance(sourceVideoId,eventName){
    const key=`${epoch()}:${sourceVideoId}`;
    const retryLater=()=>{if(!retryTimer&&retryCount<20){retryCount++;retryTimer=setTimeout(()=>{retryTimer=null;if(epoch()===Number(key.split(':')[0]))void naturalAdvance(sourceVideoId,eventName);},250);}};
    if(inFlight||lastKey===key||player.status!==playing)return false;
    if(player.queue.isUpdating){
      if(retryKey!==key){retryKey=key;retryCount=0;}
      retryLater();
      return false;
    }
    if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}
    retryKey='';retryCount=0;
    inFlight=true;lastKey=key;
    console.log('HOME trace:',JSON.stringify({event:'natural-advance',cause:eventName,at:Date.now(),epoch:epoch()}));
    try{
      const advanced=await player.next();
      if(!advanced&&player.queue.isUpdating){
        lastKey='';retryKey=key;
        retryLater();
      }
      return advanced;
    }
    finally{inFlight=false;}
  };
}
