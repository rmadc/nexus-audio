// Keeps the YouTube receiver running. yt-cast-receiver stops the receiver
// before it reports 'terminate' (for example when YouTube cannot be reached
// during an internet outage) and never starts it again. This starts it again,
// waiting longer after each failure, so casting returns after an outage.
export function keepReceiverRunning({receiver,log,onError,onStarted=()=>{},firstWaitMs=5000,maxWaitMs=300000,timers=globalThis,networkProbe,probeIntervalMs=5000}){
  let waitMs=firstWaitMs,timer=null,probeTimer=null,networkUnavailable=false,stopped=false,generation=0;
  function probeLater(){
    if(!networkProbe||probeTimer||!timer||stopped)return;
    probeTimer=timers.setTimeout(async()=>{
      probeTimer=null;
      try{
        await networkProbe();
        if(stopped||!timer)return;
        if(networkUnavailable){networkUnavailable=false;timers.clearTimeout(timer);timer=null;log('Network returned; retrying YouTube receiver','info');void start();return;}
      }catch{if(stopped||!timer)return;networkUnavailable=true;}
      probeLater();
    },probeIntervalMs);
    probeTimer?.unref?.();
  }
  function later(){
    if(timer||stopped)return;
    const wait=waitMs;waitMs=Math.min(waitMs*2,maxWaitMs);
    log(`YouTube receiver stopped; restarting in ${wait/1000} s`,'warn');
    timer=timers.setTimeout(()=>{timer=null;void start();},wait);
    probeLater();
  }
  async function start(){
    if(stopped)return false;
    const startedGeneration=generation;
    try{await receiver.start();}
    catch(e){onError(e);later();return false;}
    if(stopped||generation!==startedGeneration)return false;
    waitMs=firstWaitMs;networkUnavailable=false;if(probeTimer)timers.clearTimeout(probeTimer);probeTimer=null;
    onStarted();log('YouTube receiver running','info');return true;
  }
  receiver.on('terminate',()=>{generation++;later();});
  return {start,stop(){stopped=true;if(timer)timers.clearTimeout(timer);if(probeTimer)timers.clearTimeout(probeTimer);timer=null;probeTimer=null;}};
}
