import {createHomeBackends} from './home-backends.mjs';
import {dataPaths} from './home-paths.mjs';
import {createDispatchQueue} from './dispatch-queue.mjs';
import {createNativeGroup} from './home-native-group.mjs';
import {readClockNs} from './clock-time.mjs';
import {createEventLog,startMonitor} from './event-log.mjs';

// Native IDs must be explicitly provided: NEXUS_NATIVE_CLIENT_IDS=ID1,ID2
const nativeIds=(process.env.NEXUS_NATIVE_CLIENT_IDS||'').split(',').map(x=>x.trim()).filter(Boolean);
const backendRouter=createHomeBackends({knownNativeIds:nativeIds,send:(c,action,args)=>apiClientRaw(c,action,args),fetchCapabilities:async c=>{
 const started=Date.now();
 try{const r=await fetch(c.url+'/capabilities',{signal:AbortSignal.timeout(2500)});if(!r.ok)throw Error('Capability HTTP '+r.status);return await r.json();}
 catch(e){eventLog.add(c.id,`capability check failed after ${Date.now()-started} ms: ${e.message}`,'error');throw e;}
}});
const nativeGroup=createNativeGroup({backends:backendRouter,clockNs:()=>{
  const [host,port]=(process.env.NEXUS_CLOCK_PROBE||'127.0.0.1:48790').split(':');
  return readClockNs(host,Number(port||48790));
},startLeadMs:500});
// Isolated HOME v2 experiment. Does NOT bind the existing 32124/32125 ports.
// No audio output and no communication with legacy Chrome receivers.
import http from 'node:http';
import {mkdir,readFile,writeFile,appendFile,rename} from 'node:fs/promises';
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
const validId=/^[A-Za-z0-9_-]{1,40}$/;
const eventLog=createEventLog();
function validate(body){
  if(!body || !Array.isArray(body.clients)||body.clients.length>24)throw Error('Invalid clients');
  const ids=new Set();
  return {clients:body.clients.map(c=>{
    if(!validId.test(c.id)||ids.has(c.id)||typeof c.selected!=='boolean'||!Number.isInteger(c.delayMs)||c.delayMs<0||c.delayMs>10000 || typeof c.url!=='string' || !/^http:\/\/(?:192\.168\.[0-9.]+|10\.[0-9.]+|172\.(?:1[6-9]|2[0-9]|3[01])\.[0-9.]+|localhost|127\.0\.0\.1):[0-9]{2,5}$/.test(c.url))throw Error('Invalid client (ID, delay or HTTP URL)');
    ids.add(c.id);
    // A page loaded before an update would have its changes silently ignored.
    if('volumeDb' in c)throw Error('This page is out of date. Reload it (Ctrl+F5) and try again.');
    // Percentage points added to the phone's volume.
    const volumeOffset=c.volumeOffset===undefined?0:c.volumeOffset;
    const muted=c.muted===undefined?false:c.muted;
    if(!Number.isInteger(volumeOffset)||volumeOffset< -100||volumeOffset>100||typeof muted!=='boolean')throw Error('Invalid mute or volume offset (-100 to +100 percentage points)');
    return {id:c.id,url:c.url,selected:c.selected,delayMs:c.delayMs,volumeOffset,muted};
  })};
}
let config;
try{const previous=JSON.parse(await readFile(configFile,'utf8'));
  for(const c of previous.clients||[])if(!c.url)c.url='http://192.168.1.37:32128';
  config=validate(previous);}catch(e){if(e.code!=='ENOENT')throw e;config={clients:[]};}
