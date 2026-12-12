// Later commands queue behind a pause, stop or volume change, so one dead speaker
// must not hold up the rest. A speaker that did not answer last time is still
// sent the command, but HOME does not wait for it.
export function createSpeakerWait(){
 const silent=new Set();
 function answered(id,ok){if(ok)silent.delete(id);else silent.add(id);}
 function settle(clients,send){
  // With nobody else to hear from, wait: one of them may be back.
  const others=clients.some(c=>!silent.has(c.id));
  return Promise.allSettled(clients.map(c=>{
   const skip=others&&silent.has(c.id),sent=send(c);
   if(!skip)return sent;
   sent.catch(()=>{});
   return Promise.reject(Error(`${c.id} did not answer last time`));
  }));
 }
 return Object.freeze({answered,settle});
}
