// A song no speaker can play (for example an age-restricted one) must not end
// playback: move on to the next. The cap keeps an outage, where every song
// fails, from running through the whole queue. A song that starts resets it.
export function createUnplayableSkipper({next,epoch,log,max=2,delayMs=1000,timers=globalThis}){
 let skipped=0;
 return {
  started(){skipped=0;},
  failed(){
   if(skipped>=max){log('no song would start; staying stopped','warn');return;}
   skipped++;
   const failedAt=epoch();
   // Wait for the library to report "stopped". Any newer command wins.
   timers.setTimeout(()=>{
    if(epoch()!==failedAt)return;
    log('song would not start; skipping to the next','warn');
    Promise.resolve(next()).catch(e=>log(`next song failed: ${e.message}`,'error'));
   },delayMs);
  },
 };
}
