// Capture only the first few state updates after a track request. Song IDs and
// numeric positions are useful for diagnosing stale phone displays; payloads,
// account data and receiver session IDs are deliberately excluded.
export function tracePlayerState(player,{log=console.log,now=Date.now,windowMs=15000,maxEvents=25}={}){
 let until=null,count=0;
 player.on('state',({current})=>{
  if(until===null||now()>until||count>=maxEvents||!current)return;
  count++;
  const song=current.queue?.current;
  log(`receiver-player-state ${JSON.stringify({videoId:song?.id||null,queuePosition:song?.context?.index??null,position:current.position,status:current.status})}`);
 });
 return {begin(){until=now()+windowMs;count=0;}};
}
