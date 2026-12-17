// Recent events for the dashboard, from HOME's point of view. Kept in memory
// only; a restart clears them. Never pass pairing data into an event.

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
