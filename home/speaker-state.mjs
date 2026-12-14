// What HOME knows about each speaker: whether it answers, and what its adapter
// says it is doing. Commands and status polls write it; everything that sends to
// a speaker reads it.
export function createSpeakerState(){
  const speakers=new Map();
  const of=id=>{
    let s=speakers.get(id);
    if(!s){s={reachable:true,missed:false,adapter:null};speakers.set(id,s);}
    return s;
  };
  return Object.freeze({
    // The reply to a command, or the lack of one.
    answered(id,ok){of(id).reachable=ok;},
    // One status poll, null when it failed. True when the speaker is back after
    // a failed poll.
    polled(id,status){
      const s=of(id),back=Boolean(status)&&s.missed;
      s.reachable=Boolean(status);s.missed=!status;s.adapter=status?.adapter||null;
      return back;
    },
    reachable:id=>of(id).reachable,
    // Whether the adapter is already playing this playback.
    playing(id,epoch){const a=of(id).adapter;return a?.phase==='PLAYING'&&a.epoch===epoch;},
  });
}
