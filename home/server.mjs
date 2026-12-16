import {selectReference} from './group-reporting.mjs';
import {createListeningTracker,groupIsAudible} from './listening-tracker.mjs';
import {createShutdown} from './shutdown.mjs';
import {createResumePoint} from './resume-point.mjs';
import {createPlayOutbox} from './play-outbox.mjs';
import {fileURLToPath} from 'node:url';
import {dataPaths} from './home-paths.mjs';
import {createDispatchQueue} from './dispatch-queue.mjs';
import {createReceiverStatus} from './receiver-status.mjs';
import {traceSessionLifecycle} from './receiver-diagnostics.mjs';
import {tracePlayerState} from './player-state-trace.mjs';
import {pendingSong} from './player-state.mjs';
import {createUnplayableSkipper} from './skip-unplayable.mjs';
import {pauseWhileStarting} from './pause-while-starting.mjs';
import {keepQueue} from './keep-queue.mjs';
import {createNativeGroup} from './home-native-group.mjs';
import {createSongGains,gainFor} from './loudness.mjs';
import {readClockNs} from './clock-time.mjs';
import {createSpeakerWait} from './speaker-wait.mjs';
import {createSpeakerState} from './speaker-state.mjs';
import {waitForStore} from './store-wait.mjs';
import {pickSong} from './pick-song.mjs';
import {speakerLevel} from './volume.mjs';
import {createVersions,readJson} from './versions.mjs';
import {createEventLog,startMonitor} from './event-log.mjs';

const speakers=createSpeakerState();
const speakerWait=createSpeakerWait(speakers);
const nativeGroup=createNativeGroup({send:(c,action,args)=>apiClient(c,action,args),clockNs:()=>{
  const [host,port]=(process.env.NEXUS_CLOCK_PROBE||'127.0.0.1:48790').split(':');
  return readClockNs(host,Number(port||48790));
},startLeadMs:0});
import http from 'node:http';
import {DEFAULT_WINDOW,parseWindow,windowArgs} from './audio-window.mjs';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {Player,DataStore,DefaultLogger,DefaultPlaylistRequestHandler,AUTOPLAY_MODES,PLAYER_STATUSES} from 'yt-cast-receiver';

