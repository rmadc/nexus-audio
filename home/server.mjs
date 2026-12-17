import {createNaturalAdvance,createListeningTracker,createUnplayableSkipper,keepQueue,pickSong} from './playback.mjs';
import {Store,HomePlaylistRequestHandler,createShutdown,createReceiverStatus,traceSessionLifecycle,tracePlayerState,pendingSong,pauseWhileStarting} from './receiver.mjs';
import {createResumePoint,createPlayOutbox,dataPaths,createVersions,readJson} from './state.mjs';
import {fileURLToPath} from 'node:url';
import {createSpeakerWait,createSpeakerState,startMonitor,DEFAULT_WINDOW,parseWindow} from './speakers.mjs';
import {createGroup} from './group.mjs';
import {createEventLog} from './event-log.mjs';
import {createHttp} from './api/http.mjs';
import {createDashboardRoutes} from './api/dashboard.mjs';
import {createStoreRoutes} from './api/store.mjs';
import {createControlsRoutes} from './api/controls.mjs';
import {createClientsRoutes,validateClients} from './api/clients.mjs';
import http from 'node:http';
import {mkdir,readFile} from 'node:fs/promises';
import {Player,DefaultLogger,PLAYER_STATUSES} from 'yt-cast-receiver';

const speakers=createSpeakerState();
const speakerWait=createSpeakerWait(speakers);
const root=new URL('./',import.meta.url);
const {stateDir,configFile,configTmpFile}=dataPaths(root,process.env.HOME_DATA_DIR);
await mkdir(stateDir,{recursive:true});
const {default:YouTubeApp}=await import(new URL('./lib/app/YouTubeApp.js',import.meta.resolve('yt-cast-receiver')));
const {default:ReceiverSession}=await import(new URL('./lib/app/Session.js',import.meta.resolve('yt-cast-receiver')));
traceSessionLifecycle(ReceiverSession, text=>console.log(text));
const eventLog=createEventLog();
const homeLog=(text,level)=>eventLog.add('HOME',text,level);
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
let config;
try{const previous=JSON.parse(await readFile(configFile,'utf8'));
  config=validateClients(previous);}catch(e){if(e.code!=='ENOENT')throw e;config={clients:[]};}
let connected=0,seq=0;
const clientTiming={};
// HOME uses one fresh observation at a time for its single position display.
// This reference does not direct any speaker and may change when reports stop.
let referenceId=null;
function selectedClients(){return config.clients.filter(c=>c.selected);}
const rendererGain={};
const homeStarted=Date.now();
const nextVideoId=()=>{const queue=homePlayer.queue.getState();return (queue.next||queue.autoplay)?.id;};
const lastObservationSequence=new Map();
const group=createGroup({playback:()=>playback,audioWindow:()=>audioWindow,selectedClients,nextVideoId,eventLog,emit,speakers,speakerWait,clientTiming,lastObservationSequence});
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
function state(){return {ok:true,audioWindow,pairingCode:receiverStatus.code,phoneCount:connected,error:receiverStatus.error,playback:{...playback,position:currentPosition(),gainDb:group.runningGroup?.videoId===playback.videoId?group.runningGroup.gainDb:null},started:homeStarted,clients:config.clients,revision:seq,groupHealth:group.health,syncMonitor:syncSnapshot()};}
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
  const dispatched=await group.queueDispatch('play',{videoId,position,epoch});
  if(playback.epoch!==epoch)return 'superseded';
  const confirmed=dispatched?(!selectedClients().length||await waitForSpeakerPlaying(epoch,videoId)):false;
  if(playback.epoch!==epoch)return 'superseded';
  if(!dispatched||!confirmed){
    playback.paused=true;playback.starting=false;playback.observedAt=Date.now();playback.epoch++;
    console.log('HOME trace:',JSON.stringify({event:'playback-confirmation-failed',at:Date.now(),epoch:playback.epoch,dispatched,confirmed}));
    emit('playback-failed');void group.queueDispatch('stop',{epoch:playback.epoch});return 'failed';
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
// Pause and stop both keep the position, silence the group and start a new epoch, so
// that late reports and a pending start from before are stale.
function halt(){
  listening.break();
  playback.position=currentPosition();playback.paused=true;playback.starting=false;playback.epoch++;
  playback.observedAt=playback.updatedAt=Date.now();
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
    group.requestCache(video.id);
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
  async doPause(){halt();
    emit('pause',{position:Math.round(playback.position*10)/10});
    void group.queueDispatch('pause',{epoch:playback.epoch});return true;}
  async doResume(){
    if(!playback.videoId)return false;
    eventLog.add('HOME','resume asked');
    return (await restartAt(playback.position))==='started';
  }
  async doStop(){console.log('HOME trace:',JSON.stringify({event:'doStop',at:Date.now()}));halt();emit('stop');void group.queueDispatch('stop',{epoch:playback.epoch});return true;}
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
    playback.volume=volume;emit('volume',{volume});void group.queueDispatch('volume',{volume});return true;}
  async doGetPosition(){return this.pendingSong()?.position??currentPosition();}
  async doGetDuration(){return this.pendingSong()?0:playback.duration;}
  async doGetVolume(){return playback.volume;}
}
const logger=new DefaultLogger();logger.setLevel('warn');
const resume=createResumePoint(new URL('resume-point.json',stateDir));
const store=new Store(stateDir);store.setLogger(logger);
let audioWindow=DEFAULT_WINDOW;
try{const saved=await store.get('audio-window');if(saved)audioWindow=parseWindow(saved);}
catch(e){eventLog.add('HOME',`Could not read the audio window: ${e.message}`,'warn');}
// The master volume survives a restart, or the phone would be told 100 %.
const savedLevel=(await store.get('master-volume').catch(()=>null))?.level;
if(Number.isInteger(savedLevel)&&savedLevel>=0&&savedLevel<=100)playback.volume={level:savedLevel,muted:false};
const homePlayer=new HomePlayer();
const unplayable=createUnplayableSkipper({next:()=>homePlayer.next(),epoch:()=>playback.epoch,log:homeLog});
const playerStateTrace=tracePlayerState(homePlayer);
const receiver=new YouTubeApp(homePlayer,{screenName:'Music Nexus',
 // A phone with its screen off drops the link; only a tap on disconnect stops the music.
 resetPlayerOnDisconnectPolicy:'allExplicitlyDisconnected',dataStore:store,logger,playlistRequestHandler:new HomePlaylistRequestHandler()});
