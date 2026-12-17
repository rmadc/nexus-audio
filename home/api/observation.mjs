// What the speakers report while they play: position, drift, mutes. The first report
// of a start confirms it, the one from the reference speaker moves the phone's display,
// and an end report moves on to the next song.
import {PLAYER_STATUSES} from 'yt-cast-receiver';
import {selectReference,groupIsAudible} from '../playback.mjs';
import {isSongId} from './http.mjs';

export function createObservationRoutes(app){
  const {json,body,eventLog,homePlayer,listening,clientTiming,rendererGain,lastObservationSequence,speakerPlayWaiters,selectedClients,naturalAdvance}=app;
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
    return false;
  };
}