const root=new URL('./',import.meta.url);
const {stateDir,configFile,configTmpFile}=dataPaths(root,process.env.HOME_DATA_DIR);
await mkdir(stateDir,{recursive:true});
class Store extends DataStore {
  async get(key){try{return JSON.parse(await readFile(new URL(`${encodeURIComponent(key)}.json`,stateDir),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
  async set(key,value){await writeFile(new URL(`${encodeURIComponent(key)}.json`,stateDir),JSON.stringify(value),{mode:0o600});}
  async clear(){throw Error('Delete pairing state manually with HOME stopped');}
}
const {default:YouTubeApp}=await import(new URL('./lib/app/YouTubeApp.js',import.meta.resolve('yt-cast-receiver')));
const {default:ReceiverSession}=await import(new URL('./lib/app/Session.js',import.meta.resolve('yt-cast-receiver')));
traceSessionLifecycle(ReceiverSession, text=>console.log(text));
const validId=/^[A-Za-z0-9_-]{1,40}$/;
const eventLog=createEventLog();
// version.json is written by deploy.ps1. A local run has none.
const homeBuild=readJson(new URL('./version.json',root));
const versions=createVersions({latest:homeBuild?.latest,file:fileURLToPath(new URL('versions.json',stateDir)),log:text=>eventLog.add('HOME',text,'warn')});
versions.report('home',homeBuild);versions.report('clock',homeBuild?.clock);
let playOutbox=null;
if(process.env.NEXUS_STORE_URL){
 try{playOutbox=await createPlayOutbox({dir:fileURLToPath(new URL('./play-history/',configFile)),url:new URL('/plays',process.env.NEXUS_STORE_URL).href});}
 catch(e){console.error(`Play history disabled: ${e.message}`);}
}
const listening=createListeningTracker({completed:event=>{
 if(playOutbox)void playOutbox.add(event).catch(e=>console.error(`Play history: ${e.message}`));
}});
function validate(body){
  if(!body || !Array.isArray(body.clients)||body.clients.length>24)throw Error('Invalid clients');
  const ids=new Set();
  return {clients:body.clients.map(c=>{
    if(!validId.test(c.id)||ids.has(c.id)||typeof c.selected!=='boolean'||!Number.isInteger(c.delayMs)||c.delayMs<0||c.delayMs>10000 || typeof c.url!=='string' || !/^http:\/\/(?:192\.168\.[0-9.]+|10\.[0-9.]+|172\.(?:1[6-9]|2[0-9]|3[01])\.[0-9.]+|localhost|127\.0\.0\.1):[0-9]{2,5}$/.test(c.url))throw Error('Invalid client (ID, delay or HTTP URL)');
    ids.add(c.id);
    // This speaker's factor: its percentage of the phone's volume.
    const volumeScale=c.volumeScale===undefined?100:c.volumeScale;
    const muted=c.muted===undefined?false:c.muted;
    const balance=c.balance===undefined?50:c.balance;
    if(!Number.isInteger(balance)||balance<0||balance>100)throw Error('Invalid balance (0 to 100)');
    if(!Number.isInteger(volumeScale)||volumeScale<0||volumeScale>100||typeof muted!=='boolean')throw Error('Invalid mute or volume percentage (0 to 100)');
    return {id:c.id,url:c.url,selected:c.selected,delayMs:c.delayMs,volumeScale,muted,balance};
  })};
}
let config;
try{const previous=JSON.parse(await readFile(configFile,'utf8'));
  config=validate(previous);}catch(e){if(e.code!=='ENOENT')throw e;config={clients:[]};}
let connected=0,seq=0;
const clientTiming={};
// HOME uses one fresh observation at a time for its single position display.
// This reference does not direct any speaker and may change when reports stop.
let referenceId=null;
function selectedClients(){return config.clients.filter(c=>c.selected);}
function clientVolume(c){
 const level=speakerLevel(playback.volume?.level,c.volumeScale??100);
 return {level,muted:Boolean(playback.volume?.muted||c.muted),balance:c.balance??50};
}
// Each step is logged: what HOME sent, what the adapter applied and, from its
// reports, the volume the renderer is using.
async function sendVolume(c){
 const volume=clientVolume(c);
 const answer=await apiClient(c,'volume',{volume,epoch:playback.epoch});
 eventLog.add(c.id,`volume sent: ${volume.muted?'muted':`${volume.level} %`}; adapter gain ${answer?.gain} (${answer?.applied})`);
 return answer;
}
const rendererGain={};
const homeStarted=Date.now();
let runningGroup=null;
// Repeated presses of + or - become one change. While nothing plays, the new
// delay simply applies at the next start.
const retimes=new Map();
function scheduleRetime(id){
 clearTimeout(retimes.get(id));
 retimes.set(id,setTimeout(()=>{
  retimes.delete(id);
  const session=runningGroup,c=selectedClients().find(x=>x.id===id);
  if(!c||!session||session.epoch!==playback.epoch||playback.paused||playback.starting)return;
  nativeGroup.retime({client:c,session,delayMs:c.delayMs||0})
   .then(()=>eventLog.add(id,`delay ${c.delayMs} ms applied while playing`),
    e=>eventLog.add(id,`delay change failed: ${e.message}; it applies at the next start`,'warn'));
 },300));
}
// Cache requests are asynchronous and ordered, so a slow request cannot replace
// a newer current/next pair after the queue changes.
let cachePosts=Promise.resolve();
const songGain=createSongGains({storeUrl:process.env.NEXUS_STORE_URL});
function requestCache(current,next=null){
 if(!process.env.NEXUS_STORE_URL||!/^[A-Za-z0-9_-]{11}$/.test(current||''))return;
 cachePosts=cachePosts.catch(()=>{}).then(async()=>{
  const response=await fetch(new URL('/cache',process.env.NEXUS_STORE_URL),{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({current,next:next&&/^[A-Za-z0-9_-]{11}$/.test(next)?next:null}),signal:AbortSignal.timeout(3000)});
  if(!response.ok)throw Error(`store HTTP ${response.status}`);
 }).catch(e=>eventLog.change('cache-request','HOME',`song store unavailable: ${e.message}`,'warn'));
}
// A few seconds into a song, the speakers load the next one in the queue, so
// that moving to it does not wait for the download. With a song store they load
// it once the store has it; a skip before that loads it from YouTube.
const nextVideoId=()=>{const queue=homePlayer.queue.getState();return (queue.next||queue.autoplay)?.id;};
const storeHas=async videoId=>(await fetch(new URL(`/songs/${videoId}/audio`,process.env.NEXUS_STORE_URL),{method:'HEAD',signal:AbortSignal.timeout(3000)})).ok;
function schedulePreload(epoch,ids){
 setTimeout(()=>void preloadNext(epoch,ids),4000).unref();
}
async function preloadNext(epoch,ids){
 if(playback.epoch!==epoch)return;
 const videoId=nextVideoId();
 if(!videoId||videoId===playback.videoId)return;
 if(runningGroup?.epoch===epoch)runningGroup.nextSent=videoId;
 requestCache(playback.videoId,videoId);
 void songGain(videoId); // known before the next song starts
 if(process.env.NEXUS_STORE_URL){
  const found=await waitForStore({has:()=>storeHas(videoId),wanted:()=>playback.epoch===epoch&&nextVideoId()===videoId});
  // The queue may have changed while waiting; then the new next song is loaded.
  if(found==='stale')return preloadNext(epoch,ids);
  if(found!=='stored')eventLog.add('HOME',`the next song is not in the song store (${found}); speakers load it from YouTube`,'warn');
 }
 for(const c of selectedClients().filter(c=>ids.includes(c.id)))
  apiClient(c,'preload',{videoId}).then(r=>{if(r?.loading)eventLog.add(c.id,'loading the next song ahead');},
   e=>eventLog.add(c.id,`loading the next song failed: ${e.message}`,'warn'));
}

// A song added or moved after the preload changes which one is next.
function followQueue(){
 const session=runningGroup;
 if(!session?.nextSent||playback.epoch!==session.epoch)return;
 const next=nextVideoId();
 if(!next||next===session.nextSent)return;
 session.nextSent=next;
 void preloadNext(session.epoch,selectedClients().filter(c=>speakers.reachable(c.id)).map(c=>c.id));
}

let groupHealth={ok:true,phase:'idle',failures:[],epoch:0};
function groupFailure(action,selected,failures){
 groupHealth={ok:false,phase:'failed',action,epoch:playback.epoch,failures,at:Date.now()};
 emit('group-failed',{action,failures});
 // Best-effort rollback; never turn a failed group into a success.
 void Promise.allSettled(selected.map(c=>apiClient(c,'stop',{epoch:playback.epoch})));
 return false;
}
// A speaker that missed a pause or stop may still be playing. Keep telling it to
// stop until it answers or a new start includes it. A speaker HOME cannot reach
// cannot be stopped from here.
const stopRetries=new Map();
function retryStop(c){
 const token={};stopRetries.set(c.id,token);
 void (async()=>{
   const pause=ms=>new Promise(done=>setTimeout(done,ms)),until=Date.now()+2*3600000;
   let attempt=0,waited=false;
   while(Date.now()<until&&stopRetries.get(c.id)===token){
     // Only a selected speaker is polled, so only it can be waited for.
     if(!speakers.reachable(c.id)&&selectedClients().some(x=>x.id===c.id)){waited=true;await pause(3000);continue;}
     try{await apiClient(c,'stop',{epoch:playback.epoch});if(stopRetries.get(c.id)===token){stopRetries.delete(c.id);if(attempt||waited)eventLog.add(c.id,'stop reached the speaker after retrying');}return;}
     // Quick at first, then once a minute, for about two hours.
     catch{await pause(attempt++<6?5000:60000);}
   }
 })();
}
// Succeeds when at least one speaker did it; the others are told to stop.
// `away` were already unreachable: they still get the stop, without a new error.
function partial(action,phase,epoch,selected,done,away=[]){
 const missed=selected.filter((c,i)=>!done[i]);
 if(missed.length===selected.length){for(const c of missed)retryStop(c);return groupFailure(action,selected,missed.map(c=>`${c.id} ${action} failed`));}
 const failures=missed.filter(c=>!away.includes(c)).map(c=>`${c.id} ${action} failed`);
 groupHealth={ok:!failures.length,phase,epoch,failures,at:Date.now()};
 if(failures.length)emit(`speaker-${action}-failed`,{failures});
 for(const c of missed)retryStop(c);
 return true;
}
// Commands wait their turn behind a stop, so a sleeping speaker must not hold
// them for long. A missed stop is retried (retryStop).
function apiClient(c,action,args={}) {
  const started=Date.now();
  args={...args,...windowArgs(audioWindow,action)};
  return fetch(`${c.url}/command`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,args}),signal:AbortSignal.timeout(action==='stop'?4000:30000)}).then(async r=>{
    speakerWait.answered(c.id,true);
    let x;try{x=await r.json();}catch{throw Error(`Invalid JSON response (HTTP ${r.status})`);}
    if(!r.ok||!x.ok)throw Error(`HTTP ${r.status}: ${x.error||'command not acknowledged'}`);
    eventLog.add(c.id,`${action} done in ${Date.now()-started} ms`);return x;
  }).catch(e=>{
    // No HTTP reply at all: asleep, off or unplugged.
    if(e.name==='TimeoutError'||e.name==='TypeError')speakerWait.answered(c.id,false);
    const elapsedMs=Date.now()-started,causes=errorCauses(e);
    console.error('HOME client request failure:',JSON.stringify({client:c.id,method:'POST',path:'/command',action,elapsedMs,causes}));
    const cause=e.cause?.code||e.cause?.message;
    eventLog.add(c.id,`${action} failed after ${elapsedMs} ms: ${e.message}${cause?` (${cause})`:''}`,'error');throw e;
  });
}
const dispatchQueue=createDispatchQueue();
let groupStartAbort=null;
function queueDispatch(action,args={}) {
  if(['play','pause','stop'].includes(action))groupStartAbort?.abort();
  const receivedAt=Date.now();
  return dispatchQueue(async()=>{
    const dispatchStartedAt=Date.now();
    // A newer pause, stop, seek or song replaced this start before its turn.
    if(action==='play'&&args.epoch!==playback.epoch)return false;
    console.log('HOME trace:',JSON.stringify({event:'dispatch-start',action,receivedAt,dispatchStartedAt,queueWaitMs:dispatchStartedAt-receivedAt}));
    eventLog.add('HOME',`sending ${action} to speakers (waited ${dispatchStartedAt-receivedAt} ms in queue)`);
    const selected=selectedClients();
    if(!selected.length)return true;
    const away=selected.filter(c=>!speakers.reachable(c.id));
    if(action==='stop'){
      const results=await speakerWait.settle(selected,c=>apiClient(c,'stop'));
      return partial(action,'stopped',args.epoch,selected,results.map(r=>r.status==='fulfilled'&&r.value?.ok===true),away);
    }
    if(action==='pause'){
      const results=await speakerWait.settle(selected,c=>apiClient(c,'pause',{epoch:args.epoch}));
      return partial(action,'paused',args.epoch,selected,results.map(r=>r.status==='fulfilled'),away);
    }
    if(action==='volume'){
      const results=await speakerWait.settle(selected,sendVolume);
      // A missed volume change leaves that speaker playing; only report it.
      const missed=selected.filter((c,i)=>results[i].status==='rejected');
      const failures=missed.filter(c=>!away.includes(c)).map(c=>`${c.id} volume failed`);
      if(failures.length)emit('volume-failed',{failures});
      return missed.length<selected.length;
    }
    try{
      // With none reachable, try them all: one may be back.
      const starting=away.length<selected.length?selected.filter(c=>!away.includes(c)):selected;
      for(const c of starting)stopRetries.delete(c.id);
      for(const c of selected)if(!starting.includes(c)){eventLog.add(c.id,'not reachable, left out of this start; it joins when it answers','warn');retryStop(c);}
      const controller=new AbortController();groupStartAbort=controller;
      const pendingEvents=[];let session=null;
      // The same song gain for every speaker. One that arrives after the start
      // is applied to the speakers already playing; they ramp to it.
      const gainDb=songGain(args.videoId);let lateGainDb=null;
      const applyGain=client=>nativeGroup.retime({client,session,delayMs:client.delayMs||0}).catch(e=>eventLog.add(client.id,`song volume not applied: ${e.message}`,'warn'));
      const onMember=event=>{
        if(!session){pendingEvents.push(event);return;}
        if(runningGroup!==session||playback.epoch!==args.epoch)return;
        session.joining.delete(event.id);
        if(event.cancelled)return;
        if(event.ok){
          session.started.add(event.id);
          eventLog.add(event.id,'started as soon as ready');
          const late=lateGainDb!==null&&selectedClients().find(c=>c.id===event.id);if(late)void applyGain(late);
          schedulePreload(args.epoch,[event.id]);
        }else{
          const failure=`${event.id} ${event.error}`;
          groupHealth={...groupHealth,ok:false,failures:[...groupHealth.failures,failure]};
          emit('speaker-start-failed',{failures:[failure]});
          const client=selectedClients().find(c=>c.id===event.id);if(client)retryStop(client);
        }
      };
      const nativeResult=await nativeGroup.start({
        clients:starting,videoId:args.videoId,epoch:args.epoch,position:Math.max(0,args.position||0),
        volumeById:Object.fromEntries(starting.map(c=>[c.id,clientVolume(c)])),
        fixedDelayMsById:Object.fromEntries(starting.map(c=>[c.id,c.delayMs||0])),
        stillCurrent:c=>args.epoch===playback.epoch&&(!c||selectedClients().some(x=>x.id===c.id)),onMember,signal:controller.signal,gainDb
      });
      if(args.epoch!==playback.epoch)return false;
      groupHealth={ok:true,phase:'starting',epoch:args.epoch,failures:[],at:nativeResult.at};
      session=runningGroup={videoId:args.videoId,epoch:args.epoch,position:nativeResult.position,startNs:nativeResult.startNs,at:nativeResult.at,gainDb:nativeResult.gainDb,since:Date.now(),attempts:new Map(),joining:new Set(starting.map(c=>c.id)),started:new Set()};
      for(const event of pendingEvents)onMember(event);
      void gainDb.then(gain=>{
        if(gain===null||gain===session.gainDb||runningGroup!==session||playback.epoch!==args.epoch)return;
        session.gainDb=lateGainDb=gain;
        for(const c of selectedClients())if(session.started.has(c.id))void applyGain(c);
      });
      emit('native-group-start',{epoch:args.epoch,at:nativeResult.at,clients:nativeResult.started});
      return true;
    }catch(e){if(args.epoch!==playback.epoch)return false;console.log('HOME native failure:',JSON.stringify({message:e.message,details:e.details||null}));return groupFailure(action,selected,[e.message]);}
  },e=>{
    // Without this, one unreachable speaker could end HOME. The group failure
    // also sends stop to each speaker on its own.
    console.log('HOME dispatch failure:',JSON.stringify({action,message:e.message}));
    return groupFailure(action,selectedClients(),[e.message]);
  });
}

let playback={videoId:null,queuePosition:null,position:0,duration:0,paused:true,volume:{level:100,muted:false},updatedAt:Date.now(),observedAt:Date.now(),epoch:Date.now()};
function currentPosition(){
  let position=playback.position;
  // While a start is pending nothing is audible yet, so the position stands still.
  if(!playback.paused&&!playback.starting&&playback.observedAt)position+=Math.max(0,(Date.now()-playback.observedAt)/1000);
  return playback.duration>0?Math.min(playback.duration,position):Math.max(0,position);
}
const subscribers=new Set();
// Lightweight diagnostic snapshot. No intervals, disk writes or chart history on HOME.
function syncSnapshot(now=Date.now()){
 const measurements={};
 for(const c of selectedClients()){
  const t=clientTiming[c.id]||{},obs=t.last;
  const age=obs?now-obs.receivedAt:null;
  const reported=Number.isFinite(obs?.errorMs);
  const valid=reported&&age>=0&&age<3500&&obs.videoId===playback.videoId&&obs.epoch===playback.epoch;
  measurements[c.id]={ageMs:age,position:obs?.position??null,duration:obs?.duration??null,event:obs?.event??null,
    muted:obs?.muted,mutes:obs?.mutes,correction:t.correction||null,correctionAt:t.lastCorrectionAt||null,
    driftMs:valid?Math.round((Number.isFinite(obs.peakMs)?obs.peakMs:obs.errorMs)*100)/100:null,valid,
    status:!reported?'waiting':!valid?'stale-telemetry':obs.muted?'muted':Math.abs(obs.errorMs)>=5?'drifting':'in-sync'};
 }
 return {at:now,reference:referenceId,measurements};
}
function state(){return {ok:true,audioWindow,pairingCode:receiverStatus.code,phoneCount:connected,error:receiverStatus.error,playback:{...playback,position:currentPosition(),gainDb:runningGroup?.videoId===playback.videoId?runningGroup.gainDb:null},started:homeStarted,clients:config.clients,revision:seq,groupHealth,syncMonitor:syncSnapshot()};}
function emit(type,data={}){
  ++seq;
  const payload=`data: ${JSON.stringify(state())}\n\n`;
  for(const res of subscribers)try{res.write(payload);}catch{subscribers.delete(res);}
  if(type!=='pairing-ready'){
    const {videoId,...shown}=data;
    eventLog.add('HOME',`${type} ${Object.keys(shown).length?JSON.stringify(shown):''}`.trim(),/fail/.test(type)?'error':'info');
  }
  const logData=type==='play'?Object.fromEntries(Object.entries(data).filter(([key])=>key!=='videoId')):data;
  console.log('HOME:',type,JSON.stringify(logData));
}
let latestSpeakerPlaying=null;
const speakerPlayWaiters=new Set();
function waitForSpeakerPlaying(epoch,videoId){
  if(latestSpeakerPlaying?.epoch===epoch&&latestSpeakerPlaying.videoId===videoId)return Promise.resolve(true);
  return new Promise(resolve=>{
    const waiter={epoch,videoId,resolve,timer:setTimeout(()=>{speakerPlayWaiters.delete(waiter);resolve(false);},10000)};
    speakerPlayWaiters.add(waiter);
  });
}
// Starts the speakers and waits for any participating speaker to report playback.
// Returns 'started', 'failed', or 'superseded' when a newer command took over.
async function startPlayback(videoId,position,callbackAt){
  const epoch=playback.epoch;
  playback.starting=true;
  const dispatched=await queueDispatch('play',{videoId,position,epoch});
  if(playback.epoch!==epoch)return 'superseded';
  const confirmed=dispatched?(!selectedClients().length||await waitForSpeakerPlaying(epoch,videoId)):false;
  if(playback.epoch!==epoch)return 'superseded';
  if(!dispatched||!confirmed){
    playback.paused=true;playback.starting=false;playback.observedAt=Date.now();playback.epoch++;
    console.log('HOME trace:',JSON.stringify({event:'playback-confirmation-failed',at:Date.now(),epoch:playback.epoch,dispatched,confirmed}));
    emit('playback-failed');void queueDispatch('stop',{epoch:playback.epoch});return 'failed';
  }
  emit('play',{videoId,position,queuePosition:playback.queuePosition,callbackAt});
  return 'started';
}
// Starts the current song again from a position, for resume and seek.
function restartAt(position){
  // Stay 2 s short of the end, so the speakers still have audio to start with.
  const target=playback.duration>0?Math.max(0,Math.min(position,playback.duration-2)):Math.max(0,position);
  playback={...playback,position:target,paused:false,starting:true,updatedAt:Date.now(),observedAt:Date.now(),epoch:playback.epoch+1};
  latestSpeakerPlaying=null;referenceId=null;
  return startPlayback(playback.videoId,target,Date.now());
}
class HomePlayer extends pickSong(keepQueue(pauseWhileStarting(Player,{statuses:PLAYER_STATUSES,isStarting:()=>playback.starting}),{position:()=>currentPosition()})) {
  // The library switches its queue and reports "loading" before it calls doPlay.
  // Until then, report the new song's start, not the old song's position.
  play(video,position,AID){playerStateTrace.begin();this.requested={id:video.id,position:position||0};return super.play(video,position,AID);}
  pendingSong(){return pendingSong(this.queue.current,this.requested,playback.videoId);}
  async doPlay(video,position){
    const callbackAt=Date.now();
    listening.start(video.id);
    position=resume.claim(video.id,position);
    requestCache(video.id);
    playback={...playback,videoId:video.id,queuePosition:Number.isInteger(video.context?.index)?video.context.index:null,position,duration:0,paused:false,updatedAt:Date.now(),observedAt:Date.now(),epoch:playback.epoch+1,seekedToEnd:false};
    latestSpeakerPlaying=null;referenceId=null;
    console.log('HOME trace:',JSON.stringify({event:'doPlay',at:callbackAt,epoch:playback.epoch}));
    eventLog.add('HOME',this.dashboardPick===video.id?'dashboard asked to play':'phone asked to play');this.dashboardPick=null;
    // A newer command counts as success here: it reports the phone's state itself.
    const outcome=await startPlayback(video.id,position,callbackAt);
    if(outcome==='started')unplayable.started();
    if(outcome==='failed')unplayable.failed();
    return outcome!=='failed';
  }
  // The speakers hold the loaded song; resume starts it again at this position.
  // The new epoch makes late reports and a pending start from before stale.
  async doPause(){listening.break();playback.position=currentPosition();playback.paused=true;playback.starting=false;playback.observedAt=Date.now();playback.updatedAt=Date.now();playback.epoch++;
    emit('pause',{position:Math.round(playback.position*10)/10});
    void queueDispatch('pause',{epoch:playback.epoch});return true;}
  async doResume(){
    if(!playback.videoId)return false;
    eventLog.add('HOME','resume asked');
    return (await restartAt(playback.position))==='started';
  }
  async doStop(){listening.break();console.log('HOME trace:',JSON.stringify({event:'doStop',at:Date.now()}));playback.position=currentPosition();playback.paused=true;playback.starting=false;playback.epoch++;playback.observedAt=Date.now();playback.updatedAt=Date.now();emit('stop');void queueDispatch('stop',{epoch:playback.epoch});return true;}
  async doSeek(position){listening.break();playback.position=playback.duration>0?Math.min(position,playback.duration):Math.max(0,position);playback.observedAt=Date.now();playback.seekedToEnd=playback.duration>0&&playback.position>=playback.duration-0.5;playback.updatedAt=Date.now();emit('seek',{position:playback.position});
    // While paused, only remember the spot: the library calls resume next.
    if(playback.paused)return true;
    return (await restartAt(playback.position))==='started';
  }
  async doSetVolume(volume){
    // The phone's slider runs 0 to 100, so this should never happen. speakerLevel still clamps what is sent.
    const level=volume?.level;
    if(!Number.isFinite(level)||level<0||level>100){
      const text=`DEFCON 1: the phone sent volume ${JSON.stringify(volume)}, outside 0 to 100. Speakers are clamped to 0 to 100.`;
      console.error(text);eventLog.add('HOME',text,'error');
    }
    void store.set('master-volume',{level}).catch(e=>eventLog.add('HOME',`Could not save the master volume: ${e.message}`,'warn'));
    playback.volume=volume;emit('volume',{volume});void queueDispatch('volume',{volume});return true;}
  async doGetPosition(){return this.pendingSong()?.position??currentPosition();}
  async doGetDuration(){return this.pendingSong()?0:playback.duration;}
  async doGetVolume(){return playback.volume;}
}
const logger=new DefaultLogger();logger.setLevel('warn');
const resume=createResumePoint(new URL('resume-point.json',stateDir));
const store=new Store();store.setLogger(logger);
// The master volume survives a restart, or the phone would be told 100 %.
let audioWindow=DEFAULT_WINDOW;
try{const saved=await store.get('audio-window');if(saved)audioWindow=parseWindow(saved);}
catch(e){eventLog.add('HOME',`Could not read the audio window: ${e.message}`,'warn');}
const savedLevel=(await store.get('master-volume').catch(()=>null))?.level;
if(Number.isInteger(savedLevel)&&savedLevel>=0&&savedLevel<=100)playback.volume={level:savedLevel,muted:false};
class HomePlaylistRequestHandler extends DefaultPlaylistRequestHandler {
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
const homePlayer=new HomePlayer();
const unplayable=createUnplayableSkipper({next:()=>homePlayer.next(),epoch:()=>playback.epoch,log:(text,level)=>eventLog.add('HOME',text,level)});
const playerStateTrace=tracePlayerState(homePlayer);
const receiver=new YouTubeApp(homePlayer,{screenName:'Music Nexus',
 // A phone with its screen off drops the link; only a tap on disconnect stops the music.
 resetPlayerOnDisconnectPolicy:'allExplicitlyDisconnected',dataStore:store,logger,playlistRequestHandler:new HomePlaylistRequestHandler()});
const lastObservationSequence=new Map();
let naturalAdvanceInFlight=false;
let lastNaturalAdvanceKey='';
let naturalAdvanceRetryKey='';
let naturalAdvanceRetryCount=0;
let naturalAdvanceRetryTimer=null;
async function naturalAdvance(sourceVideoId,eventName){
  const key=`${playback.epoch}:${sourceVideoId}`;
  if(naturalAdvanceInFlight||lastNaturalAdvanceKey===key||homePlayer.status!==PLAYER_STATUSES.PLAYING)return false;
  if(homePlayer.queue.isUpdating){
    if(naturalAdvanceRetryKey!==key){naturalAdvanceRetryKey=key;naturalAdvanceRetryCount=0;}
    if(!naturalAdvanceRetryTimer&&naturalAdvanceRetryCount<20){naturalAdvanceRetryCount++;naturalAdvanceRetryTimer=setTimeout(()=>{naturalAdvanceRetryTimer=null;if(playback.epoch===Number(key.split(':')[0]))void naturalAdvance(sourceVideoId,eventName);},250);}
    return false;
  }
  if(naturalAdvanceRetryTimer){clearTimeout(naturalAdvanceRetryTimer);naturalAdvanceRetryTimer=null;}
  naturalAdvanceRetryKey='';naturalAdvanceRetryCount=0;
  naturalAdvanceInFlight=true;lastNaturalAdvanceKey=key;
  console.log('HOME trace:',JSON.stringify({event:'natural-advance',cause:eventName,at:Date.now(),epoch:playback.epoch}));
  try{
    const advanced=await homePlayer.next();
    if(!advanced&&homePlayer.queue.isUpdating){
      lastNaturalAdvanceKey='';naturalAdvanceRetryKey=key;
      if(!naturalAdvanceRetryTimer&&naturalAdvanceRetryCount<20){naturalAdvanceRetryCount++;naturalAdvanceRetryTimer=setTimeout(()=>{naturalAdvanceRetryTimer=null;if(playback.epoch===Number(key.split(':')[0]))void naturalAdvance(sourceVideoId,eventName);},250);}
    }
    return advanced;
  }
  finally{naturalAdvanceInFlight=false;}
}
// A phone that stayed connected over a restart of HOME raises no connect event:
// the receiver only finds it there once it has started. Both paths call this.
function resumeAfterRestart(){
 const saved=resume.take();
 eventLog.add('HOME',`resume after restart: ${resume.found}, ${saved?'using it':'nothing to use'}`);
 if(!saved)return;
 eventLog.add('HOME',`resume after restart: was playing ${Boolean(saved.playing)}, saved queue ${Boolean(saved.kept)}, queue already loaded ${Boolean(homePlayer.queue.current)}`);
 void homePlayer.restart(saved.kept,saved.playing).then(
  started=>eventLog.add('HOME',`resume after restart: ${started?'started':'did not start'}`),
  e=>eventLog.add('HOME',`resume after restart failed: ${e.message}`,'error'));
}
receiver.on('senderConnect',()=>{
 connected=receiver.connectedSenders.length;emit('sender-connect',{connected});
 resumeAfterRestart();
});
receiver.on('senderDisconnect',(_sender,implicit)=>{connected=receiver.connectedSenders.length;emit('sender-disconnect',{connected,implicit});});
const pairing=receiver.getPairingCodeRequestService();
const receiverStatus=createReceiverStatus({receiver,pairing,emit,log:(text,level)=>eventLog.add('HOME',text,level),onStarted:()=>{
 const count=receiver.connectedSenders.length;if(count!==connected){connected=count;emit('sender-connect',{connected});}
 if(count)resumeAfterRestart();
},networkProbe:async()=>{
 const response=await fetch('https://www.youtube.com/generate_204',{signal:AbortSignal.timeout(3000)});
 if(!response.ok)throw Error(`Network probe returned ${response.status}`);
}});
const headers={'cache-control':'no-store','x-content-type-options':'nosniff'};
// A browser may only change things from HOME's own page, over HTTP or through
// the HTTPS proxy.
const foreignOrigin=req=>Boolean(req.headers.origin)&&![`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin);
// What a phone needs to install the dashboard as an app.
const appFiles={'/manifest.webmanifest':'application/manifest+json','/icon-192.png':'image/png','/icon-512.png':'image/png'};
let requestFailureId=0;
function errorCauses(error){
  const causes=[];let current=error;
  while(current&&causes.length<4){
    causes.push({name:String(current.name||'Error'),message:String(current.message||current).slice(0,2000),
      ...(current.code?{code:String(current.code)}:{}),...(current.stack?{stack:String(current.stack).slice(0,6000)}:{})});
    current=current.cause;
  }
  return causes;
}
function logRequestFailure(req,status,message,error){
  const id=++requestFailureId,method=req.method||'?',path=(req.url||'?').split('?')[0].slice(0,200),causes=errorCauses(error);
  console.error('HOME request failure:',JSON.stringify({id,method,path,status,message,causes}));
  eventLog.add('HOME',`request #${id} ${method} ${path} failed (${status}): ${message}`,'error');
}
const json=(res,status,obj,error)=>{
  if(status>=400)logRequestFailure(res.req,status,obj?.error||'Request failed',error);
  return res.writeHead(status,{...headers,'content-type':'application/json'}).end(JSON.stringify(obj));
};
async function body(req){let text='';for await(const part of req){text+=part;if(text.length>8192)throw Error('Too large');}
  try{return JSON.parse(text);}catch{throw new SyntaxError('Invalid JSON body');}}
// NEXUS_TRACK_METADATA_V4_2: independent public metadata lookup; not in playback loop.
const trackInfoCache=new Map();
async function getPublicTrackInfo(videoId){
 const now=Date.now(),cached=trackInfoCache.get(videoId);
 if(cached&&cached.expires>now)return cached.promise;
 const promise=(async()=>{
  try{
   const url='https://www.youtube.com/oembed?format=json&url='+encodeURIComponent('https://www.youtube.com/watch?v='+videoId);
   const resp=await fetch(url,{signal:AbortSignal.timeout(4500)});
   if(!resp.ok)throw Error('Metadata unavailable');
   const body=await resp.json();
   return {ok:true,title:typeof body.title==='string'?body.title.slice(0,180):'',artist:typeof body.author_name==='string'?body.author_name.slice(0,120):''};
  }catch{return {ok:false,title:'',artist:''};}
 })();
 trackInfoCache.set(videoId,{promise,expires:now+120000});
 const value=await promise;
 trackInfoCache.set(videoId,{promise:Promise.resolve(value),expires:Date.now()+(value.ok?3600000:120000)});
 if(trackInfoCache.size>150)trackInfoCache.delete(trackInfoCache.keys().next().value);
 return value;
}

const server=http.createServer(async(req,res)=>{
  // NEXUS_HOT_ASSETS_V1: only disk reads on browser/download request, never in audio loop.
  if(req.method==='GET'&&Object.hasOwn(appFiles,req.url)){
    const bytes=await readFile(new URL(`./ui${req.url}`,root));
    res.writeHead(200,{...headers,'content-type':appFiles[req.url],'content-length':bytes.length}).end(bytes);return;
  }
  if(req.method==='GET'&&req.url==='/favicon-heart-32.png'){
    const bytes=await readFile(new URL('./ui/favicon-heart-32.png',root));
    res.writeHead(200,{...headers,'content-type':'image/png','content-length':bytes.length}).end(bytes);return;
  }
  if(req.method==='GET'&&req.url?.startsWith('/api/track-info?')){
    const id=new URL(req.url,'http://localhost').searchParams.get('id')||'';
    if(!/^[A-Za-z0-9_-]{11}$/.test(id)){json(res,400,{ok:false,error:'Invalid track ID'});return;}
    json(res,200,await getPublicTrackInfo(id));return;
  }
  if(req.method==='GET'&&req.url==='/app.js'){
    const bytes=await readFile(new URL('./ui/app.js',root));
    res.writeHead(200,{...headers,'content-type':'text/javascript; charset=utf-8'}).end(bytes);return;
  }
  if(req.method==='GET'&&req.url==='/style.css'){
    const bytes=await readFile(new URL('./ui/style.css',root));
    res.writeHead(200,{...headers,'content-type':'text/css; charset=utf-8'}).end(bytes);return;
  }
  if(req.method==='GET'&&req.url==='/'){
    const bytes=await readFile(new URL('./ui/index.html',root));
    res.writeHead(200,{...headers,'content-type':'text/html; charset=utf-8',
      'content-security-policy':"default-src 'self'; connect-src 'self'; img-src 'self' https://i.ytimg.com; style-src 'self'; script-src 'self'; object-src 'none'"}).end(bytes);return;
  }

 try{
  if(req.method==='GET'&&req.url==='/api/state'){json(res,200,state());return;}
  if(req.method==='GET'&&/^\/api\/log(\?after=\d+)?$/.test(req.url)){json(res,200,eventLog.since(Number(req.url.split('=')[1]||0)));return;}
  if(req.method==='GET'&&req.url==='/api/versions'){json(res,200,{devices:await deviceVersions()});return;}
  if(req.method==='GET'&&req.url==='/api/store'){
    if(!process.env.NEXUS_STORE_URL){json(res,200,{configured:false});return;}
    try{
      const reply=await fetch(new URL('/stats',process.env.NEXUS_STORE_URL),{signal:AbortSignal.timeout(2000)});
      if(!reply.ok)throw Error(`HTTP ${reply.status}`);
      json(res,200,{configured:true,...await reply.json()});
    }catch(e){json(res,200,{configured:true,error:e.message});}
    return;
  }
  if(req.method==='GET'&&req.url==='/api/store/songs'){
    if(!process.env.NEXUS_STORE_URL){json(res,404,{error:'no song store'});return;}
    try{
      const reply=await fetch(new URL('/songs',process.env.NEXUS_STORE_URL),{signal:AbortSignal.timeout(2000)});
      if(!reply.ok)throw Error(`HTTP ${reply.status}`);
      json(res,200,{songs:(await reply.json()).map(song=>({...song,gainDb:gainFor(song.loudnessDb)})),current:playback.videoId,paused:playback.paused,next:nextVideoId()??null});
    }catch(e){json(res,502,{error:e.message});}
    return;
  }
  if((req.method==='PUT'||req.method==='DELETE')&&/^\/api\/store\/songs\/[A-Za-z0-9_-]{11}(?:\/sticky)?$/.test(req.url)){
    if(foreignOrigin(req)){json(res,403,{error:'Origin mismatch'});return;}
    if(!process.env.NEXUS_STORE_URL){json(res,404,{error:'no song store'});return;}
    try{
      const request={method:req.method,signal:AbortSignal.timeout(10000)};
      if(req.method==='PUT'){request.headers={'content-type':'application/json'};request.body=JSON.stringify(await body(req));}
      const reply=await fetch(new URL(req.url.replace('/api/store',''),process.env.NEXUS_STORE_URL),request);
      let result;try{result=await reply.json();}catch{result={error:`Datastore HTTP ${reply.status}`};}
      json(res,reply.status,result);
    }catch(e){json(res,502,{error:e.message});}
    return;
  }
  if(req.method==='POST'&&req.url==='/api/store/play'){
    if(foreignOrigin(req)){json(res,403,{error:'Origin mismatch'});return;}
    const {videoId}=await body(req);
    if(typeof videoId!=='string'||!/^[A-Za-z0-9_-]{11}$/.test(videoId)){json(res,400,{error:'Invalid video ID'});return;}
    // Starting takes seconds, so the answer does not wait for it.
    homePlayer.dashboardPick=videoId;
    homePlayer.pick(videoId).catch(e=>eventLog.add('HOME',`playing the picked song failed: ${e.message}`,'error'));
    json(res,202,{ok:true});return;
  }
  if(req.method==='GET'&&req.url==='/api/events'){
    res.writeHead(200,{...headers,'content-type':'text/event-stream','connection':'keep-alive'});subscribers.add(res);res.write(`data: ${JSON.stringify(state())}\n\n`);req.on('close',()=>subscribers.delete(res));return;
  }
  if(req.method==='POST'&&req.url==='/api/observation'){
    const incoming=await body(req);
    const client=config.clients.find(c=>c.id===incoming.clientId&&c.selected);
    if(!client){json(res,403,{ok:false,error:'Unknown client'});return;}
    const expectedHost=new URL(client.url).hostname;
    const remote=req.socket.remoteAddress?.replace(/^::ffff:/,'');
    if(remote!==expectedHost){json(res,403,{ok:false,error:'Client address mismatch'});return;}
    const allowedEvents=new Set(['playing','timeupdate','ended']);
    const validId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{11}$/.test(value);
    if(!validId(incoming.videoId)||!Number.isInteger(incoming.epoch)||!Number.isInteger(incoming.sequence)||!allowedEvents.has(incoming.event)||!Number.isFinite(incoming.position)||!Number.isFinite(incoming.duration)){json(res,400,{ok:false,error:'Invalid observation'});return;}
    if(incoming.epoch!==playback.epoch){eventLog.change(`stale:${client.id}`,client.id,`late report from the replaced playback ${incoming.epoch}, ignored`,'info');json(res,200,{ok:true,ignored:'stale-epoch'});return;}
    // A restarted adapter counts from 1 again, so only compare within one playback.
    const previous=lastObservationSequence.get(incoming.clientId);
    if(previous?.epoch===incoming.epoch&&incoming.sequence<=previous.sequence){eventLog.change(`duplicate:${client.id}`,client.id,`report ignored as duplicate, playback ${incoming.epoch}`,'warn');json(res,200,{ok:true,ignored:'duplicate'});return;}
    lastObservationSequence.set(incoming.clientId,{epoch:incoming.epoch,sequence:incoming.sequence});
    if(previous?.epoch!==incoming.epoch)eventLog.add(client.id,`first report of this playback: ${incoming.event} at ${incoming.position.toFixed(1)} s`);
    if(incoming.event==='ended')console.log('HOME trace:',JSON.stringify({event:'media-transition-signal',cause:incoming.event,at:Date.now(),position:incoming.position,duration:incoming.duration,epoch:incoming.epoch}));
    const measured={event:incoming.event,epoch:incoming.epoch,videoId:incoming.videoId,
      position:incoming.position,duration:incoming.duration,
      receivedAt:Date.now()};
    if(Number.isFinite(incoming.errorMs)){
      Object.assign(measured,{errorMs:incoming.errorMs,muted:incoming.muted===true,mutes:Number(incoming.mutes)||0});
      const before=clientTiming[incoming.clientId]?.last;
      if(Number.isFinite(incoming.peakMs))measured.peakMs=incoming.peakMs;
      measured.traceMute=Number(incoming.traceMute)||0;
      if(Number.isFinite(incoming.rendererGain)&&rendererGain[client.id]!==incoming.rendererGain){
        rendererGain[client.id]=incoming.rendererGain;eventLog.add(client.id,`renderer volume is now ${incoming.rendererGain}`);
      }
      // What the renderer saw around a mute: error, time between its wake-ups
      // and queued audio, one entry for each 10 ms block.
      if(measured.traceMute>(before?.epoch===incoming.epoch?before.traceMute||0:0)&&typeof incoming.trace==='string'&&/^[\d./,-]{1,600}$/.test(incoming.trace)){
        const blocks=incoming.trace.split(',').map(x=>x.split('/'));
        // Three lines: the event log cuts each one at 240 characters.
        for(const [i,name] of ['error ms','wake gap ms','queued frames'].entries())
          eventLog.add(client.id,`mute ${measured.traceMute} ${name}: ${blocks.map(x=>Math.round(Number(x[i])*10)/10).join(' ')}`,'error');
      }
      if(measured.mutes>(before?.epoch===incoming.epoch?before.mutes||0:0)){
        eventLog.add(client.id,`muted to get back in sync (${measured.mutes} in this start)`,'error');
        clientTiming[incoming.clientId]={...clientTiming[incoming.clientId],correction:'muted to resync',lastCorrectionAt:Date.now()};
      }
    }
    clientTiming[incoming.clientId]={...clientTiming[incoming.clientId],last:measured};
    if(!selectedClients().some(c=>c.id===incoming.clientId)||incoming.videoId!==playback.videoId){json(res,200,{ok:true,ignored:'not-current'});return;}
    if(incoming.event==='playing'){
      latestSpeakerPlaying={epoch:incoming.epoch,videoId:incoming.videoId};
      for(const waiter of speakerPlayWaiters){if(waiter.epoch===incoming.epoch&&waiter.videoId===incoming.videoId){clearTimeout(waiter.timer);speakerPlayWaiters.delete(waiter);waiter.resolve(true);}}
    }
    referenceId=selectReference(referenceId,incoming.clientId,clientTiming,selectedClients(),incoming.epoch,Date.now());
    if(incoming.clientId!==referenceId){json(res,200,incoming.event==='ended'?{ok:true,ignored:'reference-still-active'}:{ok:true});return;}
    listening.observe({videoId:incoming.videoId,epoch:incoming.epoch,clientId:incoming.clientId,position:incoming.position,duration:incoming.duration,muted:!groupIsAudible(selectedClients(),clientTiming,rendererGain,incoming.epoch,Date.now())});
    const now=Date.now();
    playback.position=Math.max(0,incoming.position);
    // A speaker reports 'playing' as soon as it sounds, often before it knows the
    // song's length. The phone shows 00:00 until it has the length.
    const lengthArrived=!(playback.duration>0)&&incoming.duration>0;
    playback.duration=Math.max(0,incoming.duration);
    if(playback.duration>0)playback.position=Math.min(playback.position,playback.duration);
    playback.observedAt=now;playback.updatedAt=now;playback.starting=false;
    let observedStatus;
    if(incoming.event==='ended'){
      if(!playback.seekedToEnd){void naturalAdvance(playback.videoId,'media-ended').catch(e=>eventLog.add('HOME',`next song failed: ${e.message}`,'error'));json(res,200,{ok:true,advanced:true});return;}
      playback.paused=true;observedStatus=PLAYER_STATUSES.PAUSED;
    }
    if(incoming.event==='playing'){playback.paused=false;observedStatus=PLAYER_STATUSES.PLAYING;}
    if(incoming.event!=='timeupdate')await homePlayer.notifyExternalStateChange(observedStatus);
    else if(lengthArrived||now-(playback.lastSenderPositionAt||0)>=10000){playback.lastSenderPositionAt=now;await homePlayer.notifyExternalStateChange();}
    json(res,200,{ok:true});return;
  }
  if(req.method==='PUT'&&req.url==='/api/volume'){
    if(foreignOrigin(req)){json(res,403,{error:'Origin mismatch'});return;}
    // The dashboard's master volume: the library tells the phone, so its slider follows.
    const {level}=await body(req);
    if(!Number.isInteger(level)||level<0||level>100)throw Error('Invalid master volume (0 to 100)');
    await homePlayer.setVolume({level,muted:playback.volume.muted});
    json(res,200,state());return;
  }
  if(req.method==='PUT'&&req.url==='/api/playback'){
    if(foreignOrigin(req)){json(res,403,{error:'Origin mismatch'});return;}
    // The dashboard's play and pause: the library tells the phone, so its button follows.
    const {paused}=await body(req);
    if(typeof paused!=='boolean')throw Error('Invalid pause value');
    await (paused?homePlayer.pause():homePlayer.resume());
    json(res,200,state());return;
  }
  if(req.method==='PUT'&&req.url==='/api/window'){
    if(foreignOrigin(req)){json(res,403,{error:'Origin mismatch'});return;}
    // Takes effect from the next song each speaker loads.
    const next=parseWindow(await body(req));
    await store.set('audio-window',next);audioWindow=next;
    eventLog.add('HOME',`audio window: ${next.behind} min behind, ${next.ahead} ahead, ${next.next} of the next song`);
    emit('window-changed');json(res,200,state());return;
  }
  if(req.method==='PUT'&&req.url==='/api/clients'){
    if(foreignOrigin(req)){json(res,403,{error:'Origin mismatch'});return;}
    const incoming=await body(req),next=validate(incoming);
    const before=new Map(config.clients.map(c=>[c.id,c]));
    const tmp=configTmpFile;
    await writeFile(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600});await rename(tmp,configFile);
    config=next;
    if(!config.clients.some(c=>c.selected&&c.id===referenceId))referenceId=null;
    emit('clients-changed');json(res,200,state());
    // A deselected speaker is only paused: it keeps the song loaded, so
    // selecting it again is quick. One that does not answer is told to stop
    // until it does. With none left selected, it is stopped.
    for(const prior of before.values())if(prior.selected&&!next.clients.find(c=>c.id===prior.id&&c.selected)){
      const hold=Boolean(runningGroup&&playback.videoId&&selectedClients().length);
      void apiClient(prior,hold?'pause':'stop',{epoch:playback.epoch}).catch(e=>{console.warn('Nexus deselect:',prior.id,e.message);retryStop(prior);});
    }
    // What each save changed, so a press with no effect is visible too.
    for(const c of next.clients){
      const old=before.get(c.id);if(!old)continue;
      const changes=['selected','delayMs','volumeScale','muted','balance'].filter(k=>old[k]!==c[k]).map(k=>`${k} ${old[k]} to ${c[k]}`);
      if(changes.length)eventLog.add(c.id,`setting changed: ${changes.join(', ')}`);
    }
    // Apply gain/mute immediately. The desired settings persist in home-config.json.
    // No restart/rejoin is necessary just to mute or calibrate volume.
    for(const c of next.clients){
      const old=before.get(c.id);
      if(c.selected && old?.selected && (old.muted!==c.muted||old.volumeScale!==c.volumeScale||old.balance!==c.balance)){
        if(playback.videoId)void sendVolume(c).catch(e=>console.warn('Nexus volume:',c.id,e.message));
      }
    }
    for(const c of next.clients){
      const old=before.get(c.id);
      if(c.selected&&old?.selected&&old.delayMs!==c.delayMs)scheduleRetime(c.id);
    }
    const added=next.clients.filter(c=>c.selected&&!before.get(c.id)?.selected);
    // keepGroupComplete brings a speaker in, at once when just selected.
    if(added.length)void keepGroupComplete(new Set(added.map(c=>c.id))).catch(e=>eventLog.add('HOME',`join check failed: ${e.message}`,'error'));
    return;
  }
  json(res,404,{error:'Not found'});
 }catch(e){json(res,400,{error:e.message},e);}
});
const port=Number(process.env.HOME_PORT||32127);
server.listen(port,'0.0.0.0',()=>console.log(`HOME v2 preview http://<pi-ip>:${port}/ (separate from legacy coordinator)`));
// A selected speaker that is not in a running playback (just selected, back
// again, or it failed) is brought in, at most three times per start. One just selected
// does not wait: its old report may still look fresh.
async function keepGroupComplete(justSelected=new Set()){
 const session=runningGroup;
 const current=()=>runningGroup===session&&playback.epoch===session.epoch&&!playback.paused&&!playback.starting;
 if(!session||!current())return;
 // Soon after a start the others have not had time to count as missing.
 const early=Date.now()-session.since<8000;
 if(early&&!justSelected.size)return;
 const selected=selectedClients();
 const reporting=c=>{const last=clientTiming[c.id]?.last;return last?.epoch===session.epoch&&Date.now()-last.receivedAt<8000;};
 const present=selected.filter(c=>!justSelected.has(c.id)&&reporting(c));
 // With nobody reporting there is nothing to join, as at the end of a song.
 if(!present.length)return;
 for(const c of selected){
  const now=justSelected.has(c.id);
  // One just selected is tried anyway: it was not being polled until now.
  if(session.joining.has(c.id)||(!now&&(early||reporting(c)||!speakers.reachable(c.id)||speakers.playing(c.id,session.epoch))))continue;
  // Selecting a speaker again starts its three attempts over.
  const tried=(!now&&session.attempts.get(c.id))||{count:0,at:0};
  if(tried.count>=3||Date.now()-tried.at<15000)continue;
  session.attempts.set(c.id,{count:tried.count+1,at:Date.now()});session.joining.add(c.id);stopRetries.delete(c.id);
  // A restarted adapter numbers its reports from 1 again.
  lastObservationSequence.delete(c.id);
  eventLog.add(c.id,`joining the running playback, attempt ${tried.count+1} of 3`);
  nativeGroup.join({client:c,session,volume:clientVolume(c),delayMs:c.delayMs||0,stillCurrent:()=>current()&&selectedClients().some(x=>x.id===c.id)})
   .then(()=>{eventLog.add(c.id,'joined the running playback');schedulePreload(session.epoch,[c.id]);},e=>eventLog.add(c.id,`join failed: ${e.message}`,'error'))
   .finally(()=>session.joining.delete(c.id));
 }
}
setInterval(()=>{
 followQueue();
 void keepGroupComplete().catch(e=>eventLog.add('HOME',`join check failed: ${e.message}`,'error'));
},3000).unref();
const [clockHost,clockPort]=(process.env.NEXUS_CLOCK_PROBE||'').split(':');
// A speaker back from being away gets its three join attempts again.
// Asked only while a dashboard is open. Disabled speakers are asked too.
async function deviceVersions(){
 const ask=async url=>{try{const r=await fetch(url,{signal:AbortSignal.timeout(2000)});return r.ok?await r.json():null;}catch{return null;}};
 const store=process.env.NEXUS_STORE_URL;
 await Promise.all([
  ...config.clients.map(async c=>versions.report(c.id,(await ask(`${c.url}/status`))?.version)),
  ...(store?[ask(new URL('/version',store)).then(v=>versions.report('song-store',v))]:[]),
 ]);
 return versions.list(['home',...(store?['song-store']:[]),'clock',...config.clients.map(c=>c.id)]);
}
startMonitor({log:eventLog,clients:selectedClients,clockAddress:clockHost?{host:clockHost,port:Number(clockPort||48790)}:null,
 onPoll:(c,status)=>{if(speakers.polled(c.id,status))runningGroup?.attempts.delete(c.id);}});
eventLog.add('HOME','HOME started');
// A crash skips the shutdown that stops the speakers, and a restarted HOME does
// not know what they are playing.
void queueDispatch('stop',{epoch:playback.epoch}).catch(e=>eventLog.add('HOME',`startup stop failed: ${e.message}`,'error'));
const shutdown=createShutdown({
 stopTimers:()=>{receiverStatus.stop();pairing.stop();},
 stopSpeakers:()=>{listening.break();try{resume.save(playback.videoId,currentPosition(),{playing:!playback.paused,kept:homePlayer.snapshot()});}catch(e){console.log('HOME: resume point not saved',e.message);}playback.epoch++;return queueDispatch('stop',{epoch:playback.epoch});},
 closeServer:()=>{for(const s of subscribers)s.end();server.close();},
 exit:code=>process.exit(code),
});
process.once('SIGINT',()=>{void shutdown();});process.once('SIGTERM',()=>{void shutdown();});
await receiverStatus.start();
