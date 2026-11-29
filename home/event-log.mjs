// Recent events for the dashboard, from HOME's point of view. Kept in memory
// only; a restart clears them. Never pass pairing data into an event.
import dgram from 'node:dgram';

export function createEventLog({limit=200,now=()=>Date.now()}={}){
  const events=[],lastByKey=new Map(),boot=now();
  let seq=0;
  function add(source,text,level='info'){
    events.push({seq:++seq,at:now(),source,level,text:String(text).slice(0,240)});
    // The limit is per source, so a busy one cannot push out a quiet one.
    if(events.filter(e=>e.source===source).length>limit)events.splice(events.findIndex(e=>e.source===source),1);
  }
  // Adds an event only when the text for this key differs from the last one.
  function change(key,source,text,level='info'){
    if(lastByKey.get(key)===text)return;
    lastByKey.set(key,text);add(source,text,level);
  }
  const since=(after=0)=>({boot,last:seq,events:events.filter(e=>e.seq>after)});
  return {add,change,since};
}

// The parts of an adapter's /status reply that are worth an event when they change.
export function describeSpeaker(status){
  const adapter=status?.adapter?.phase||'?',agent=status?.agent?.phase||'?';
  const error=status?.agent?.error;
  return {
    text:`adapter ${adapter}, agent ${agent}, renderer ${status?.agent?.rendererAlive?'running':'not running'}${error?`: ${error}`:''}`,
    level:error||adapter==='ERROR'||agent==='ERROR'?'error':'info',
  };
}

// One NCLK1 request. Resolves with the round trip in ms, or rejects.
export function pingClockServer(host,port,timeoutMs=1500){
  return new Promise((resolve,reject)=>{
    const socket=dgram.createSocket('udp4'),started=process.hrtime.bigint();
    const finish=(error,rtt)=>{clearTimeout(timer);try{socket.close();}catch{}error?reject(error):resolve(rtt);};
    const timer=setTimeout(()=>finish(Error(`no reply in ${timeoutMs} ms`)),timeoutMs);
    socket.on('error',e=>finish(e));
    socket.on('message',data=>{if(data.toString().startsWith('NCLK1 1 '))finish(null,Number(process.hrtime.bigint()-started)/1e6);});
    socket.send(`NCLK1 1 ${started}`,port,host,e=>{if(e)finish(e);});
  });
}

// Polls every speaker and the clock server. Rounds never overlap per target.
export function startMonitor({log,clients,clockAddress,intervalMs=3000,slowMs=1500,timeoutMs=8000,fetcher=fetch,ping=pingClockServer}){
  const busy=new Set();
  const once=(key,work)=>{if(busy.has(key))return;busy.add(key);void work().finally(()=>busy.delete(key));};
  async function speaker(c){
    const started=Date.now();
    try{
      const reply=await fetcher(`${c.url}/status`,{signal:AbortSignal.timeout(timeoutMs)});
      if(!reply.ok)throw Error(`HTTP ${reply.status}`);
      const status=await reply.json(),took=Date.now()-started,summary=describeSpeaker(status);
      log.change(`reach:${c.id}`,c.id,'adapter reachable');
      // The adapter sends no agent state while that file is being rewritten.
      if(status.agent)log.change(`state:${c.id}`,c.id,summary.text,summary.level);
      if(status.lastExit)log.change(`exit:${c.id}`,c.id,`ADAPTER CRASHED and was restarted: ${status.lastExit}`,'error');
      if(took>=slowMs)log.add(c.id,`slow status reply: ${took} ms`,'warn');
    }catch(e){log.change(`reach:${c.id}`,c.id,`adapter unreachable: ${e.name==='TimeoutError'?`no reply in ${timeoutMs} ms`:e.cause?.code||e.message}`,'error');}
  }
  async function clock(){
    try{
      const rtt=await ping(clockAddress.host,clockAddress.port);
      log.change('clock','CLOCK','clock server answering');
      if(rtt>=50)log.add('CLOCK',`slow reply: ${Math.round(rtt)} ms`,'warn');
    }catch(e){log.change('clock','CLOCK',`clock server not answering: ${e.message}`,'error');}
  }
  const tick=()=>{
    for(const c of clients())once(c.id,()=>speaker(c));
    if(clockAddress)once('CLOCK',clock);
  };
  tick();
  const timer=setInterval(tick,intervalMs);timer.unref?.();
  return ()=>clearInterval(timer);
}
