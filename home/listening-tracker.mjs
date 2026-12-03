// A single HOME-owned listening session. Observations are accepted only from
// the current reporting speaker; a changed epoch, speaker, pause or seek resets the
// baseline so jumps and gaps cannot masquerade as listening time.
import {randomUUID} from 'node:crypto';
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
