// Later commands queue behind a pause, stop or volume change, so one dead speaker
// must not hold up the rest. A speaker that did not answer last time is still
// sent the command, but HOME does not wait for it.
import {createSpeakerState} from './speaker-state.mjs';

export function createSpeakerWait(state=createSpeakerState()){
 const {answered,reachable}=state;
 function settle(clients,send){
  // With nobody else to hear from, wait: one of them may be back.
  const others=clients.some(c=>reachable(c.id));
  return Promise.allSettled(clients.map(c=>{
   const skip=others&&!reachable(c.id),sent=send(c);
   if(!skip)return sent;
   sent.catch(()=>{});
   return Promise.reject(Error(`${c.id} did not answer last time`));
  }));
 }
 return Object.freeze({answered,settle});
}
