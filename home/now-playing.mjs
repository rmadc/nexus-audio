// What HOME is playing right now: the song, the position, the epoch, and the wait for
// the speakers to confirm a start. One object, changed in place, so everyone who
// holds `playback` sees the current state.
export function createNowPlaying({listening,dispatch,selectedClients,emit,clientTiming}){
  const playback={videoId:null,queuePosition:null,position:0,duration:0,paused:true,volume:{level:100,muted:false},updatedAt:Date.now(),observedAt:Date.now(),epoch:Date.now()};
  // HOME uses one fresh observation at a time for its single position display.
  // This reference does not direct any speaker and may change when reports stop.
  let referenceId=null;
  let latestSpeakerPlaying=null;
  const speakerPlayWaiters=new Set();

  function position(){
    let at=playback.position;
    // While a start is pending nothing is audible yet, so the position stands still.
    if(!playback.paused&&!playback.starting&&playback.observedAt)at+=Math.max(0,(Date.now()-playback.observedAt)/1000);
    return playback.duration>0?Math.min(playback.duration,at):Math.max(0,at);
  }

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

  function waitForSpeakerPlaying(epoch,videoId){
    if(latestSpeakerPlaying?.epoch===epoch&&latestSpeakerPlaying.videoId===videoId)return Promise.resolve(true);
    return new Promise(resolve=>{
      const waiter={epoch,videoId,resolve,timer:setTimeout(()=>{speakerPlayWaiters.delete(waiter);resolve(false);},10000)};
      speakerPlayWaiters.add(waiter);
    });
  }

  // Starts the speakers and waits for any participating speaker to report playback.
  // Returns 'started', 'failed', or 'superseded' when a newer command took over.
  async function start(videoId,at,callbackAt){
    const epoch=playback.epoch;
    playback.starting=true;
    const dispatched=await dispatch('play',{videoId,position:at,epoch});
    if(playback.epoch!==epoch)return 'superseded';
    const confirmed=dispatched?(!selectedClients().length||await waitForSpeakerPlaying(epoch,videoId)):false;
    if(playback.epoch!==epoch)return 'superseded';
    if(!dispatched||!confirmed){
      playback.paused=true;playback.starting=false;playback.observedAt=Date.now();playback.epoch++;
      console.log('HOME trace:',JSON.stringify({event:'playback-confirmation-failed',at:Date.now(),epoch:playback.epoch,dispatched,confirmed}));
      emit('playback-failed');void dispatch('stop',{epoch:playback.epoch});return 'failed';
    }
    emit('play',{videoId,position:at,queuePosition:playback.queuePosition,callbackAt});
    return 'started';
  }

  // A new song: the phone asked for it, or the queue moved on.
  function load(videoId,queuePosition,at){
    Object.assign(playback,{videoId,queuePosition,position:at,duration:0,paused:false,updatedAt:Date.now(),observedAt:Date.now(),epoch:playback.epoch+1,seekedToEnd:false});
    latestSpeakerPlaying=null;referenceId=null;
  }

  // Starts the current song again from a position, for resume and seek.
  function restartAt(at){
    // Stay 2 s short of the end, so the speakers still have audio to start with.
    const target=playback.duration>0?Math.max(0,Math.min(at,playback.duration-2)):Math.max(0,at);
    Object.assign(playback,{position:target,paused:false,starting:true,updatedAt:Date.now(),observedAt:Date.now(),epoch:playback.epoch+1});
    latestSpeakerPlaying=null;referenceId=null;
    return start(playback.videoId,target,Date.now());
  }

  // Pause and stop both keep the position, silence the group and start a new epoch, so
  // that late reports and a pending start from before are stale.
  function halt(){
    listening.break();
    playback.position=position();playback.paused=true;playback.starting=false;playback.epoch++;
    playback.observedAt=playback.updatedAt=Date.now();
  }

  return {playback,position,syncSnapshot,start,load,restartAt,halt,speakerPlayWaiters,
    get latestSpeakerPlaying(){return latestSpeakerPlaying;},set latestSpeakerPlaying(value){latestSpeakerPlaying=value;},
    get referenceId(){return referenceId;},set referenceId(value){referenceId=value;}};
}
