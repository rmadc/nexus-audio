// Keeps the YouTube receiver running. yt-cast-receiver stops the receiver
// before it reports 'terminate' (for example when YouTube cannot be reached
// during an internet outage) and never starts it again. This starts it again,
// waiting longer after each failure, so casting returns after an outage.
export function keepReceiverRunning({receiver,log,onError,onStarted=()=>{},firstWaitMs=5000,maxWaitMs=300000,timers=globalThis}){
  let waitMs=firstWaitMs,timer=null,stopped=false,generation=0;
  function later(){
    if(timer||stopped)return;
    const wait=waitMs;waitMs=Math.min(waitMs*2,maxWaitMs);
    log(`YouTube receiver stopped; restarting in ${wait/1000} s`,'warn');
    timer=timers.setTimeout(()=>{timer=null;void start();},wait);
  }
  async function start(){
    if(stopped)return false;
    const startedGeneration=generation;
    try{await receiver.start();}
    catch(e){onError(e);later();return false;}
    if(stopped||generation!==startedGeneration)return false;
    waitMs=firstWaitMs;onStarted();log('YouTube receiver running','info');return true;
  }
  receiver.on('terminate',()=>{generation++;later();});
  return {start,stop(){stopped=true;if(timer)timers.clearTimeout(timer);timer=null;}};
}