let code=null,err=null,connected=0,seq=0;
const clientHealth={};
const clientTiming={};
// Keep a stable reference during joins. Choosing the first checkbox afresh on each
// registration would reinterpret offsets when a previously disabled client rejoins.
let leaderId=null;
function selectedClients(){return config.clients.filter(c=>c.selected);}
function leaderClient(){
 const active=selectedClients();
 if(!active.some(c=>c.id===leaderId))leaderId=active[0]?.id||null;
 return active.find(c=>c.id===leaderId)||null;
}
function selectedWithLeaderFirst(){const active=selectedClients(),lead=leaderClient();return lead?[lead,...active.filter(c=>c.id!==lead.id)]:[];}
function clientVolume(c){
 // The phone's volume is the master. The offset is in the same percentage
 // points, so one step here sounds like one step on the phone.
 const master=Number(playback.volume?.level)||0;
 const level=Math.max(0,Math.min(100,Math.round(master+(c.volumeOffset||0))));
 return {level,muted:Boolean(playback.volume?.muted||c.muted)};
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
// A few seconds into a song, the speakers load the next one in the queue, so
// that moving to it does not wait for the download.
function schedulePreload(epoch,ids){
 setTimeout(()=>{
  if(playback.epoch!==epoch)return;
  const queue=homePlayer.queue.getState();
  const videoId=(queue.next||queue.autoplay)?.id;
  if(!videoId||videoId===playback.videoId)return;
  for(const c of selectedClients().filter(c=>ids.includes(c.id)))
   apiClient(c,'preload',{videoId}).then(r=>{if(r?.loading)eventLog.add(c.id,'loading the next song ahead');},
    e=>eventLog.add(c.id,`loading the next song failed: ${e.message}`,'warn'));
 },4000).unref();
}

const confirmations=new Map();
let groupHealth={ok:true,phase:'idle',failures:[],epoch:0};
const nowMono=()=>Number(process.hrtime.bigint())/1e6;
async function probeClock(c){
  const t0=Date.now(),m0=nowMono();
  const r=await fetch(`${c.url}/clock`,{signal:AbortSignal.timeout(1600)});
  if(!r.ok)throw Error(`Clock HTTP ${r.status}`);
  const value=await r.json();const t3=Date.now(),rtt=nowMono()-m0;
  if(!Number.isFinite(value.receivedAt)||!Number.isFinite(value.sentAt))throw Error('Bad clock response');
  const offset=((value.receivedAt-t0)+(value.sentAt-t3))/2;
  return {offsetMs:offset,rttMs:rtt,uncertaintyMs:rtt/2,measuredAt:t3};
}
async function syncClocks(clients){
 await Promise.all(clients.map(async c=>{
  try {const attempts=await Promise.all([probeClock(c),probeClock(c),probeClock(c)]);
   const best=attempts.sort((a,b)=>a.rttMs-b.rttMs)[0];
   clientTiming[c.id]={...clientTiming[c.id],clock:best};
  }catch(e){clientTiming[c.id]={...clientTiming[c.id],clockError:e.message};throw Error(`${c.id} clock: ${e.message}`);}
 }));
}
function playbackConfirmation(epoch,id,videoId,deadlineMs=8000,notBefore=0){
 const key=`${epoch}:${id}:${videoId}`;
 const existing=clientTiming[id]?.last;
 if(existing?.epoch===epoch&&existing?.videoId===videoId&&existing?.event==='playing'&&Date.now()-existing.receivedAt<deadlineMs&&existing.receivedAt>=notBefore)return Promise.resolve(true);
 return new Promise(resolve=>{
   const timer=setTimeout(()=>{confirmations.delete(key);resolve(false);},deadlineMs);
   confirmations.set(key,{resolve,timer,notBefore});
 });
}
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
   for(let attempt=0;attempt<720&&stopRetries.get(c.id)===token;attempt++){
     try{await apiClient(c,'stop',{epoch:playback.epoch});if(stopRetries.get(c.id)===token){stopRetries.delete(c.id);if(attempt)eventLog.add(c.id,'stop reached the speaker after retrying');}return;}
     catch{await new Promise(done=>setTimeout(done,5000));}
   }
 })();
}
// Succeeds when at least one speaker did it; the others are told to stop.
function partial(action,phase,epoch,selected,done){
 const missed=selected.filter((c,i)=>!done[i]);
 if(missed.length===selected.length){for(const c of missed)retryStop(c);return groupFailure(action,selected,missed.map(c=>`${c.id} ${action} failed`));}
 const failures=missed.map(c=>`${c.id} ${action} failed`);
 groupHealth={ok:!failures.length,phase,epoch,failures,at:Date.now()};
 if(failures.length)emit(`speaker-${action}-failed`,{failures});
 for(const c of missed)retryStop(c);
 return true;
}
async function apiClient(c,action,args={}) {
  return backendRouter.dispatch(c,action,args);
}
function apiClientRaw(c,action,args={}) {
  const started=Date.now();
  return fetch(`${c.url}/command`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,args}),signal:AbortSignal.timeout(30000)}).then(async r=>{const x=await r.json();if(!r.ok||!x.ok)throw Error(x.error||`${r.status}`);clientHealth[c.id]={ok:true,at:Date.now()};eventLog.add(c.id,`${action} done in ${Date.now()-started} ms`);return x;}).catch(e=>{eventLog.add(c.id,`${action} failed after ${Date.now()-started} ms: ${e.message}`,'error');clientHealth[c.id]={ok:false,error:String(e.message),at:Date.now()};throw e;});
}
const dispatchQueue=createDispatchQueue();
function queueDispatch(action,args={}) {
  const receivedAt=Date.now();
  return dispatchQueue(async()=>{
    const dispatchStartedAt=Date.now();
    // A newer pause, stop, seek or song replaced this start before its turn.
    if(action==='play'&&args.epoch!==playback.epoch)return false;
    console.log('HOME trace:',JSON.stringify({event:'dispatch-start',action,receivedAt,dispatchStartedAt,queueWaitMs:dispatchStartedAt-receivedAt}));
    eventLog.add('HOME',`sending ${action} to speakers (waited ${dispatchStartedAt-receivedAt} ms in queue)`);
    const selected=selectedClients();
    leaderClient();
    if(!selected.length)return true;
    let succeeded=false;
    // NEXUS_M39_NATIVE_GROUP: opt-in, native-only HOME transaction.
    // No Chromium clock offset, rate servo or manual acoustic delay added to epoch.
    if(process.env.NEXUS_M39_NATIVE_GROUP==='1'){
      // A speaker that does not answer says nothing about the group's kind.
      const answers=await Promise.allSettled(selected.map(c=>backendRouter.resolve(c)));
      const families=answers.filter(a=>a.status==='fulfilled').map(a=>a.value);
      if(!families.length)return groupFailure(action,selected,['No speaker answered']);
      const nativeCount=families.filter(c=>c.family==='native-audio').length;
      if(nativeCount>0){
        if(nativeCount!==families.length)return groupFailure(action,selected,['Mixed native/Chromium group is not supported']);
        if(action==='stop'){
          const results=await nativeGroup.stop(selected);
          return partial(action,'stopped',args.epoch,selected,results.map(r=>r.status==='fulfilled'&&r.value?.ok===true));
        }
        if(action==='pause'){
          const results=await Promise.allSettled(selected.map(c=>apiClient(c,'pause',{epoch:args.epoch})));
          return partial(action,'paused',args.epoch,selected,results.map(r=>r.status==='fulfilled'));
        }
        if(action==='volume'){
          const results=await Promise.allSettled(selected.map(c=>sendVolume(c)));
          // A missed volume change leaves that speaker playing; only report it.
          const missed=selected.filter((c,i)=>results[i].status==='rejected').map(c=>`${c.id} volume failed`);
          if(missed.length)emit('volume-failed',{failures:missed});
          return missed.length<selected.length;
        }
        if(action!=='play')return groupFailure(action,selected,[action+' is not supported for Native Audio yet']);
        if(selected.length===1)return groupFailure(action,selected,['Native solo play not yet integrated']);
        try{
          for(const c of selected)stopRetries.delete(c.id);
          const nativeResult=await nativeGroup.start({
            clients:selected,videoId:args.videoId,epoch:args.epoch,position:Math.max(0,args.position||0),
            volumeById:Object.fromEntries(selected.map(c=>[c.id,clientVolume(c)])),
            fixedDelayMsById:Object.fromEntries(selected.map(c=>[c.id,c.delayMs||0]))
          });
          const failures=nativeResult.failed.map(x=>`${x.id} ${x.error}`);
          // HOME follows one speaker's reports, so it must be one that started.
          if(!nativeResult.started.includes(leaderId))leaderId=nativeResult.started[0];
          groupHealth={ok:!failures.length,phase:'starting',epoch:args.epoch,failures,at:nativeResult.at};
          if(failures.length)emit('speaker-start-failed',{failures});
          for(const c of selected)if(!nativeResult.started.includes(c.id))retryStop(c);
          runningGroup={videoId:args.videoId,epoch:args.epoch,position:nativeResult.position,startNs:nativeResult.startNs,at:nativeResult.at,since:Date.now(),attempts:new Map(),joining:new Set()};
          schedulePreload(args.epoch,nativeResult.started);
          emit('native-group-start',{epoch:args.epoch,at:nativeResult.at,clients:nativeResult.started});
          return true;
        }catch(e){console.log('HOME native failure:',JSON.stringify({message:e.message,details:e.details||null}));return groupFailure(action,selected,[e.message]);}
      }
    }
    if(action==='play' && selected.length>1){
      groupHealth={ok:false,phase:'preparing',epoch:args.epoch,failures:[]};
      try{await syncClocks(selected);}catch(e){console.log('HOME native failure:',JSON.stringify({message:e.message,details:e.details||null}));return groupFailure(action,selected,[e.message]);}
      const ready=await Promise.allSettled(selected.map(c=>apiClient(c,'prepare',{...args,position:Math.max(0,args.position||0)})));
      const failures=ready.flatMap((r,i)=>r.status==='rejected'?[`${selected[i].id} prepare: ${r.reason.message}`]:[]);
      if(failures.length)return groupFailure(action,selected,failures);
      // Apply per-client gain and mute before scheduling. Sending 'volume' after
      // startAt used to cancel its timer in older clients.
      const volumeReady=await Promise.allSettled(selected.map(sendVolume));
      const volumeFailures=volumeReady.flatMap((r,i)=>r.status==='rejected'?[`${selected[i].id} volume: ${r.reason.message}`]:[]);
      if(volumeFailures.length)return groupFailure(action,selected,volumeFailures);
      const at=Date.now()+Math.max(1100,...selected.map(c=>clientTiming[c.id].clock.rttMs*2+500));
      groupHealth={ok:false,phase:'starting',epoch:args.epoch,failures:[]};
      const waits=selected.map(c=>playbackConfirmation(args.epoch,c.id,args.videoId,10000,at-125));
      const scheduled=await Promise.allSettled(selected.map(c=>apiClient(c,'startAt',{
         at:at+clientTiming[c.id].clock.offsetMs+c.delayMs,
         position:Math.max(0,args.position||0),epoch:args.epoch
      })));
      const scheduleFailures=scheduled.flatMap((r,i)=>r.status==='rejected'?[`${selected[i].id} startAt: ${r.reason.message}`]:[]);
      if(scheduleFailures.length){return groupFailure(action,selected,scheduleFailures);}
      const actual=await Promise.all(waits);
      const missed=actual.flatMap((ok,i)=>ok?[]:[`${selected[i].id} playback not confirmed`]);
      if(missed.length)return groupFailure(action,selected,missed);
      succeeded=true;groupHealth={ok:true,phase:'playing',epoch:args.epoch,failures:[],at:Date.now()};
    }else{
      const results=await Promise.allSettled(selected.map(async c=>{
        if(action==='volume')return sendVolume(c);
        const outcome=await apiClient(c,action,args);
        if(action==='play'||action==='resume')await sendVolume(c);
        return outcome;
      }));
      const failures=results.flatMap((r,i)=>r.status==='rejected'?[`${selected[i].id}: ${r.reason.message}`]:[]);
      if(failures.length)return groupFailure(action,selected,failures);
      succeeded=true;
      if(action==='play')groupHealth={ok:true,phase:'playing',epoch:args.epoch,failures:[],at:Date.now()};
    }
    const dispatchFinishedAt=Date.now();
    emit('dispatch',{action,queueMs:dispatchFinishedAt-receivedAt,queueWaitMs:dispatchStartedAt-receivedAt,workMs:dispatchFinishedAt-dispatchStartedAt,online:selected.filter(c=>clientHealth[c.id]?.ok).map(c=>c.id)});
    return succeeded;
  },e=>{
    // Without this, one unreachable speaker could end HOME. The group failure
    // also sends stop to each speaker on its own.
    console.log('HOME dispatch failure:',JSON.stringify({action,message:e.message}));
    return groupFailure(action,selectedClients(),[e.message]);
  });
}

