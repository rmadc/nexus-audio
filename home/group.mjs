// Telling the speakers what to do: start, pause, stop and volume, one command at a
// time; retrying a stop a speaker missed; bringing in a speaker that joins or comes
// back; loading the next song ahead; and a delay change while it plays. It owns the
// running group and its health. What should be playing, the speaker list and the
// window are asked of HOME when needed, so this always sees the current ones.
import {createNativeGroup} from './playback.mjs';
import {createDispatchQueue,createSongGains,readClockNs,waitForStore,speakerLevel,windowArgs} from './speakers.mjs';
import {errorCauses,isSongId} from './api/http.mjs';

export function createGroup({playback,audioWindow,selectedClients,nextVideoId,eventLog,emit,speakers,speakerWait,clientTiming,lastObservationSequence}){
  const songGain=createSongGains({storeUrl:process.env.NEXUS_STORE_URL});
  const nativeGroup=createNativeGroup({send:(c,action,args)=>apiClient(c,action,args),clockNs:()=>{
    const [host,port]=(process.env.NEXUS_CLOCK_PROBE||'127.0.0.1:48790').split(':');
    return readClockNs(host,Number(port||48790));
  },startLeadMs:0});
  let runningGroup=null;
  function clientVolume(c){
   const level=speakerLevel(playback().volume?.level,c.volumeScale??100);
   return {level,muted:Boolean(playback().volume?.muted||c.muted),balance:c.balance??50};
  }
  // Each step is logged: what HOME sent, what the adapter applied and, from its
  // reports, the volume the renderer is using.
  async function sendVolume(c){
   const volume=clientVolume(c);
   const answer=await apiClient(c,'volume',{volume,epoch:playback().epoch});
   eventLog.add(c.id,`volume sent: ${volume.muted?'muted':`${volume.level} %`}; adapter gain ${answer?.gain} (${answer?.applied})`);
   return answer;
  }

  // Repeated presses of + or - become one change. While nothing plays, the new
  // delay simply applies at the next start.
  const retimes=new Map();
  function scheduleRetime(id){
   clearTimeout(retimes.get(id));
   retimes.set(id,setTimeout(()=>{
    retimes.delete(id);
    const session=runningGroup,c=selectedClients().find(x=>x.id===id);
    if(!c||!session||session.epoch!==playback().epoch||playback().paused||playback().starting)return;
    nativeGroup.retime({client:c,session,delayMs:c.delayMs||0})
     .then(()=>eventLog.add(id,`delay ${c.delayMs} ms applied while playing`),
      e=>eventLog.add(id,`delay change failed: ${e.message}; it applies at the next start`,'warn'));
   },300));
  }
  // Cache requests are asynchronous and ordered, so a slow request cannot replace
  // a newer current/next pair after the queue changes.
  let cachePosts=Promise.resolve();
  function requestCache(current,next=null){
   if(!process.env.NEXUS_STORE_URL||!isSongId(current))return;
   cachePosts=cachePosts.catch(()=>{}).then(async()=>{
    const response=await fetch(new URL('/cache',process.env.NEXUS_STORE_URL),{method:'POST',headers:{'content-type':'application/json'},
     body:JSON.stringify({current,next:isSongId(next)?next:null}),signal:AbortSignal.timeout(3000)});
    if(!response.ok)throw Error(`store HTTP ${response.status}`);
   }).catch(e=>eventLog.change('cache-request','HOME',`song store unavailable: ${e.message}`,'warn'));
  }
  // A few seconds into a song, the speakers load the next one in the queue, so
  // that moving to it does not wait for the download. With a song store they load
  // it once the store has it; a skip before that loads it from YouTube.
  const storeHas=async videoId=>(await fetch(new URL(`/songs/${videoId}/audio`,process.env.NEXUS_STORE_URL),{method:'HEAD',signal:AbortSignal.timeout(3000)})).ok;
  function schedulePreload(epoch,ids){
   setTimeout(()=>void preloadNext(epoch,ids),4000).unref();
  }
  async function preloadNext(epoch,ids){
   if(playback().epoch!==epoch)return;
   const videoId=nextVideoId();
   if(!videoId||videoId===playback().videoId)return;
   if(runningGroup?.epoch===epoch)runningGroup.nextSent=videoId;
   requestCache(playback().videoId,videoId);
   void songGain(videoId); // known before the next song starts
   if(process.env.NEXUS_STORE_URL){
    const found=await waitForStore({has:()=>storeHas(videoId),wanted:()=>playback().epoch===epoch&&nextVideoId()===videoId});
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
   if(!session?.nextSent||playback().epoch!==session.epoch)return;
   const next=nextVideoId();
   if(!next||next===session.nextSent)return;
   session.nextSent=next;
   void preloadNext(session.epoch,selectedClients().filter(c=>speakers.reachable(c.id)).map(c=>c.id));
  }

  let groupHealth={ok:true,phase:'idle',failures:[],epoch:0};
  function groupFailure(action,selected,failures){
   groupHealth={ok:false,phase:'failed',action,epoch:playback().epoch,failures,at:Date.now()};
   emit('group-failed',{action,failures});
   // Best-effort rollback; never turn a failed group into a success.
   void Promise.allSettled(selected.map(c=>apiClient(c,'stop',{epoch:playback().epoch})));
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
       try{await apiClient(c,'stop',{epoch:playback().epoch});if(stopRetries.get(c.id)===token){stopRetries.delete(c.id);if(attempt||waited)eventLog.add(c.id,'stop reached the speaker after retrying');}return;}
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
    args={...args,...windowArgs(audioWindow(),action)};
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
      if(action==='play'&&args.epoch!==playback().epoch)return false;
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
          if(runningGroup!==session||playback().epoch!==args.epoch)return;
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
          stillCurrent:c=>args.epoch===playback().epoch&&(!c||selectedClients().some(x=>x.id===c.id)),onMember,signal:controller.signal,gainDb
        });
        if(args.epoch!==playback().epoch)return false;
        groupHealth={ok:true,phase:'starting',epoch:args.epoch,failures:[],at:nativeResult.at};
        session=runningGroup={videoId:args.videoId,epoch:args.epoch,position:nativeResult.position,startNs:nativeResult.startNs,at:nativeResult.at,gainDb:nativeResult.gainDb,since:Date.now(),attempts:new Map(),joining:new Set(starting.map(c=>c.id)),started:new Set()};
        for(const event of pendingEvents)onMember(event);
        void gainDb.then(gain=>{
          if(gain===null||gain===session.gainDb||runningGroup!==session||playback().epoch!==args.epoch)return;
          session.gainDb=lateGainDb=gain;
          for(const c of selectedClients())if(session.started.has(c.id))void applyGain(c);
        });
        emit('native-group-start',{epoch:args.epoch,at:nativeResult.at,clients:nativeResult.started});
        return true;
      }catch(e){if(args.epoch!==playback().epoch)return false;console.log('HOME native failure:',JSON.stringify({message:e.message,details:e.details||null}));return groupFailure(action,selected,[e.message]);}
    },e=>{
      // Without this, one unreachable speaker could end HOME. The group failure
      // also sends stop to each speaker on its own.
      console.log('HOME dispatch failure:',JSON.stringify({action,message:e.message}));
      return groupFailure(action,selectedClients(),[e.message]);
    });
  }


  // A selected speaker that is not in a running playback (just selected, back
  // again, or it failed) is brought in, at most three times per start. One just selected
  // does not wait: its old report may still look fresh.
  async function keepGroupComplete(justSelected=new Set()){
   const session=runningGroup;
   const current=()=>runningGroup===session&&playback().epoch===session.epoch&&!playback().paused&&!playback().starting;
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

  return {queueDispatch,apiClient,retryStop,sendVolume,scheduleRetime,keepGroupComplete,requestCache,schedulePreload,followQueue,clientVolume,
    get runningGroup(){return runningGroup;},get health(){return groupHealth;}};
}
