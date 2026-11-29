// Experimental HOME v2 adapter. Separate port; never intercepts production commands.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';

const defaults={port:32129,lab:path.join(os.homedir(),'Code','nexus-wasapi-lab'),deviceId:os.hostname()};
const ms=()=>Date.now();
// HOME sends seconds; the renderer takes whole milliseconds.
function startPositionMs(position){
 const value=position??0;
 if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>43200)throw Error('Invalid start position');
 return Math.round(value*1000);
}
const sleep=(n)=>new Promise(r=>setTimeout(r,n));
// M33 diagnostics only: telemetry proves actual audio output; START ack alone does not.
export function parseRendererTelemetry(line){
 if(typeof line!=='string'||!line.startsWith('TELEMETRY '))return null;
 const fields=Object.fromEntries([...line.matchAll(/([A-Za-z][A-Za-z0-9]*)=([^\s]+)/g)].map(x=>[x[1],x[2]]));
 const num=k=>fields[k]===undefined?NaN:Number(fields[k]);
 if(!Number.isFinite(num('songCursorFrames'))||!Number.isFinite(num('songStarted')))return null;
 const startHomeNs=fields.startHomeNs;
 const started=num('songStarted')===1, position=Math.max(0,num('songCursorFrames')/48000);
 const duration=Number.isFinite(num('streamSamples'))&&num('streamDone')===1?Math.max(0,num('streamSamples')/48000):0;
 return {started,position,duration,clockReady:num('clockReady')===1,decodedSamples:num('streamSamples'),errorMs:num('songPhaseErrorMs'),muted:num('gateMuted')===1,mutes:num('gateMutes'),liveGain:num('liveGain'),peakMs:num('songPeakErrorMs'),traceMute:num('gateTraceMute'),trace:fields.gateTrace,stamp:fields.utcFiletime100ns,streamDone:num('streamDone')===1,ytExit:num('ytExit'),ffExit:num('ffExit'),startHomeNs};
}

const json=(res,status,obj)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(obj));};
// A backend-neutral declaration. Unsupported operations are intentionally false.
export const NATIVE_CAPABILITIES=Object.freeze({
 protocol:'nexus-home-v2-adapter-preview', protocolVersion:1, family:'native-audio', output:'wasapi',
 commands:{prepare:true,startAt:true,stop:true,volume:true,pause:true,resume:false,seek:false,play:false},
 synchronization:{authority:'home',strategy:'client-managed',homeMonotonicClock:true,localDriftCorrection:true,
   preciseAcousticLatency:false,fixedDelayManagedByHome:true},
 observations:{playing:true,timeupdate:true,ended:true,enabledByDefault:false}
});