let playback={videoId:null,title:'',artist:'',queuePosition:null,position:0,duration:0,paused:true,volume:{level:100,muted:false},updatedAt:Date.now(),observedAt:Date.now(),epoch:Date.now()};
function currentPosition(){
  let position=playback.position;
  // While a start is pending nothing is audible yet, so the position stands still.
  if(!playback.paused&&!playback.starting&&playback.observedAt)position+=Math.max(0,(Date.now()-playback.observedAt)/1000);
  return playback.duration>0?Math.min(playback.duration,position):Math.max(0,position);
}
const recent=[],subscribers=new Set();
// Lightweight diagnostic snapshot. No intervals, disk writes or chart history on HOME.
function syncSnapshot(now=Date.now()){
 const selected=selectedWithLeaderFirst();
 const leader=leaderClient()?.id;
 const measurements={};
 const analyze=c=>{
   const t=clientTiming[c.id]||{}, obs=t.last, clk=t.clock;
   const age=obs?.receivedAt?now-obs.receivedAt:null;
   const clockAge=clk?.measuredAt?now-clk.measuredAt:null;
   const clockOk=Number.isFinite(clk?.offsetMs)&&Number.isFinite(clk?.uncertaintyMs)&&clockAge!==null&&clockAge<120000;
   const fresh=age!==null&&age>=0&&age<3500&&Number.isFinite(obs?.clientSampledAt)&&Number.isFinite(obs?.position);
   const sameTrack=!!obs?.videoId&&obs.videoId===playback.videoId&&obs.epoch===playback.epoch;
   if(Number.isFinite(obs?.errorMs)){
     const valid=age!==null&&age>=0&&age<3500&&sameTrack;
     return {native:true,ageMs:age,position:obs.position,duration:obs.duration,event:obs.event,
       muted:obs.muted,mutes:obs.mutes,correction:t.correction||null,correctionAt:t.lastCorrectionAt||null,
       driftMs:valid?Math.round((Number.isFinite(obs.peakMs)?obs.peakMs:obs.errorMs)*100)/100:null,targetDriftMs:0,valid,
       status:!valid?'stale-telemetry':obs.muted?'muted':Math.abs(obs.errorMs)>=5?'drifting':'in-sync',
       reason:valid?null:'stale-telemetry'};
   }
   const sampleHome=fresh&&clockOk?obs.clientSampledAt-clk.offsetMs:null;
   const projected=sampleHome!==null?obs.position+(!obs.paused?Math.max(0,now-sampleHome)/1000:0):null;
   return {ageMs:age,clockAgeMs:clockAge,clockOffsetMs:clk?.offsetMs??null,uncertaintyMs:clk?.uncertaintyMs??null,
     sampleHomeMs:sampleHome,position:projected,duration:obs?.duration??null,event:obs?.event??null,
     correction:t.correction||null,correctionAt:t.lastCorrectionAt||null,
     valid:!!(fresh&&clockOk&&sameTrack),reason:!obs?'waiting':!fresh?'stale-telemetry':!clockOk?'clock-unavailable':!sameTrack?'track-mismatch':null};
 };
 for(const c of selected)measurements[c.id]=analyze(c);
 const ref=measurements[leader];
 for(const c of selected){
  const m=measurements[c.id];
  if(m.native)continue;
  if(c.id===leader){m.status=m.valid?'reference':m.reason;m.driftMs=m.valid?0:null;continue;}
  if(!m.valid||!ref?.valid){m.status=m.reason||'reference-unavailable';m.driftMs=null;continue;}
  const quality=m.uncertaintyMs+ref.uncertaintyMs;
  const timeGap=Math.abs(m.sampleHomeMs-ref.sampleHomeMs);
  if(timeGap>2500){m.status='unsynchronized-observations';m.driftMs=null;continue;}
  if(Boolean(clientTiming[c.id]?.last?.paused)!==Boolean(clientTiming[leader]?.last?.paused)){
    m.status='play-state-mismatch';m.driftMs=null;continue;
  }
  m.driftMs=Math.round((m.position-ref.position)*1000);
  m.targetDriftMs=(selected.find(x=>x.id===leader)?.delayMs||0)-(c.delayMs||0);
  m.errorMs=m.driftMs-m.targetDriftMs;
  m.combinedUncertaintyMs=Math.round(quality*10)/10;
  m.status=Math.abs(m.errorMs)>=3000?'out-of-sync':quality>40?'low-clock-confidence':Math.abs(m.errorMs)>=160?'drifting':'in-range';
 }
 return {at:now,leader,measurements};
}
function state(){return {ok:true,kind:'HOME v2 standalone Windows playback trial',pairingCode:code,phoneCount:connected,error:err,playback:{...playback,position:currentPosition()},started:homeStarted,clients:config.clients,volumes:Object.fromEntries(config.clients.map(c=>[c.id,clientVolume(c).level])),revision:seq,recent,clientHealth,clientTiming,groupHealth,syncMonitor:syncSnapshot()};}
function emit(type,data={}){
  ++seq;recent.unshift({type,at:new Date().toISOString(),...data});recent.length=Math.min(recent.length,25);
  const payload=`data: ${JSON.stringify(state())}\n\n`;
  for(const res of subscribers)try{res.write(payload);}catch{subscribers.delete(res);}
  if(type!=='pairing-ready'){
    const {videoId,...shown}=data;
    eventLog.add('HOME',`${type} ${Object.keys(shown).length?JSON.stringify(shown):''}`.trim(),/fail/.test(type)?'error':'info');
  }
  const logData=type==='play'?Object.fromEntries(Object.entries(data).filter(([key])=>key!=='videoId')):data;
  console.log('HOME:',type,JSON.stringify(logData));
}
let latestLeaderPlaying=null;
const leaderPlayWaiters=new Set();
function waitForLeaderPlaying(epoch,videoId){
  if(latestLeaderPlaying?.epoch===epoch&&latestLeaderPlaying.videoId===videoId)return Promise.resolve(true);
  return new Promise(resolve=>{
    const waiter={epoch,videoId,resolve,timer:setTimeout(()=>{leaderPlayWaiters.delete(waiter);resolve(false);},10000)};
    leaderPlayWaiters.add(waiter);
  });
}
// NEXUS_REJOIN_V4: prepare first, then estimate the musical position AT the
// scheduled start from fresh reference telemetry. Never use a pre-prepare
// position with a fixed +0.8s fudge factor.
const joinsInFlight=new Map();
function leaderProjectedAt(at){
 const leader=leaderClient();const t=leader&&clientTiming[leader.id];
 const obs=t?.last,clk=t?.clock;
 if(obs?.videoId===playback.videoId&&obs.epoch===playback.epoch&&
    !obs.paused&&Number.isFinite(obs.position)&&Number.isFinite(obs.clientSampledAt)&&
    Number.isFinite(clk?.offsetMs)&&Date.now()-obs.receivedAt<2800){
   return Math.max(0,obs.position+(at-(obs.clientSampledAt-clk.offsetMs))/1000);
 }
 return Math.max(0,currentPosition()+Math.max(0,at-Date.now())/1000);
}
async function joinSpeaker(c,epoch,videoId){
 const marker=Symbol(c.id);joinsInFlight.set(c.id,marker);
 const stillCurrent=()=>joinsInFlight.get(c.id)===marker&&playback.epoch===epoch&&playback.videoId===videoId&&
   Boolean(config.clients.find(x=>x.id===c.id&&x.selected));
 try{
  if(!stillCurrent())return;
  // First speaker selected mid-song: no reference to align with.
  const other=selectedClients().find(x=>x.id!==c.id);
  if(!other){
   const pos=currentPosition();await apiClient(c,'play',{videoId,position:pos,epoch});
   if(stillCurrent())await sendVolume(c);
   if(stillCurrent())groupHealth={ok:true,phase:'playing',epoch,failures:[],at:Date.now()};
   return;
  }
  groupHealth={ok:false,phase:'joining',epoch,failures:[],joining:c.id,at:Date.now()};emit('client-joining',{clientId:c.id});
  await apiClient(c,'prepare',{videoId,position:Math.max(0,currentPosition()),epoch,role:'follower'});
  if(!stillCurrent())return;
  // Explicitly calibrate the new clock after preparation. An earlier offset may be stale.
  await syncClocks([c]);
  if(!stillCurrent())return;
  await sendVolume(c);
  if(!stillCurrent())return;
  const clock=clientTiming[c.id]?.clock;
  const leader=leaderClient();
  const leadDelay=leader?.delayMs||0;
  const at=Date.now()+Math.max(750,Math.ceil((clock?.rttMs||0)*2+450));
  const musicalAt=leaderProjectedAt(at);
  // Delay is a relative acoustic calibration target, not an old-position fudge.
  const position=Math.max(0,musicalAt-(c.delayMs-leadDelay)/1000);
  const confirmation=playbackConfirmation(epoch,c.id,videoId,8000,at-125);
  await apiClient(c,'startAt',{position,at:at+(clock?.offsetMs||0),epoch,role:'follower'});
  if(!stillCurrent())return;
  const playing=await confirmation;
  if(!stillCurrent())return;
  if(!playing)throw Error('actual playback not confirmed');
  groupHealth={ok:true,phase:'playing',epoch,failures:[],at:Date.now()};
  clientTiming[c.id]={...clientTiming[c.id],servoFilter:null,driftCount:0,correction:'rejoined-confirmed'};
  emit('client-joined',{clientId:c.id,position:Math.round(position*1000)/1000});
 }catch(e){
  if(stillCurrent()){
   groupHealth={ok:false,phase:'degraded',epoch,failures:[`${c.id} join: ${e.message}`],at:Date.now()};
   emit('client-join-failed',{clientId:c.id,error:e.message});
   void apiClient(c,'stop',{epoch}).catch(()=>{});
  }
 }finally{if(joinsInFlight.get(c.id)===marker)joinsInFlight.delete(c.id);}
}
const nativeSelected=()=>process.env.NEXUS_M39_NATIVE_GROUP==='1' && selectedClients().some(c=>nativeIds.includes(c.id));
// Starts the speakers and waits for the lead speaker to report that it plays.
// Returns 'started', 'failed', or 'superseded' when a newer command took over.
async function startPlayback(videoId,position,callbackAt){
  const epoch=playback.epoch;
  playback.starting=true;
  const dispatched=await queueDispatch('play',{videoId,position,epoch});
  if(playback.epoch!==epoch)return 'superseded';
  const leader=leaderClient();
  const confirmed=dispatched?(!leader||await waitForLeaderPlaying(epoch,videoId)):false;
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
  latestLeaderPlaying=null;
  return startPlayback(playback.videoId,target,Date.now());
}
class HomePlayer extends Player {
  // The library switches its queue and reports "loading" before it calls doPlay.
  // Until then, report the new song's start, not the old song's position.
  play(video,position,AID){this.requested={id:video.id,position:position||0};return super.play(video,position,AID);}
  pendingSong(){const next=this.requested;return next&&this.queue.current?.id===next.id&&playback.videoId!==next.id?next:null;}
  async doPlay(video,position){
    const callbackAt=Date.now();
    playback={...playback,videoId:video.id,title:'',artist:'',queuePosition:Number.isInteger(video.context?.index)?video.context.index:null,position,duration:0,paused:false,updatedAt:Date.now(),observedAt:Date.now(),epoch:playback.epoch+1,lastSeekAt:0,seekedToEnd:false,seekTarget:0};
    latestLeaderPlaying=null;
    console.log('HOME trace:',JSON.stringify({event:'doPlay',at:callbackAt,epoch:playback.epoch}));
    eventLog.add('HOME','phone asked to play');
    // A newer command counts as success here: it reports the phone's state itself.
    return (await startPlayback(video.id,position,callbackAt))!=='failed';
  }
  async doPause(){const native=nativeSelected();playback.position=currentPosition();playback.paused=true;playback.starting=false;playback.observedAt=Date.now();playback.updatedAt=Date.now();
    // Native speakers hold the loaded song; resume starts it again at this
    // position. The new epoch makes late reports and a pending start from before the pause stale.
    if(native)playback.epoch++;
    emit('pause',{position:Math.round(playback.position*10)/10});
    void queueDispatch('pause',{epoch:playback.epoch});return true;}
  async doResume(){
    if(!nativeSelected()){playback.paused=false;playback.observedAt=Date.now();playback.updatedAt=Date.now();emit('resume');void queueDispatch('resume',{videoId:playback.videoId,position:playback.position,epoch:playback.epoch});return true;}
    if(!playback.videoId)return false;
    eventLog.add('HOME','phone asked to resume');
    return (await restartAt(playback.position))==='started';
  }
  async doStop(){console.log('HOME trace:',JSON.stringify({event:'doStop',at:Date.now()}));playback.position=currentPosition();playback.paused=true;playback.starting=false;if(nativeSelected())playback.epoch++;playback.observedAt=Date.now();playback.updatedAt=Date.now();emit('stop');void queueDispatch('stop',{epoch:playback.epoch});return true;}
  async doSeek(position){playback.position=playback.duration>0?Math.min(position,playback.duration):Math.max(0,position);playback.observedAt=Date.now();playback.lastSeekAt=Date.now();playback.seekTarget=playback.position;playback.seekedToEnd=playback.duration>0&&playback.position>=playback.duration-0.5;playback.updatedAt=Date.now();emit('seek',{position:playback.position});
    if(!nativeSelected()){void queueDispatch('seek',{position:playback.position,epoch:playback.epoch});return true;}
    // While paused, only remember the spot: the library calls resume next.
    if(playback.paused)return true;
    return (await restartAt(playback.position))==='started';
  }
  async doSetVolume(volume){playback.volume=volume;emit('volume',{volume});void queueDispatch('volume',{volume});return true;}
  async doGetPosition(){return this.pendingSong()?.position??currentPosition();}
  async doGetDuration(){return this.pendingSong()?0:playback.duration;}
  async doGetVolume(){return playback.volume;}
}
// Temporary probe: what the phone sends with a queue, to see whether it names the
// playlist. The library hands each such payload to its debug log. Only these
// values are logged. Others, such as the ctt token, are logged by name only.
const probeValues=['listId','currentIndex','videoId','currentTime'];
// These may hold account data, so they go only to a private file in the data
// volume, never to the event log. At most 40 casts per start.
const privateFields=['listId','currentIndex','videoId','params','playerParams','videoEntry','eventDetails'];
let privateCasts=0;
function keepPrivately(kind,payload){
  if(privateCasts>=40)return;
  privateCasts++;
  const record={at:Date.now(),kind};
  for(const k of privateFields)if(k in payload)record[k]=payload[k];
  void appendFile(new URL('cast-probe.jsonl',stateDir),JSON.stringify(record)+String.fromCharCode(10),{mode:0o600})
    .catch(e=>eventLog.add('HOME',`cast probe file failed: ${e.message}`,'warn'));
}
class ProbeLogger extends DefaultLogger {
  debug(...args){
    const kind=/'(setPlaylist|updatePlaylist)' message payload/.exec(String(args[0]))?.[1];
    if(kind&&args[1]&&typeof args[1]==='object'){
      const payload=args[1];
      eventLog.add('HOME',`cast ${kind} fields: ${Object.keys(payload).join(' ')}`);
      const shown=probeValues.filter(k=>k in payload).map(k=>`${k}=${String(payload[k]).slice(0,64)}`);
      if(typeof payload.videoIds==='string')shown.push(`videoIds: ${payload.videoIds.split(',').length}`);
      keepPrivately(kind,payload);
      eventLog.add('HOME',`cast ${kind} values: ${shown.join(' ')}`);
    }
    super.debug(...args);
  }
}
const logger=new ProbeLogger();logger.setLevel('warn');
const store=new Store();store.setLogger(logger);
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
const receiver=new YouTubeApp(homePlayer,{screenName:'Music Nexus',dataStore:store,logger,playlistRequestHandler:new HomePlaylistRequestHandler()});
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
receiver.on('error',e=>{err=e.message;emit('error',{error:err});});
receiver.on('terminate',e=>{err=e.message;emit('terminated',{error:err});});
receiver.on('senderConnect',()=>{connected=receiver.connectedSenders.length;emit('sender-connect',{connected});});
receiver.on('senderDisconnect',(_sender,implicit)=>{connected=receiver.connectedSenders.length;emit('sender-disconnect',{connected,implicit});});
const pairing=receiver.getPairingCodeRequestService();
pairing.on('response',v=>{code=String(v).replace(/\D/g,'').replace(/(.{3})/g,'$1 ').trim();err=null;emit('pairing-ready');});
pairing.on('error',e=>{err=e.message;emit('pairing-error',{error:err});});
const headers={'cache-control':'no-store','x-content-type-options':'nosniff'};
const json=(res,status,obj)=>res.writeHead(status,{...headers,'content-type':'application/json'}).end(JSON.stringify(obj));
async function body(req){let text='';for await(const part of req){text+=part;if(text.length>8192)throw Error('Too large');}return JSON.parse(text);}
const html=await readFile(new URL('./ui/index.html',root));
const css=await readFile(new URL('./ui/style.css',root));
const js=await readFile(new URL('./ui/app.js',root));
const nexusFavicon=await readFile(new URL('./ui/favicon-heart-32.png',root));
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

 if(req.method==='GET'&&req.url==='/favicon-heart-32.png'){res.writeHead(200,{'content-type':'image/png','cache-control':'public, max-age=3600'});res.end(nexusFavicon);return;}

 try{
  if(req.method==='GET'&&req.url==='/'){res.writeHead(200,{...headers,'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'self'; connect-src 'self'; img-src 'self' https://i.ytimg.com; style-src 'self'; script-src 'self'; object-src 'none'"}).end(html);return;}
  if(req.method==='GET'&&req.url==='/style.css'){res.writeHead(200,{...headers,'content-type':'text/css'}).end(css);return;}
  if(req.method==='GET'&&req.url==='/app.js'){res.writeHead(200,{...headers,'content-type':'text/javascript'}).end(js);return;}
  if(req.method==='GET'&&req.url==='/api/state'){json(res,200,state());return;}
  if(req.method==='GET'&&/^\/api\/log(\?after=\d+)?$/.test(req.url)){json(res,200,eventLog.since(Number(req.url.split('=')[1]||0)));return;}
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
    const allowedEvents=new Set(['playing','pause','ended','timeupdate','seeking','seeked','loadedmetadata','durationchange','track-change']);
    const validId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{11}$/.test(value);
    if(!validId(incoming.videoId)||!Number.isInteger(incoming.epoch)||!Number.isInteger(incoming.sequence)||!allowedEvents.has(incoming.event)||!Number.isFinite(incoming.position)||!Number.isFinite(incoming.duration)){json(res,400,{ok:false,error:'Invalid observation'});return;}
    if(incoming.epoch!==playback.epoch){eventLog.change(`stale:${client.id}`,client.id,`late report from the replaced playback ${incoming.epoch}, ignored`,'info');json(res,200,{ok:true,ignored:'stale-epoch'});return;}
    // A restarted adapter counts from 1 again, so only compare within one playback.
    const previous=lastObservationSequence.get(incoming.clientId);
    if(previous?.epoch===incoming.epoch&&incoming.sequence<=previous.sequence){eventLog.change(`duplicate:${client.id}`,client.id,`report ignored as duplicate, playback ${incoming.epoch}`,'warn');json(res,200,{ok:true,ignored:'duplicate'});return;}
    lastObservationSequence.set(incoming.clientId,{epoch:incoming.epoch,sequence:incoming.sequence});
    if(previous?.epoch!==incoming.epoch)eventLog.add(client.id,`first report of this playback: ${incoming.event} at ${incoming.position.toFixed(1)} s`);
    if(incoming.event==='ended'||incoming.event==='track-change')console.log('HOME trace:',JSON.stringify({event:'media-transition-signal',cause:incoming.event,at:Date.now(),position:incoming.position,duration:incoming.duration,epoch:incoming.epoch}));
    const measured={event:incoming.event,epoch:incoming.epoch,videoId:incoming.videoId,
      position:incoming.position,duration:incoming.duration,paused:incoming.paused,
      clientSampledAt:Number.isFinite(incoming.sampledAt)?incoming.sampledAt:null,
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
    if(incoming.event==='playing'){
      const key=`${incoming.epoch}:${incoming.clientId}:${incoming.videoId}`;
      const confirmation=confirmations.get(key);
      if(confirmation&&Date.now()>=confirmation.notBefore){clearTimeout(confirmation.timer);confirmations.delete(key);confirmation.resolve(true);}
    }
    const leader=leaderClient()?.id;
    if(incoming.clientId!==leader){
      // Compare equivalent timestamps only when a recent clock estimate exists.
      const lead=clientTiming[leader]?.last, offset=clientTiming[incoming.clientId]?.clock?.offsetMs;
      const leadOffset=clientTiming[leader]?.clock?.offsetMs;
      if(await backendRouter.correctionsAllowed(client) && lead&&Number.isFinite(offset)&&Number.isFinite(leadOffset)&&
         lead.videoId===incoming.videoId&&lead.epoch===incoming.epoch&&
         !lead.paused&&!incoming.paused&&lead.clientSampledAt&&incoming.sampledAt&&
         Date.now()-lead.receivedAt<4000){
        const leaderAtHome=lead.clientSampledAt-leadOffset;
        const followerAtHome=incoming.sampledAt-offset;
        const deltaMs=((incoming.position-(lead.position+(followerAtHome-leaderAtHome)/1000))*1000);
        const timing=clientTiming[incoming.clientId];timing.driftMs=Math.round(deltaMs);
        timing.driftAt=Date.now();
        // No automatic correction until timestamp quality is established with two clients.
        const quality=(clientTiming[incoming.clientId]?.clock?.uncertaintyMs||Infinity)+(clientTiming[leader]?.clock?.uncertaintyMs||Infinity);
        // NEXUS_ADAPTIVE_SERVO_V2: low-pass observations; rate servo for bounded persistent offsets.
        const quietSince=Math.max(groupHealth.at||0,playback.lastSeekAt||0);
        const settled=Date.now()-quietSince>=3500;
        const clockGood=Number.isFinite(quality)&&quality<=55;
        // NEXUS_CALIBRATION_TARGET_V3: target position is shifted by user-calibrated client delay.
        // If follower is scheduled later, it should remain behind by that configured relative delay.
        const leadConfig=config.clients.find(c=>c.id===leader);
        const targetDriftMs=(leadConfig?.delayMs||0)-(client.delayMs||0);
        const drift=deltaMs-targetDriftMs;
        const previous=timing.servoFilter;
        timing.servoFilter=Number.isFinite(previous)?previous*0.72+drift*0.28:drift;
        const filtered=timing.servoFilter;
        const now=Date.now();
        const deadband=Math.max(25,Math.min(45,quality*0.8));
        if(!settled||!clockGood||!groupHealth.ok||playback.paused||Math.abs(drift)>=3000){
          timing.driftCount=0;
          timing.servoFilter=null;
          timing.correction=!settled?'transition-settling':!clockGood?'insufficient-clock-quality':'out-of-range';
        }else if(Math.abs(filtered)<deadband){
          timing.driftCount=0;
          timing.correction='in-range';
        }else{
          const sign=Math.sign(filtered);
          timing.driftCount=timing.servoDirection===sign?(timing.driftCount||0)+1:1;
          timing.servoDirection=sign;
          if(timing.driftCount>=4 && now-(timing.lastCorrectionAt||0)>4000){
            timing.driftCount=0;timing.lastCorrectionAt=now;
            if(Math.abs(filtered)>300){
              const leaderPosAtNow=lead.position+(Date.now()-(lead.clientSampledAt-leadOffset))/1000;
              const correctionPosition=Math.max(0,leaderPosAtNow+targetDriftMs/1000);
              // A seek is preferable to trying to recover seconds of mismatch at ±3.5%.
              timing.correction='large-offset-seek-requested';
              void apiClient(client,'seek',{position:correctionPosition,epoch:playback.epoch}).then(()=>{
                timing.correction='large-offset-seek-sent';timing.servoFilter=null;
              }).catch(e=>{timing.correction=`failed: ${e.message}`;});
            }else{
              // A follower ahead of the leader slows down; behind speeds up.
              // 3.5% max adjustment, auto-expiring on the client after 4 seconds.
              const adjustment=Math.min(0.035,Math.max(0.012,Math.abs(filtered)/4000));
              const rate=1-sign*adjustment;
              timing.correction='rate-requested';
              console.log('NEXUS sync:',JSON.stringify({action:'rate-adjust',client:incoming.clientId,filteredDriftMs:Math.round(filtered),uncertaintyMs:Math.round(quality),rate,epoch:playback.epoch}));
              void apiClient(client,'rateAdjust',{rate,durationMs:4000,epoch:playback.epoch}).then(()=>{
                timing.correction='rate-sent';
              }).catch(e=>{timing.correction=`failed: ${e.message}`;});
            }
          }
        }
      }

      if(incoming.event==='track-change')void apiClient(client,'play',{videoId:playback.videoId,position:currentPosition(),epoch:playback.epoch,role:'follower'}).catch(()=>{});
      json(res,200,{ok:true,ignored:'follower'});return;
    }
    if(incoming.videoId!==playback.videoId){
      if(playback.seekedToEnd){playback.position=playback.duration;playback.paused=true;playback.observedAt=Date.now();await homePlayer.notifyExternalStateChange(PLAYER_STATUSES.PAUSED);}
      else if(!incoming.seeking)await naturalAdvance(playback.videoId,incoming.event==='track-change'?'chrome-autoplay':'track-id-change');
      json(res,200,{ok:true,reconciled:true});return;
    }
    if(incoming.clientId===leader&&incoming.event==='playing'){
      latestLeaderPlaying={epoch:incoming.epoch,videoId:incoming.videoId};
      for(const waiter of leaderPlayWaiters){if(waiter.epoch===incoming.epoch&&waiter.videoId===incoming.videoId){clearTimeout(waiter.timer);leaderPlayWaiters.delete(waiter);waiter.resolve(true);}}
    }
    const now=Date.now();
    if(typeof incoming.title==='string'&&incoming.title.length<200&&incoming.title.trim())playback.title=incoming.title;
    if(typeof incoming.artist==='string'&&incoming.artist.length<140&&incoming.artist.trim())playback.artist=incoming.artist;
    playback.position=Math.max(0,incoming.position);
    playback.duration=Math.max(0,incoming.duration);
    if(playback.duration>0)playback.position=Math.min(playback.position,playback.duration);
    playback.observedAt=now;playback.updatedAt=now;playback.starting=false;
    let observedStatus;
    if(incoming.event==='ended'){
      if(!playback.seekedToEnd&&!incoming.seeking){void naturalAdvance(playback.videoId,'media-ended').catch(e=>eventLog.add('HOME',`next song failed: ${e.message}`,'error'));json(res,200,{ok:true,advanced:true});return;}
      playback.paused=true;observedStatus=PLAYER_STATUSES.PAUSED;
    }
    if(incoming.event==='playing'){playback.paused=false;observedStatus=PLAYER_STATUSES.PLAYING;}
    else if(incoming.event==='pause'&&incoming.commandAction!=='prepare'&&incoming.commandAction!=='startAt'){playback.paused=true;observedStatus=PLAYER_STATUSES.PAUSED;}
    if(incoming.event==='seeking'||incoming.event==='seeked'){
      playback.lastSeekAt=now;playback.seekTarget=playback.position;
      playback.seekedToEnd=playback.duration>0&&playback.position>=playback.duration-0.5;
    }else if(incoming.event==='timeupdate'&&playback.seekedToEnd&&incoming.position>playback.seekTarget+0.2)playback.seekedToEnd=false;
    if(incoming.event!=='timeupdate')await homePlayer.notifyExternalStateChange(observedStatus);
    else if(now-(playback.lastSenderPositionAt||0)>=900){playback.lastSenderPositionAt=now;await homePlayer.notifyExternalStateChange();}
    json(res,200,{ok:true});return;
  }
  if(req.method==='POST'&&req.url==='/api/client-register'){
    // M47: opt-in authenticated registration only. This guards only /api/client-register.
    const registrationToken=process.env.NEXUS_REGISTRATION_TOKEN;
    if(!registrationToken || Buffer.byteLength(registrationToken,'utf8')<32){json(res,403,{error:'HOME registration disabled'});return;}
    const supplied=req.headers['x-nexus-registration-token'];
    const expectedBytes=Buffer.from(registrationToken,'utf8');
    const suppliedBytes=Buffer.from(typeof supplied==='string'?supplied:'','utf8');
    if(expectedBytes.length!==suppliedBytes.length || !((await import('node:crypto')).timingSafeEqual(expectedBytes,suppliedBytes))){json(res,403,{error:'Registration authorization failed'});return;}

    // A client calls HOME from its LAN address; never trust an IP supplied in JSON.
    const remote=req.socket.remoteAddress?.replace(/^::ffff:/,'');
    const privateIP=/^(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
    if(!privateIP.test(remote||'')){json(res,403,{error:'LAN registration only'});return;}
    const registration=await body(req);
    if(!validId.test(registration.id)||!Number.isInteger(registration.port)||registration.port<1024||registration.port>65535){json(res,400,{error:'Invalid client identity or port'});return;}
    const url=`http://${remote}:${registration.port}`;
    const prior=config.clients.find(c=>c.id===registration.id);
    const changed=!prior||prior.url!==url;
    if(!prior&&config.clients.length>=24){json(res,409,{error:'Client limit reached'});return;}
    if(changed){
      const candidate={clients:prior?config.clients.map(c=>c.id===registration.id?{...c,url}:c):[...config.clients,{id:registration.id,url,selected:false,delayMs:0,volumeOffset:0,muted:false}]};
      const updated=validate(candidate),tmp=configTmpFile;
      await writeFile(tmp,JSON.stringify(updated,null,2)+'\n',{mode:0o600});await rename(tmp,configFile);
      config=updated;emit(prior?'client-address-updated':'client-registered',{clientId:registration.id});
    }
    clientHealth[registration.id]={...clientHealth[registration.id],registeredAt:Date.now(),online:true};
    json(res,200,{ok:true,id:registration.id,url,selected:config.clients.find(c=>c.id===registration.id).selected});return;
  }
  if(req.method==='PUT'&&req.url==='/api/clients'){
    if(req.headers.origin && req.headers.origin!==`http://${req.headers.host}`){json(res,403,{error:'Origin mismatch'});return;}
    const incoming=await body(req),next=validate(incoming);
    const before=new Map(config.clients.map(c=>[c.id,c]));
    const previousLeader=leaderId;
    const tmp=configTmpFile;
    await writeFile(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600});await rename(tmp,configFile);
    config=next;
    if(!config.clients.some(c=>c.selected&&c.id===previousLeader))leaderId=null;
    leaderClient();
    emit('clients-changed');json(res,200,state());
    // Silence deselected clients, including their scheduled browser playback. A
    // native speaker is only paused: it keeps the song loaded, so selecting it
    // again is quick. One that does not answer is told to stop until it does.
    for(const prior of before.values())if(prior.selected&&!next.clients.find(c=>c.id===prior.id&&c.selected)){
      joinsInFlight.delete(prior.id);
      const hold=Boolean(runningGroup&&playback.videoId&&nativeSelected());
      void apiClient(prior,hold?'pause':'stop',{epoch:playback.epoch}).catch(e=>{console.warn('Nexus deselect:',prior.id,e.message);retryStop(prior);});
    }
    // What each save changed, so a press with no effect is visible too.
    for(const c of next.clients){
      const old=before.get(c.id);if(!old)continue;
      const changes=['selected','delayMs','volumeOffset','muted'].filter(k=>old[k]!==c[k]).map(k=>`${k} ${old[k]} to ${c[k]}`);
      if(changes.length)eventLog.add(c.id,`setting changed: ${changes.join(', ')}`);
    }
    // Apply gain/mute immediately. The desired settings persist in home-config.json.
    // No restart/rejoin is necessary just to mute or calibrate volume.
    for(const c of next.clients){
      const old=before.get(c.id);
      if(c.selected && old?.selected && (old.muted!==c.muted||old.volumeOffset!==c.volumeOffset)){
        if(playback.videoId)void sendVolume(c).catch(e=>console.warn('Nexus volume:',c.id,e.message));
      }
    }
    for(const c of next.clients){
      const old=before.get(c.id);
      if(c.selected&&old?.selected&&old.delayMs!==c.delayMs)scheduleRetime(c.id);
    }
    const added=next.clients.filter(c=>c.selected&&!before.get(c.id)?.selected);
    // Native speakers are brought in by keepGroupComplete, at once when just
    // selected.
    if(added.length)void keepGroupComplete(new Set(added.map(c=>c.id))).catch(e=>eventLog.add('HOME',`join check failed: ${e.message}`,'error'));
    if(playback.videoId && !playback.paused && !nativeSelected()){
      for(const c of added)void joinSpeaker(c,playback.epoch,playback.videoId);
    }
    return;
  }
  json(res,404,{error:'Not found'});
 }catch(e){json(res,400,{error:e.message});}
});
const port=Number(process.env.HOME_PORT||32127);
server.listen(port,'0.0.0.0',()=>console.log(`HOME v2 preview http://<pi-ip>:${port}/ (separate from legacy coordinator)`));
// Keep clock estimates fresh independently of track changes. One lightweight
// 3-probe calibration per selected client every 45 seconds; never block playback.
let clockRefreshRunning=false;
// A selected speaker that is not reporting a running playback (just selected,
// or it failed) is brought in, at most three times per start. One just selected
// does not wait: its old report may still look fresh.
async function keepGroupComplete(justSelected=new Set()){
 const session=runningGroup;
 const current=()=>runningGroup===session&&playback.epoch===session.epoch&&!playback.paused&&!playback.starting;
 if(!session||!nativeSelected()||!current())return;
 // Soon after a start the others have not had time to count as missing.
 const early=Date.now()-session.since<8000;
 if(early&&!justSelected.size)return;
 const selected=selectedClients();
 const reporting=c=>{const last=clientTiming[c.id]?.last;return last?.epoch===session.epoch&&Date.now()-last.receivedAt<8000;};
 const present=selected.filter(c=>!justSelected.has(c.id)&&reporting(c));
 // With nobody reporting there is nothing to join, as at the end of a song.
 if(!present.length)return;
 if(!present.some(c=>c.id===leaderId))leaderId=present[0].id;
 for(const c of selected){
  const now=justSelected.has(c.id);
  if(session.joining.has(c.id)||(!now&&(early||reporting(c))))continue;
  // Selecting a speaker again starts its three attempts over.
  const tried=(!now&&session.attempts.get(c.id))||{count:0,at:0};
  if(tried.count>=3||Date.now()-tried.at<15000)continue;
  session.attempts.set(c.id,{count:tried.count+1,at:Date.now()});session.joining.add(c.id);stopRetries.delete(c.id);
  eventLog.add(c.id,`joining the running playback, attempt ${tried.count+1} of 3`);
  nativeGroup.join({client:c,session,volume:clientVolume(c),delayMs:c.delayMs||0,stillCurrent:()=>current()&&selectedClients().some(x=>x.id===c.id)})
   .then(()=>eventLog.add(c.id,'joined the running playback'),e=>eventLog.add(c.id,`join failed: ${e.message}`,'error'))
   .finally(()=>session.joining.delete(c.id));
 }
}
setInterval(()=>void keepGroupComplete().catch(e=>eventLog.add('HOME',`join check failed: ${e.message}`,'error')),3000).unref();
const clockRefreshTimer=setInterval(async()=>{
 if(clockRefreshRunning||closing)return;
 const selected=selectedClients();
 if(!selected.length)return;
 clockRefreshRunning=true;
 try{
  await Promise.allSettled(selected.map(async c=>{
   try{
    const probes=await Promise.all([probeClock(c),probeClock(c),probeClock(c)]);
    const best=probes.sort((a,b)=>a.rttMs-b.rttMs)[0];
    clientTiming[c.id]={...clientTiming[c.id],clock:best,clockError:null};
   }catch(e){clientTiming[c.id]={...clientTiming[c.id],clockError:e.message};}
  }));
 }finally{clockRefreshRunning=false;}
},45000);
clockRefreshTimer.unref?.();
const [clockHost,clockPort]=(process.env.NEXUS_CLOCK_PROBE||'').split(':');
startMonitor({log:eventLog,clients:selectedClients,clockAddress:clockHost?{host:clockHost,port:Number(clockPort||48790)}:null});
eventLog.add('HOME','HOME started');
let closing=false;
async function shutdown(){if(closing)return;closing=true;clearInterval(clockRefreshTimer);pairing.stop();await receiver.stop().catch(()=>{});for(const s of subscribers)s.end();server.close();}
process.once('SIGINT',()=>{void shutdown();});process.once('SIGTERM',()=>{void shutdown();});
try{await receiver.start();pairing.start();}catch(e){err=e.message;emit('startup-error',{error:err});}
