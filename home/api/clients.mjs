// The speakers: the list HOME is configured with, and what they report while they
// play.
import {writeFile,rename} from 'node:fs/promises';
import {PLAYER_STATUSES} from 'yt-cast-receiver';
import {selectReference,groupIsAudible} from '../playback.mjs';
import {isSongId} from './http.mjs';
const validClientId=/^[A-Za-z0-9_-]{1,40}$/;
export function validateClients(body){
  if(!body || !Array.isArray(body.clients)||body.clients.length>24)throw Error('Invalid clients');
  const ids=new Set();
  return {clients:body.clients.map(c=>{
    if(!validClientId.test(c.id)||ids.has(c.id)||typeof c.selected!=='boolean'||!Number.isInteger(c.delayMs)||c.delayMs<0||c.delayMs>10000 || typeof c.url!=='string' || !/^http:\/\/(?:192\.168\.[0-9.]+|10\.[0-9.]+|172\.(?:1[6-9]|2[0-9]|3[01])\.[0-9.]+|localhost|127\.0\.0\.1):[0-9]{2,5}$/.test(c.url))throw Error('Invalid client (ID, delay or HTTP URL)');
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


export function createClientsRoutes(app){
  const {json,body,denyForeign,eventLog,emit,state,homePlayer,listening,clientTiming,rendererGain,lastObservationSequence,speakerPlayWaiters,configFile,configTmpFile,selectedClients,apiClient,retryStop,sendVolume,scheduleRetime,keepGroupComplete,naturalAdvance}=app;
  // Answers true when the address is one of its own, false otherwise.
  return async function(req,res){
    if(req.method==='POST'&&req.url==='/api/observation'){
      const incoming=await body(req);
      const client=app.config.clients.find(c=>c.id===incoming.clientId&&c.selected);
      if(!client){json(res,403,{ok:false,error:'Unknown client'});return true;}
      const expectedHost=new URL(client.url).hostname;
      const remote=req.socket.remoteAddress?.replace(/^::ffff:/,'');
      if(remote!==expectedHost){json(res,403,{ok:false,error:'Client address mismatch'});return true;}
      const allowedEvents=new Set(['playing','timeupdate','ended']);
      if(!isSongId(incoming.videoId)||!Number.isInteger(incoming.epoch)||!Number.isInteger(incoming.sequence)||!allowedEvents.has(incoming.event)||!Number.isFinite(incoming.position)||!Number.isFinite(incoming.duration)){json(res,400,{ok:false,error:'Invalid observation'});return true;}
      if(incoming.epoch!==app.playback.epoch){eventLog.change(`stale:${client.id}`,client.id,`late report from the replaced playback ${incoming.epoch}, ignored`,'info');json(res,200,{ok:true,ignored:'stale-epoch'});return true;}
      // A restarted adapter counts from 1 again, so only compare within one playback.
      const previous=lastObservationSequence.get(incoming.clientId);
      if(previous?.epoch===incoming.epoch&&incoming.sequence<=previous.sequence){eventLog.change(`duplicate:${client.id}`,client.id,`report ignored as duplicate, playback ${incoming.epoch}`,'warn');json(res,200,{ok:true,ignored:'duplicate'});return true;}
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
      if(!selectedClients().some(c=>c.id===incoming.clientId)||incoming.videoId!==app.playback.videoId){json(res,200,{ok:true,ignored:'not-current'});return true;}
      if(incoming.event==='playing'){
        app.latestSpeakerPlaying={epoch:incoming.epoch,videoId:incoming.videoId};
        for(const waiter of speakerPlayWaiters){if(waiter.epoch===incoming.epoch&&waiter.videoId===incoming.videoId){clearTimeout(waiter.timer);speakerPlayWaiters.delete(waiter);waiter.resolve(true);}}
      }
      app.referenceId=selectReference(app.referenceId,incoming.clientId,clientTiming,selectedClients(),incoming.epoch,Date.now());
      if(incoming.clientId!==app.referenceId){json(res,200,incoming.event==='ended'?{ok:true,ignored:'reference-still-active'}:{ok:true});return true;}
      listening.observe({videoId:incoming.videoId,epoch:incoming.epoch,clientId:incoming.clientId,position:incoming.position,duration:incoming.duration,muted:!groupIsAudible(selectedClients(),clientTiming,rendererGain,incoming.epoch,Date.now())});
      const now=Date.now();
      app.playback.position=Math.max(0,incoming.position);
      // A speaker reports 'playing' as soon as it sounds, often before it knows the
      // song's length. The phone shows 00:00 until it has the length.
      const lengthArrived=!(app.playback.duration>0)&&incoming.duration>0;
      app.playback.duration=Math.max(0,incoming.duration);
      if(app.playback.duration>0)app.playback.position=Math.min(app.playback.position,app.playback.duration);
      app.playback.observedAt=now;app.playback.updatedAt=now;app.playback.starting=false;
      let observedStatus;
      if(incoming.event==='ended'){
        if(!app.playback.seekedToEnd){void naturalAdvance(app.playback.videoId,'media-ended').catch(e=>eventLog.add('HOME',`next song failed: ${e.message}`,'error'));json(res,200,{ok:true,advanced:true});return true;}
        app.playback.paused=true;observedStatus=PLAYER_STATUSES.PAUSED;
      }
      if(incoming.event==='playing'){app.playback.paused=false;observedStatus=PLAYER_STATUSES.PLAYING;}
      if(incoming.event!=='timeupdate')await homePlayer.notifyExternalStateChange(observedStatus);
      else if(lengthArrived||now-(app.playback.lastSenderPositionAt||0)>=10000){app.playback.lastSenderPositionAt=now;await homePlayer.notifyExternalStateChange();}
      json(res,200,{ok:true});return true;
    }
    if(req.method==='PUT'&&req.url==='/api/clients'){
      if(denyForeign(req,res))return true;
      const incoming=await body(req),next=validateClients(incoming);
      const before=new Map(app.config.clients.map(c=>[c.id,c]));
      const tmp=configTmpFile;
      await writeFile(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600});await rename(tmp,configFile);
      app.config=next;
      if(!app.config.clients.some(c=>c.selected&&c.id===app.referenceId))app.referenceId=null;
      emit('clients-changed');json(res,200,state());
      // A deselected speaker is only paused: it keeps the song loaded, so
      // selecting it again is quick. One that does not answer is told to stop
      // until it does. With none left selected, it is stopped.
      for(const prior of before.values())if(prior.selected&&!next.clients.find(c=>c.id===prior.id&&c.selected)){
        const hold=Boolean(app.runningGroup&&app.playback.videoId&&selectedClients().length);
        void apiClient(prior,hold?'pause':'stop',{epoch:app.playback.epoch}).catch(e=>{console.warn('Nexus deselect:',prior.id,e.message);retryStop(prior);});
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
          if(app.playback.videoId)void sendVolume(c).catch(e=>console.warn('Nexus volume:',c.id,e.message));
        }
      }
      for(const c of next.clients){
        const old=before.get(c.id);
        if(c.selected&&old?.selected&&old.delayMs!==c.delayMs)scheduleRetime(c.id);
      }
      const added=next.clients.filter(c=>c.selected&&!before.get(c.id)?.selected);
      // keepGroupComplete brings a speaker in, at once when just selected.
      if(added.length)void keepGroupComplete(new Set(added.map(c=>c.id))).catch(e=>eventLog.add('HOME',`join check failed: ${e.message}`,'error'));
      return true;
    }
    return false;
  };
}