const naturalAdvance=createNaturalAdvance({epoch:()=>playback.epoch,player:homePlayer,playing:PLAYER_STATUSES.PLAYING});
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
const receiverStatus=createReceiverStatus({receiver,pairing,emit,log:homeLog,onStarted:()=>{
 const count=receiver.connectedSenders.length;if(count!==connected){connected=count;emit('sender-connect',{connected});}
 if(count)resumeAfterRestart();
},networkProbe:async()=>{
 const response=await fetch('https://www.youtube.com/generate_204',{signal:AbortSignal.timeout(3000)});
 if(!response.ok)throw Error(`Network probe returned ${response.status}`);
}});
const web=createHttp({eventLog});
// Everything the routes need from HOME. What HOME replaces while it runs is reached
// through get and set.
const app={
  ...web,eventLog,emit,state,subscribers,homePlayer,store,listening,root,
  clientTiming,rendererGain,lastObservationSequence,speakerPlayWaiters,configFile,configTmpFile,
  selectedClients,apiClient:group.apiClient,retryStop:group.retryStop,sendVolume:group.sendVolume,scheduleRetime:group.scheduleRetime,keepGroupComplete:group.keepGroupComplete,naturalAdvance,nextVideoId,deviceVersions,
  get playback(){return playback;},
  get config(){return config;},set config(value){config=value;},
  get referenceId(){return referenceId;},set referenceId(value){referenceId=value;},
  get audioWindow(){return audioWindow;},set audioWindow(value){audioWindow=value;},
  get latestSpeakerPlaying(){return latestSpeakerPlaying;},set latestSpeakerPlaying(value){latestSpeakerPlaying=value;},
  get runningGroup(){return group.runningGroup;},
};
const routes=[createDashboardRoutes(app),createStoreRoutes(app),createControlsRoutes(app),createClientsRoutes(app)];
const server=http.createServer(async(req,res)=>{
  try{
    for(const route of routes)if(await route(req,res))return;
    web.json(res,404,{error:'Not found'});
  }catch(e){web.json(res,400,{error:e.message},e);}
});
const port=Number(process.env.HOME_PORT||32127);
server.listen(port,'0.0.0.0',()=>console.log(`HOME listening on port ${port}`));
setInterval(()=>{
 group.followQueue();
 void group.keepGroupComplete().catch(e=>eventLog.add('HOME',`join check failed: ${e.message}`,'error'));
},3000).unref();
const [clockHost,clockPort]=(process.env.NEXUS_CLOCK_PROBE||'').split(':');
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
// A speaker back from being away gets its three join attempts again.
startMonitor({log:eventLog,clients:selectedClients,clockAddress:clockHost?{host:clockHost,port:Number(clockPort||48790)}:null,
 onPoll:(c,status)=>{if(speakers.polled(c.id,status))group.runningGroup?.attempts.delete(c.id);}});
eventLog.add('HOME','HOME started');
// A crash skips the shutdown that stops the speakers, and a restarted HOME does
// not know what they are playing.
void group.queueDispatch('stop',{epoch:playback.epoch}).catch(e=>eventLog.add('HOME',`startup stop failed: ${e.message}`,'error'));
const shutdown=createShutdown({
 stopTimers:()=>{receiverStatus.stop();pairing.stop();},
 stopSpeakers:()=>{listening.break();try{resume.save(playback.videoId,currentPosition(),{playing:!playback.paused,kept:homePlayer.snapshot()});}catch(e){console.log('HOME: resume point not saved',e.message);}playback.epoch++;return group.queueDispatch('stop',{epoch:playback.epoch});},
 closeServer:()=>{for(const s of subscribers)s.end();server.close();},
 exit:code=>process.exit(code),
});
process.once('SIGINT',()=>{void shutdown();});process.once('SIGTERM',()=>{void shutdown();});
await receiverStatus.start();
