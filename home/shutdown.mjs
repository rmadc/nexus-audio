// Stops HOME without telling YouTube. receiver.stop() would end the cast session,
// so the phone would drop it; leaving the session alone lets a restarted HOME,
// which keeps the same screen ID, be found again. The speakers are stopped here
// because nothing else does it. The process has to be ended: the receiver still
// holds its connections to YouTube open.
export function createShutdown({stopTimers,stopSpeakers,closeServer,exit,waitMs=4000}){
  let closing=false;
  return async function shutdown(){
    if(closing)return;closing=true;
    stopTimers();
    let timer;
    const limit=new Promise(done=>{timer=setTimeout(done,waitMs);});
    try{await Promise.race([stopSpeakers(),limit]);}catch{}
    clearTimeout(timer);
    closeServer();
    exit(0);
  };
}
