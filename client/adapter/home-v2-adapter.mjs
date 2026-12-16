// HOME v2 adapter. Runs the renderer itself and controls it through its pipes.
// It runs where the audio device can be opened: on Windows in the user's
// desktop session, on Linux as a user in the audio group.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn,spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {RendererProcess} from './renderer-process.mjs';
// Written into each release by the deploy script. Read at start, so it names the running build.
const buildVersion=(()=>{try{return JSON.parse(fs.readFileSync(new URL('./version.json',import.meta.url),'utf8'));}catch{return null;}})();

// What differs between the systems a speaker can run on. `lab` is the client
// folder, relative to the home directory.
export const PLATFORMS=Object.freeze({
 win32:Object.freeze({output:'wasapi',lab:['Code','nexus-wasapi-lab'],renderer:'nexus-live-wasapi.exe',ytDlp:'yt-dlp.exe',ffmpeg:'ffmpeg.exe',
   exclusiveOutput:false}),
 // The ALSA renderer takes the sound card for itself while it plays.
 linux:Object.freeze({output:'alsa',lab:['nexus-client'],renderer:'nexus-live-alsa',ytDlp:'yt-dlp',ffmpeg:'ffmpeg',exclusiveOutput:true})
});
const defaults={port:32129,deviceId:os.hostname()};
const PREPARE_LIMIT_MS=28000;
const HEARTBEAT_LIMIT_MS=5000;
// Without HOME nothing can pause or stop the speaker, so it stops itself.
const HOME_LOST_LIMIT_MS=15000;
const ms=()=>Date.now();
// For measuring elapsed time: it never jumps when the wall clock is corrected,
// as on a speaker that boots before it has the time.
const elapsed=()=>performance.now();
// One line per step of a start, with epoch milliseconds, the same clock as
// HOME's traces. It shows where the time between play and sound is spent.
const trace=(event,fields={})=>console.log(`TIMING ${JSON.stringify({event,at:ms(),...fields})}`);
// HOME sends seconds; the renderer takes whole milliseconds.
function startPositionMs(position){
 const value=position??0;
 if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>43200)throw Error('Invalid start position');
 return Math.round(value*1000);
}
const json=(res,status,obj)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(obj));};
const onPath=name=>(process.env.PATH||'').split(path.delimiter).some(dir=>dir&&fs.existsSync(path.join(dir,name)));
const ACTIVE=['PREPARING','READY','PLAYING','PAUSED'];

// A backend-neutral declaration. Unsupported operations are intentionally false.
export const NATIVE_CAPABILITIES=Object.freeze({
 family:'native-audio',
 commands:{prepare:true,startAt:true,stop:true,volume:true,pause:true,preload:true,resume:false,seek:false,play:false},
 synchronization:{strategy:'client-managed',homeMonotonicClock:true}
});