export class Adapter {
 constructor(options={}){this.opt={...defaults,...options};this.lastSeq=0n;this.current={phase:'IDLE',videoId:null,epoch:-1,volume:0.05,muted:false,sequence:0};this.busy=Promise.resolve();this.ps=options.commandRunner||this.invoke.bind(this);this.observationSequence=0;this.observedPlaying=false;this.telemetryEpoch=-1;this.preparedAtMs=0;this.observationUrl=options.observationUrl||null;this.post=options.post||fetch;}
 get capabilities(){return NATIVE_CAPABILITIES;}
 get preflight(){
   const items={};
   const check=(name,file)=>{try{const st=fs.statSync(file);items[name]={ok:st.isFile(),path:file};}catch{items[name]={ok:false,path:file};}};
   check('nativePlayer',path.join(this.opt.lab,'bin','nexus-live-wasapi.exe'));
   check('agentCommand',path.join(this.opt.lab,'nexus-agent-command.ps1'));
   check('agentScript',path.join(this.opt.lab,'nexus-agent.ps1'));
   check('streamLauncher',path.join(this.opt.lab,'play-youtube-stream.ps1'));
   const status=this.status;
   return {readyForIntegration:Object.values(items).every(x=>x.ok)&&!!status,
     items,agent:{reachable:!!status,phase:status?.phase||null},
     productionUnaffected:true,observationForwardingEnabled:!!this.observationUrl};
 }
 get agentFile(){return path.join(this.opt.lab,'agent','status.json');}
 get readyFile(){return path.join(this.opt.lab,'m27-ready.txt');}
 get readyState(){try{const stat=fs.statSync(this.readyFile);const line=fs.readFileSync(this.readyFile,'utf8');const match=/^READY\s+(\d+)\s+samples=(\d+)/.exec(line);if(!match)return null;return {homeNs:BigInt(match[1]),samples:Number(match[2]),writtenAtMs:stat.mtimeMs};}catch{return null;}}
 get status(){try{return JSON.parse(fs.readFileSync(this.agentFile,'utf8'));}catch{return null;}}
 get rendererLog(){return path.join(this.opt.lab,'logs',`m28-stream-${this.opt.deviceId}.log`);}
 // The last lines the renderer, yt-dlp or ffmpeg left during this prepare.
 get recentFailure(){
   try{const file=path.join(this.opt.lab,'logs','renderer-errors.log');if(fs.statSync(file).mtimeMs<this.preparedAtMs)return '';
     const lines=fs.readFileSync(file,'utf8').trimEnd().split(/\r?\n/).filter(line=>/error|exit code/i.test(line));
     return lines.length?` | ${lines.slice(-2).join(' | ').slice(0,300)}`:'';
   }catch{return '';}
 }
 get rendererTelemetry(){
   try{if(fs.statSync(this.rendererLog).mtimeMs<this.preparedAtMs)return null;const bytes=fs.readFileSync(this.rendererLog,'utf8');const lines=bytes.trimEnd().split(/\r?\n/);
     // The newest report, with the largest error of all reports not yet sent.
     let newest=null;
     for(let i=lines.length-1;i>=0;i--){const report=parseRendererTelemetry(lines[i]);if(!report)continue;
       if(!newest){newest=report;if(!this.sentStamp)return newest;continue;}
       if(report.startHomeNs!==newest.startHomeNs||!report.stamp||BigInt(report.stamp)<=BigInt(this.sentStamp))break;
       if(Math.abs(report.peakMs)>Math.abs(newest.peakMs))newest.peakMs=report.peakMs;
     }
     return newest;
   }catch{} return null;
 }
 // Caller invokes pollObservation periodically; disabled by default until HOME's client identity/address and timing are configured.
 async pollObservation(){
   if(!this.observationUrl)return null;
   if(!this.current.videoId||this.current.epoch<0||this.current.phase!=='PLAYING')return null;
   const t=this.rendererTelemetry;if(!t?.started||!t.clockReady)return null;
   // After a resume or seek, older lines still describe the previous start.
   if(t.startHomeNs!==undefined&&t.startHomeNs!==this.current.startHomeNs)return null;
   // The end is reported once, and only for a song that was downloaded and
   // decoded without errors: a cut-off download must not skip to the next song.
   if(this.endedStart!==undefined&&this.endedStart===this.current.startHomeNs)return null;
   const ended=this.observedPlaying&&t.streamDone&&t.ytExit===0&&t.ffExit===0&&t.duration>0&&t.position>=t.duration-0.05;
   const event=ended?'ended':this.observedPlaying?'timeupdate':'playing';
   const payload={clientId:process.env.NEXUS_OBSERVATION_CLIENT_ID||this.opt.deviceId,videoId:this.current.videoId,epoch:this.current.epoch,sequence:++this.observationSequence,event,position:t.position,duration:t.duration,paused:false,...(Number.isFinite(t.errorMs)?{errorMs:t.errorMs,muted:t.muted,mutes:t.mutes}:{}),...(Number.isFinite(t.liveGain)?{rendererGain:t.liveGain}:{}),...(Number.isFinite(t.peakMs)?{peakMs:t.peakMs,traceMute:t.traceMute,trace:t.trace}:{})};
   const r=await this.post(this.observationUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(3000)});
   if(!r.ok)throw Error(`HOME observation HTTP ${r.status}`);
   const answer=await r.json();if(!answer.ok)throw Error(answer.error||'HOME observation rejected');
   if(!answer.ignored){this.observedPlaying=true;this.sentStamp=t.stamp;if(ended)this.endedStart=this.current.startHomeNs;}return {payload,answer};
 }

 canReuse(videoId,positionMs){
   const status=this.status,t=this.rendererTelemetry;
   if(this.current.videoId!==videoId||!status?.rendererAlive||!['READY','PLAYING','PAUSED'].includes(status.phase)||!this.readyState||!t)return false;
   const wanted=positionMs*48;
   return t.streamDone?t.decodedSamples>wanted:t.decodedSamples>=wanted+48000;
 }
 // Writes the agent's command file. The agent runs only the newest command, so
 // the caller waits until the agent's status reaches this sequence number.
 async invoke(action,args={}){
   const dir=path.join(this.opt.lab,'agent');fs.mkdirSync(dir,{recursive:true});
   // .NET ticks, like nexus-agent-command.ps1, and always increasing.
   const now=BigInt(ms())*10000n+621355968000000000n;
   this.lastSeq=now>this.lastSeq?now:this.lastSeq+10000n;
   const fields={action,track:args.track||'',homeNs:'HOME_NS',seconds:3600,volume:args.volume??0.05,gain:args.gain??1,positionMs:args.positionMs||0};
   // Both large integers go in as digits: a JavaScript number would round them.
   const body=`{"seq":${this.lastSeq},`+JSON.stringify(fields).slice(1).replace('"HOME_NS"',String(args.homeNs||0));
   const pending=path.join(dir,'command.pending'),file=path.join(dir,'command.json');
   fs.writeFileSync(pending,body,'ascii');
   // The replace fails while the agent has the file open.
   for(let attempt=1;;attempt++){
     try{fs.renameSync(pending,file);break;}catch(error){if(attempt>=40)throw error;await sleep(25);}
   }
   return this.lastSeq;
 }
 async agentAccept(action,args={}){
   const seq=await this.ps(action,args);
   const started=ms();
   while(ms()-started<7000){const s=this.status;
    // An older status says nothing about this command.
    if(s&&(seq===undefined||s.seq>=Number(seq))){if(s.phase==='ERROR')throw Error(s.error||'Native player failed');if(s.phase!=='IDLE'&&action==='PREPARE'&&s.track===args.track)return;if(action==='START'&&s.phase==='PLAYING')return;if(action==='PAUSE'&&(s.phase==='PAUSED'||s.phase==='READY'))return;if(action==='STOP'&&s.phase==='IDLE')return;
    if(action==='GAIN'&&Math.abs(s.gain-args.gain)<0.0001)return;}await sleep(20);}
   throw Error(`Agent failed to acknowledge ${action}`);
 }
 async command(action,args={}){
  if(action==='volume'){
    const vol=args.volume||{};
    if(typeof vol.level!=='number'||!Number.isFinite(vol.level)||vol.level<0||vol.level>100||typeof vol.muted!=='boolean')throw Error('Invalid volume');
    // Preserve the existing native safety ceiling (0.05) as a separate base
    // gain. HOME's 0..100 level maps only to a 0..1 multiplier.
    const gain=vol.muted?0:vol.level/100;
    if(['PREPARING','READY','PLAYING'].includes(this.current.phase)){
      await this.agentAccept('GAIN',{gain});
    }
    this.current.volume=vol.level/100;this.current.muted=vol.muted;
    return {ok:true,applied:['PREPARING','READY','PLAYING'].includes(this.current.phase)?'live':'next-prepare',gain};
  }
  if(action==='prepare'){
    if(!/^[\w-]{11}$/.test(args.videoId||''))throw Error('Invalid videoId');
    if(!Number.isInteger(args.epoch))throw Error('Invalid epoch');
    const positionMs=startPositionMs(args.position);
    if(args.epoch<this.current.epoch)throw Error('Stale epoch');
    if(this.canReuse(args.videoId,positionMs)){
      // The song is already decoded in a running renderer: only hold it.
      await this.agentAccept('PAUSE');
      this.current={...this.current,epoch:args.epoch,positionMs,phase:'READY'};this.observedPlaying=false;this.telemetryEpoch=args.epoch;
      return {ok:true,ready:true,reused:true};
    }
    this.current={...this.current,videoId:args.videoId,epoch:args.epoch,positionMs,phase:'PREPARING'};this.observedPlaying=false;this.telemetryEpoch=args.epoch;this.preparedAtMs=ms();
    await this.agentAccept('PREPARE',{track:args.videoId,volume:0.05,positionMs});
    await this.agentAccept('GAIN',{gain:this.current.muted?0:this.current.volume});
    // A later start position needs more of the song decoded before READY.
    const deadline=ms()+28000;
    while(ms()<deadline){let s=this.status;if(s?.phase==='ERROR')throw Error(`${s.error}${this.recentFailure}`);if(s?.phase==='READY'&&this.readyState){this.current.phase='READY';return {ok:true,ready:true};}await sleep(100);}
    throw Error('PCM prebuffer timeout');
  }
  if(action==='startAt'){
    if(args.epoch!==this.current.epoch||this.current.phase!=='READY')throw Error('Not READY for requested epoch');
    // HOME sends the clock server's time, the same value to every speaker, so no
    // speaker converts it. A start that has already passed joins in step.
    if(typeof args.startHomeNs!=='string'||!/^[1-9][0-9]{0,18}$/.test(args.startHomeNs))throw Error('Invalid start time');
    if(startPositionMs(args.position)!==(this.current.positionMs||0))throw Error('Start position differs from the prepared position');
    await this.agentAccept('START',{homeNs:args.startHomeNs,positionMs:this.current.positionMs||0});
    this.current.phase='PLAYING';this.current.startHomeNs=args.startHomeNs;
    return {ok:true,scheduled:true,homeNs:args.startHomeNs};
  }
  if(action==='pause'){
    // Nothing to hold when no renderer is loaded.
    if(['READY','PLAYING','PAUSED'].includes(this.current.phase)&&this.status?.rendererAlive){
      await this.agentAccept('PAUSE');this.current.phase='PAUSED';this.observedPlaying=false;
    }
    return {ok:true};
  }
  if(action==='stop'){
    await this.agentAccept('STOP');this.current.phase='IDLE';this.observedPlaying=false;return {ok:true};
  }
  // Honest failure prevents HOME from assuming successful pause/seek/resume.
  if(['seek','resume','play'].includes(action))throw Error(`${action} requires native transport controls; not implemented`);
  throw Error(`Unsupported HOME action ${action}`);
 }
 handle(req,res){
  if(req.method==='GET'&&req.url==='/capabilities')return json(res,200,{ok:true,...this.capabilities});
  if(req.method==='GET'&&req.url==='/preflight')return json(res,200,{ok:true,...this.preflight});
  if(req.method==='GET'&&req.url==='/clock')return json(res,200,{receivedAt:ms(),sentAt:ms()});
  if(req.method==='GET'&&req.url==='/status')return json(res,200,{ok:true,lastExit:process.env.NEXUS_LAST_EXIT||null,adapter:this.current,agent:this.status,ready:!!this.readyState,renderer:this.rendererTelemetry});
  if(req.method==='POST'&&req.url==='/command'){
   let body='';req.setEncoding('utf8');req.on('data',c=>{body+=c;if(body.length>32768)req.destroy();});req.on('end',()=>{
    let parsed;try{parsed=JSON.parse(body);if(typeof parsed.action!=='string'||!parsed.args||typeof parsed.args!=='object')throw Error('Invalid command');}catch(e){return json(res,400,{ok:false,error:e.message});}
    // Serialize commands from HOME to prevent overlapping prepare/stop races.
    const op=this.busy.then(()=>this.command(parsed.action,parsed.args));this.busy=op.catch(()=>{});
    op.then(v=>json(res,200,v),e=>json(res,409,{ok:false,error:e.message}));
   });return;
  }
  json(res,404,{ok:false,error:'Not found'});
 }
 start(){this.server=http.createServer(this.handle.bind(this));this.server.listen(this.opt.port,'0.0.0.0');return this.server;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 // Recorded in the adapter log: what ended this process, as far as it can tell.
 process.on('exit',code=>console.log(`adapter exit event, code ${code}`));
 process.on('beforeExit',()=>console.log('adapter has no more work to wait for'));
 process.on('uncaughtExceptionMonitor',error=>console.log(`uncaught: ${error?.stack||error}`));
 const port=Number(process.env.NEXUS_ADAPTER_PORT||32129);const observationUrl=process.env.NEXUS_HOME_OBSERVATION_URL||null;const app=new Adapter({port,observationUrl});app.start();if(observationUrl){setInterval(()=>app.pollObservation().catch(e=>console.error('HOME observation:',e.message)),1000).unref();}console.log(`HOME v2 native adapter preview port ${port}; existing receiver :32128 unchanged`);
}