export class Adapter {
 constructor(options={}){
  const name=options.platform||process.platform;this.platform=PLATFORMS[name];
  if(!this.platform)throw Error(`Unsupported platform ${name}`);
  this.opt={...defaults,lab:path.join(os.homedir(),...this.platform.lab),...options};
  this.current={phase:'IDLE',videoId:null,epoch:-1,volume:0.05,muted:false,balance:50,error:''};
  this.renderer=null;this.standby=null;this.busy=Promise.resolve();this.observationSequence=0;this.observedPlaying=false;
  this.observationUrl=options.observationUrl||null;this.post=options.post||fetch;
  this.spawnRenderer=options.spawnRenderer||(args=>new RendererProcess(spawn(this.exe,[...args,...this.deviceArgs],{stdio:['pipe','pipe','pipe'],windowsHide:true,env:this.rendererEnvironment})));
  this.preparedAtMs=0;this.homeSeenAt=0;this.probed=null;this.cancelled=0;
  this.durations=new Map(); // seconds, of songs the store knows
  this.trackSerial=0;this.activeTrackId=null;this.activeVideoId=null;this.preparedTrackId=null;this.warmTimer=null;this.expiring=null;
 }
 get capabilities(){return {...NATIVE_CAPABILITIES,output:this.platform.output};}
 get exe(){return path.join(this.opt.lab,'bin',this.platform.renderer);}
 // Only the ALSA renderer takes a device name; without one it uses its default.
 get deviceArgs(){return this.platform.output==='alsa'&&this.opt.audioDevice?['--device',this.opt.audioDevice]:[];}
 get logFile(){return path.join(this.opt.lab,'logs','renderer.log');}
 // The yt-dlp the install unpacked, if any; otherwise the one on PATH.
 get ytDlpFolder(){
  try{const folder=path.join(this.opt.lab,'tools',fs.readFileSync(path.join(this.opt.lab,'tools','yt-dlp.txt'),'utf8').trim());
   return fs.existsSync(path.join(folder,this.platform.ytDlp))?folder:null;
  }catch{return null;}
 }
 // The renderer starts yt-dlp by name, so its folder goes first on PATH.
 get rendererEnvironment(){
  const folder=this.ytDlpFolder;if(!folder)return process.env;
  const env={...process.env};const key=Object.keys(env).find(name=>name.toUpperCase()==='PATH')||'Path';
  env[key]=`${folder}${path.delimiter}${env[key]||''}`;return env;
 }
 get failureFile(){return path.join(this.opt.lab,'logs','renderer-errors.log');}
 get gain(){return this.current.muted?0:this.current.volume;}
 get clockHost(){return this.opt.clockHost||JSON.parse(fs.readFileSync(path.join(this.opt.lab,'client.json'),'utf8')).clockHost;}
 get storeUrl(){
  if(this.opt.storeUrl!==undefined)return this.opt.storeUrl;
  try{return JSON.parse(fs.readFileSync(path.join(this.opt.lab,'client.json'),'utf8')).storeUrl||null;}catch{return null;}
 }
 async sourceFor(videoId){
  if(!this.storeUrl)return videoId;
  try{const url=new URL(`/songs/${videoId}/audio`,this.storeUrl).href;
   const response=await fetch(url,{method:'HEAD',signal:AbortSignal.timeout(1000)});
   if(response.ok){console.log(`Audio source: store (${videoId})`);await this.learnDuration(videoId);return url.startsWith('http://')?`store:${url}`:url;}
  }catch{}
  console.log(`Audio source: YouTube (${videoId})`);return videoId;
 }
 // A speaker that holds only part of a song cannot measure its length.
 async learnDuration(videoId){
  try{const response=await fetch(new URL(`/songs/${videoId}/metadata`,this.storeUrl),{signal:AbortSignal.timeout(1000)});
   const {duration}=response.ok?await response.json():{};if(duration>0)this.durations.set(videoId,duration);
  }catch{}
 }
 // The renderer opens its output as it would to play. That fails without an
 // audio device it may use.
 audioProbe(){
  // A persistent renderer owns the device even while silent. Trust its latest
  // device state instead of trying to open a second (possibly exclusive) stream.
  if(this.opt.persistent&&this.renderer?.alive)return {ok:this.renderer.deviceReady,detail:this.renderer.deviceReady?'in use by the renderer':'renderer waiting for device'};
  // A second opener of an exclusive device is refused: the renderer that holds
  // it is the proof that it opens.
  if(this.platform.exclusiveOutput&&this.renderer?.alive&&(this.opt.persistent?this.renderer.deviceReady:['PLAYING','PAUSED'].includes(this.current.phase)))
   return {ok:true,detail:'in use by the renderer'};
  if(this.probed&&(this.renderer?.alive||elapsed()-this.probed.at<60000))return this.probed;
  const result=spawnSync(this.exe,['--probe','--host','127.0.0.1',...this.deviceArgs],{encoding:'utf8',timeout:8000,windowsHide:true});
  this.probed={at:elapsed(),ok:result.status===0,detail:result.status===0?'':String(result.error?.message||result.stderr||`exit ${result.status}`).trim().slice(-200)};
  return this.probed;
 }
 get preflight(){
  const items={};
  items.nativePlayer={ok:fs.existsSync(this.exe),path:this.exe};
  items.ytDlp={ok:!!this.ytDlpFolder||onPath(this.platform.ytDlp),path:this.ytDlpFolder||'PATH'};
  items.ffmpeg={ok:onPath(this.platform.ffmpeg)};
  const probe=items.nativePlayer.ok?this.audioProbe():{ok:false,detail:'no renderer'};
  items.audioDevice={ok:probe.ok,detail:probe.detail};
  return {readyForIntegration:Object.values(items).every(x=>x.ok),items,renderer:{phase:this.current.phase},
    observationForwardingEnabled:!!this.observationUrl};
 }
 get status(){
  const renderer=this.renderer;
  return {adapter:this.current,renderer:{alive:!!renderer?.alive,phase:this.current.phase,error:this.current.error,
    state:renderer?.state||null,telemetry:renderer?.telemetry||null}};
 }
 // The last lines the renderer, yt-dlp or ffmpeg left during this prepare.
 get recentFailure(){
  try{if(fs.statSync(this.failureFile).mtimeMs<this.preparedAtMs)return '';
   const lines=fs.readFileSync(this.failureFile,'utf8').trimEnd().split(/\r?\n/).filter(line=>/error|exit code/i.test(line));
   return lines.length?` | ${lines.slice(-2).join(' | ').slice(0,300)}`:'';
  }catch{return '';}
 }
 keepFailure(text){try{fs.appendFileSync(this.failureFile,`${new Date(ms()).toISOString()} ${text}\n`);}catch{}}
 launch(source,positionMs){
  // Each renderer overwrites its log, so one that is still running keeps its own.
  const used=[this.renderer,this.standby?.renderer].filter(r=>r?.alive).map(r=>r.logFile);
  const logFile=[this.logFile,this.logFile.replace(/\.log$/,'-b.log'),this.logFile.replace(/\.log$/,'-c.log')].find(f=>!used.includes(f));
  const args=['--host',this.clockHost,'--seconds','3600','--stream-track',source,'--volume','1','--log',logFile,'--pipe'];
  if(positionMs>0)args.push('--start-position-ms',String(positionMs));
  fs.mkdirSync(path.dirname(this.logFile),{recursive:true});
  const renderer=this.spawnRenderer(args);renderer.logFile=logFile;
  renderer.exited.then(code=>this.rendererEnded(renderer,code));
  return renderer;
 }
 // The persistent renderer owns the device across songs. Expiry is separate
 // from playback stop: no audio plays while the five-minute timer runs.
 clearWarmTimer(){if(this.warmTimer){clearTimeout(this.warmTimer);this.warmTimer=null;}}
 scheduleWarmExpiry(){
  this.clearWarmTimer();
  this.warmTimer=setTimeout(()=>{
   this.warmTimer=null;
   if(!['IDLE','PAUSED','ERROR'].includes(this.current.phase))return;
   const renderer=this.renderer;this.renderer=null;this.standby=null;this.preparedTrackId=null;this.activeTrackId=null;this.activeVideoId=null;
   if(renderer){const closing=renderer.quit();this.expiring=closing;closing.finally(()=>{if(this.expiring===closing)this.expiring=null;}).catch(()=>{});}
  },this.opt.warmIdleMs??300000);this.warmTimer.unref?.();
 }
 async ensurePersistent(){
  this.clearWarmTimer();if(this.expiring)await this.expiring;
  if(this.renderer?.alive)return this.renderer;
  const logFile=this.logFile;
  const args=['--host',this.clockHost,'--seconds','3600','--persistent','--volume','1','--log',logFile,'--pipe'];
  fs.mkdirSync(path.dirname(logFile),{recursive:true});
  const renderer=this.spawnRenderer(args);renderer.logFile=logFile;this.renderer=renderer;
  renderer.exited.then(code=>this.rendererEnded(renderer,code));
  try{await renderer.send('gain',{value:this.gain,balance:this.current.balance},5000);}catch(error){renderer.kill();throw error;}
  return renderer;
 }
 async persistentLoad(renderer,videoId,positionMs,window){
  const trackId=++this.trackSerial;const t0=ms();const source=await this.sourceFor(videoId);
  trace('source',{videoId,trackId,from:source===videoId?'youtube':'store',ms:ms()-t0});
  await renderer.send('load',{trackId,source,positionMs,...window},5000);
  trace('load-sent',{videoId,trackId,ms:ms()-t0});return trackId;
 }
 async persistentRelease(renderer,trackId){
  if(!trackId||!renderer?.alive)return;
  try{await renderer.send('release',{trackId},2000);renderer.tracks.delete(trackId);}catch(error){this.keepFailure(`track release failed: ${error.message}`);}
 }
 // Whether the playing song can start there without being loaded again. With a
 // window, the speaker holds only the part around where it plays.
 holds(renderer,positionMs,window){
  if(!window)return true;
  const t=renderer.telemetry,frame=positionMs*48;
  return t?.trackId===this.activeTrackId&&frame>=t.bufferStart&&(t.streamDone?frame<t.samples:frame+48000<=t.samples);
 }
 async persistentPrepare(args,positionMs){
  const cancelled=this.cancelled;const renderer=await this.ensurePersistent();
  if(cancelled!==this.cancelled)throw Error('Stopped during prepare');
  if(this.activeVideoId===args.videoId&&this.activeTrackId&&['READY','PLAYING','PAUSED','IDLE'].includes(this.current.phase)&&this.holds(renderer,positionMs,args.window)){
   await this.obey('hold',{},2000);
   const old=this.preparedTrackId;if(old&&old!==this.activeTrackId)await this.persistentRelease(renderer,old);
   this.preparedTrackId=this.activeTrackId;
   this.current={...this.current,videoId:args.videoId,epoch:args.epoch,positionMs,phase:'READY',error:''};this.observedPlaying=false;
   return {ok:true,ready:true,reused:true};
  }
  this.current={...this.current,videoId:args.videoId,epoch:args.epoch,positionMs,phase:'PREPARING',error:''};this.observedPlaying=false;this.preparedAtMs=ms();
  if(this.activeTrackId)await this.obey('hold',{},2000);
  if(cancelled!==this.cancelled)throw Error('Stopped during prepare');
  const loaded=this.standby?.videoId===args.videoId&&positionMs===0?this.standby:null;
  if(loaded)this.standby=null;
  else if(this.standby){const stale=this.standby;this.standby=null;await this.persistentRelease(renderer,stale.trackId);}
  const previous=this.preparedTrackId;this.preparedTrackId=null;
  if(previous&&previous!==this.activeTrackId&&previous!==loaded?.trackId)await this.persistentRelease(renderer,previous);
  const trackId=loaded?.trackId||await this.persistentLoad(renderer,args.videoId,positionMs,args.window);
  this.preparedTrackId=trackId;
  if(cancelled!==this.cancelled){await this.persistentRelease(renderer,trackId);if(this.preparedTrackId===trackId)this.preparedTrackId=null;throw Error('Stopped during prepare');}
  try{
   const ready=await renderer.until(()=>renderer.tracks.has(trackId),PREPARE_LIMIT_MS);
   if(!ready)throw Error('PCM prebuffer timeout');
   if(cancelled!==this.cancelled)throw Error('Stopped during prepare');
   const state=renderer.tracks.get(trackId);if(!state?.ready)throw Error(state?.error||'Track failed');
   trace('track-ready',{videoId:args.videoId,trackId,preloaded:!!loaded,sincePrepareMs:ms()-this.preparedAtMs});
  }catch(error){if(cancelled!==this.cancelled)throw Error('Stopped during prepare');
   if(trackId!==this.activeTrackId)await this.persistentRelease(renderer,trackId);
   if(this.preparedTrackId===trackId)this.preparedTrackId=null;this.current.phase='ERROR';this.current.error=error.message;this.scheduleWarmExpiry();throw error;}
  this.current.phase='READY';return {ok:true,ready:true,preloaded:!!loaded};
 }
 async persistentPreload(videoId,window){
  if(videoId===this.current.videoId)return {ok:true,loading:false};
  if(this.standby?.videoId===videoId&&!this.renderer?.tracks.get(this.standby.trackId)?.error)return {ok:true,loading:false};
  const renderer=await this.ensurePersistent(),old=this.standby;this.standby=null;
  try{
   if(old)await this.persistentRelease(renderer,old.trackId);
   const trackId=await this.persistentLoad(renderer,videoId,0,window);this.standby={videoId,trackId};return {ok:true,loading:true};
  }finally{if(['IDLE','PAUSED'].includes(this.current.phase))this.scheduleWarmExpiry();}
 }
 rendererEnded(renderer,code){
  if(renderer!==this.renderer||renderer.requested)return;
  // A held renderer ends at its run limit; that is not a failure.
  if(code===0&&this.current.phase==='PAUSED'){this.current.phase='IDLE';return;}
  this.current.phase='ERROR';
  this.current.error=`Renderer ended by itself, exit code ${code}${renderer.error?`: ${renderer.error}`:''}`;
  this.keepFailure(this.current.error);console.log(this.current.error);
 }
 async endRenderer(){const renderer=this.renderer;this.renderer=null;if(renderer)await renderer.quit();}
 // The renderer loaded ahead of time for this song, if it can serve it.
 takeStandby(videoId,positionMs){
  const standby=this.standby;
  if(!standby||standby.videoId!==videoId||positionMs!==0||!standby.renderer.alive)return null;
  this.standby=null;return standby.renderer;
 }
 // A command the renderer must obey: if it does not answer, it is killed, so
 // that it cannot keep playing.
 async obey(cmd,fields,timeoutMs){
  const renderer=this.renderer;
  try{if(!renderer)throw Error('Renderer is not running');await renderer.send(cmd,fields,timeoutMs);}
  catch(error){renderer?.kill();this.current.phase='ERROR';this.current.error=error.message;this.keepFailure(error.message);throw error;}
 }
 // Called every second. Audio frames advance for as long as a started renderer
 // lives, also while it is held; one that stops advancing is stuck.
 watch(){
  const renderer=this.renderer;
  if(renderer?.alive&&renderer.advancedAt!==null&&elapsed()-renderer.advancedAt>HEARTBEAT_LIMIT_MS){
   this.current.phase='ERROR';this.current.error='Renderer stopped advancing';this.keepFailure(this.current.error);console.log(this.current.error);renderer.kill();
  }
  if(this.observationUrl&&this.current.phase==='PLAYING'&&this.homeSeenAt&&elapsed()-this.homeSeenAt>HOME_LOST_LIMIT_MS){
   console.log(`HOME not heard for ${HOME_LOST_LIMIT_MS/1000} s while playing; stopping audio`);
   this.homeSeenAt=0;void this.command('stop',{}).catch(error=>console.log(error.message));
  }
 }
 // Caller invokes pollObservation periodically; disabled by default until HOME's client identity/address and timing are configured.
 async pollObservation(){
  if(!this.observationUrl)return null;
  if(!this.current.videoId||this.current.epoch<0||this.current.phase!=='PLAYING')return null;
  const renderer=this.renderer,t=renderer?.telemetry;
  // After a resume or seek, older telemetry still describes the previous start.
  if(!t?.started||!t.clockReady||t.startHomeNs!==this.current.startHomeNs)return null;
  // The end is reported once, and only for a song that was downloaded and
  // decoded without errors: a cut-off download must not skip to the next song.
  if(this.endedStart===this.current.startHomeNs)return null;
  // Until the whole song is decoded, its length comes from where it was fetched.
  const position=Math.max(0,t.cursorFrames/48000),duration=t.streamDone?t.samples/48000:t.durationMs/1000||this.durations.get(this.current.videoId)||0;
  const complete=this.observedPlaying&&t.streamDone&&t.ytExit===0&&t.ffExit===0&&duration>0;
  // Telemetry comes once a second and the audio has moved on since. A timer
  // reports the end when it happens instead of at the next look.
  const left=duration-position-(t.held?0:Math.min(elapsed()-renderer.telemetryAt,1500)/1000);
  const ended=complete&&left<=0.05;
  clearTimeout(this.endTimer);
  if(complete&&!ended&&!t.held&&left<1.5){
   this.endTimer=setTimeout(()=>void this.pollObservation().catch(e=>console.log('HOME observation:',e.message)),left*1000);
   this.endTimer.unref?.();
  }
  // The timer and the once-a-second look must not both report the end.
  if(ended&&this.endingStart===this.current.startHomeNs)return null;
  if(ended)this.endingStart=this.current.startHomeNs;
  const event=ended?'ended':this.observedPlaying?'timeupdate':'playing';
  const peak=renderer.peakMs;
  const payload={clientId:process.env.NEXUS_OBSERVATION_CLIENT_ID||this.opt.deviceId,videoId:this.current.videoId,epoch:this.current.epoch,sequence:++this.observationSequence,event,position:ended?duration:position,duration,paused:false,
    errorMs:t.errorMs,peakMs:peak,muted:t.muted,muteReason:t.muteReason,mutes:t.mutes,rendererGain:t.liveGain,traceMute:t.traceMute,trace:t.trace};
  try{
  const r=await this.post(this.observationUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(3000)});
  if(!r.ok)throw Error(`HOME observation HTTP ${r.status}`);
  const answer=await r.json();if(!answer.ok)throw Error(answer.error||'HOME observation rejected');
  this.homeSeenAt=elapsed();
  if(!answer.ignored){this.observedPlaying=true;if(renderer.peakMs===peak)renderer.peakMs=0;if(ended)this.endedStart=this.current.startHomeNs;}
  return {payload,answer};
  }finally{if(ended)this.endingStart=null;}
 }
 canReuse(videoId,positionMs){
  const renderer=this.renderer;
  if(this.current.videoId!==videoId||!renderer?.alive||!['READY','PLAYING','PAUSED'].includes(this.current.phase))return false;
  const decoded=renderer.telemetry||renderer.state;if(!decoded)return false;
  const wanted=positionMs*48;
  return decoded.streamDone?decoded.samples>wanted:decoded.samples>=wanted+48000;
 }
 async command(action,args={}){
  if(action==='volume'){
   const vol=args.volume||{};
   if(typeof vol.level!=='number'||!Number.isFinite(vol.level)||vol.level<0||vol.level>100||typeof vol.muted!=='boolean')throw Error('Invalid volume');
   // HOME's 0..100 level is the share of the song's own amplitude: 100 plays it
   // unchanged.
   const balance=vol.balance??50;
   if(!Number.isInteger(balance)||balance<0||balance>100)throw Error('Invalid balance');
   this.current.volume=vol.level/100;this.current.muted=vol.muted;this.current.balance=balance;
   const live=!!this.renderer?.alive;
   if(live)await this.obey('gain',{value:this.gain,balance},2000);
   return {ok:true,applied:live?'live':'next-prepare',gain:this.gain};
  }
  if(action==='prepare'){
   if(!/^[\w-]{11}$/.test(args.videoId||''))throw Error('Invalid videoId');
   if(!Number.isInteger(args.epoch))throw Error('Invalid epoch');
   const positionMs=startPositionMs(args.position);
   if(args.epoch<this.current.epoch)throw Error('Stale epoch');
   if(this.opt.persistent)return this.persistentPrepare(args,positionMs);
   if(this.canReuse(args.videoId,positionMs)){
    // The song is already decoded in a running renderer: only hold it.
    await this.obey('hold',{},2000);
    this.current={...this.current,epoch:args.epoch,positionMs,phase:'READY',error:''};this.observedPlaying=false;
    return {ok:true,ready:true,reused:true};
   }
   const cancelled=this.cancelled;
   this.current={...this.current,videoId:args.videoId,epoch:args.epoch,positionMs,phase:'PREPARING',error:''};this.observedPlaying=false;this.preparedAtMs=ms();
   await this.endRenderer();
   if(cancelled!==this.cancelled)throw Error('Stopped during prepare');
   const loaded=this.takeStandby(args.videoId,positionMs);
   const source=loaded?null:await this.sourceFor(args.videoId);
   if(cancelled!==this.cancelled)throw Error('Stopped during prepare');
   const renderer=loaded||this.launch(source,positionMs);this.renderer=renderer;
   try{
    await renderer.send('gain',{value:this.gain,balance:this.current.balance},5000);
    // A later start position needs more of the song decoded before ready.
    if(!await renderer.until(()=>renderer.state?.state==='ready',PREPARE_LIMIT_MS))throw Error('PCM prebuffer timeout');
   }catch(error){
    if(cancelled!==this.cancelled)throw Error('Stopped during prepare');
    this.current.phase='ERROR';this.current.error=error.message;renderer.kill();
    throw Error(`${error.message}${this.recentFailure}`);
   }
   this.current.phase='READY';
   return {ok:true,ready:true,preloaded:!!loaded};
  }
  if(action==='preload'){
   // Silent until it is prepared and started. A stop leaves it: the receiver
   // stops the old song just before it asks for the new one.
   if(!/^[\w-]{11}$/.test(args.videoId||''))throw Error('Invalid videoId');
   if(this.opt.persistent)return this.persistentPreload(args.videoId,args.window);
   if(args.videoId===this.current.videoId||(this.standby?.videoId===args.videoId&&this.standby.renderer.alive))return {ok:true,loading:false};
   const old=this.standby;this.standby=null;if(old)await old.renderer.quit();
   const source=await this.sourceFor(args.videoId);
   this.standby={videoId:args.videoId,renderer:this.launch(source,0)};
   return {ok:true,loading:true};
  }
  if(action==='startAt'){
   // While playing, a new start for the same playback moves it: a changed delay.
   if(args.epoch!==this.current.epoch||!['READY','PLAYING'].includes(this.current.phase))throw Error('Not READY for requested epoch');
   // HOME sends the clock server's time, the same value to every speaker, so no
   // speaker converts it. A start that has already passed joins in step.
   if(typeof args.startHomeNs!=='string'||!/^[1-9][0-9]{0,18}$/.test(args.startHomeNs))throw Error('Invalid start time');
   if(startPositionMs(args.position)!==(this.current.positionMs||0))throw Error('Start position differs from the prepared position');
   this.current.startHomeNs=args.startHomeNs;
   // HOME's loudness correction for this song, the same on every speaker.
   const gain=Number.isFinite(args.gainDb)&&Math.abs(args.gainDb)<=24?{gainDb:args.gainDb}:{};
   if(this.opt.persistent){
    const old=this.activeTrackId,trackId=this.preparedTrackId;
    await this.obey('start',{trackId,homeNs:args.startHomeNs,positionMs:this.current.positionMs||0,...gain,...args.window},3000);
    this.activeTrackId=trackId;this.activeVideoId=this.current.videoId;if(old&&old!==trackId)void this.persistentRelease(this.renderer,old);
   }else await this.obey('start',{homeNs:args.startHomeNs,positionMs:this.current.positionMs||0,...gain},3000);
   this.current.phase='PLAYING';this.homeSeenAt=elapsed();
   trace('start-acked',{videoId:this.current.videoId,startHomeNs:args.startHomeNs});
   return {ok:true,scheduled:true,homeNs:args.startHomeNs};
  }
  if(action==='pause'){
   // Nothing to hold when no renderer is loaded.
   if(['READY','PLAYING','PAUSED'].includes(this.current.phase)&&this.renderer?.alive){
    await this.obey('hold',{},2000);this.current.phase='PAUSED';this.observedPlaying=false;if(this.opt.persistent)this.scheduleWarmExpiry();
   }
   return {ok:true};
  }
  if(action==='stop'){
   this.cancelled++;this.observedPlaying=false;
   if(this.opt.persistent){
    const renderer=this.renderer,pending=this.preparedTrackId;
    if(pending&&pending!==this.activeTrackId&&renderer?.alive){
     this.preparedTrackId=null;renderer.tracks.set(pending,{ready:false,error:'Stopped during prepare'});renderer.changed();
     void this.persistentRelease(renderer,pending);
    }
    if(renderer?.alive)await this.obey('hold',{},2000);this.current.phase='IDLE';this.current.error='';this.scheduleWarmExpiry();return {ok:true};
   }
   await this.endRenderer();this.current.phase='IDLE';this.current.error='';return {ok:true};
  }
  // Honest failure prevents HOME from assuming successful pause/seek/resume.
  if(['seek','resume','play'].includes(action))throw Error(`${action} requires native transport controls; not implemented`);
  throw Error(`Unsupported HOME action ${action}`);
 }
 // Commands run one at a time. Stop does not wait: it ends a running prepare.
 run(action,args){
  const t0=ms();trace('cmd',{action,videoId:args?.videoId,epoch:args?.epoch});
  const done=p=>p.then(v=>{trace('cmd-done',{action,ms:ms()-t0});return v;},e=>{trace('cmd-fail',{action,ms:ms()-t0,error:e.message});throw e;});
  if(action==='stop')return done(this.command(action,args));
  const op=this.busy.then(()=>{trace('cmd-start',{action,queueMs:ms()-t0});return this.command(action,args);});this.busy=op.catch(()=>{});return done(op);
 }
 handle(req,res){
  if(req.method==='GET'&&req.url==='/capabilities')return json(res,200,{ok:true,...this.capabilities});
  if(req.method==='GET'&&req.url==='/preflight')return json(res,200,{ok:true,...this.preflight});
  if(req.method==='GET'&&req.url==='/status')return json(res,200,{ok:true,version:buildVersion,lastExit:process.env.NEXUS_LAST_EXIT||null,...this.status});
  if(req.method==='POST'&&req.url==='/command'){
   let body='';req.setEncoding('utf8');req.on('data',c=>{body+=c;if(body.length>32768)req.destroy();});req.on('end',()=>{
    let parsed;try{parsed=JSON.parse(body);if(typeof parsed.action!=='string'||!parsed.args||typeof parsed.args!=='object')throw Error('Invalid command');}catch(e){return json(res,400,{ok:false,error:e.message});}
    this.run(parsed.action,parsed.args).then(v=>json(res,200,v),e=>{console.log(`${parsed.action} failed: ${e.message}`);json(res,409,{ok:false,error:e.message});});
   });return;
  }
  json(res,404,{ok:false,error:'Not found'});
 }
 start(){this.server=http.createServer(this.handle.bind(this));this.server.listen(this.opt.port,'0.0.0.0');return this.server;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 // Every line the adapter prints starts with a UTC stamp, so the Windows log
 // file and the Linux journal read the same.
 for(const name of ['log','warn','error']){const write=console[name].bind(console);console[name]=(...args)=>write(new Date().toISOString(),...args);}
 // Recorded in the adapter log: what ended this process, as far as it can tell.
 process.on('exit',code=>console.log(`adapter exit event, code ${code}`));
 process.on('beforeExit',()=>console.log('adapter has no more work to wait for'));
 process.on('uncaughtExceptionMonitor',error=>console.log(`uncaught: ${error?.stack||error}`));
 const port=Number(process.env.NEXUS_ADAPTER_PORT||32129);const observationUrl=process.env.NEXUS_HOME_OBSERVATION_URL||null;
 const app=new Adapter({port,observationUrl,persistent:process.env.NEXUS_PERSISTENT_RENDERER==='1',audioDevice:process.env.NEXUS_ALSA_DEVICE||null,
   ...(process.env.NEXUS_CLIENT_DIR?{lab:process.env.NEXUS_CLIENT_DIR}:{})});
 app.start();
 setInterval(()=>app.watch(),1000).unref();
 if(observationUrl){setInterval(()=>app.pollObservation().catch(e=>console.log('HOME observation:',e.message)),1000).unref();}
 console.log(`HOME v2 native adapter port ${port}`);
}
