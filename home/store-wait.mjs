// The speakers load the next song only once the song store has it, so that it
// comes from YouTube once. A store that cannot be reached, or does not have the
// song in time, does not hold them back: they then fetch it themselves.
//   'stored'      the store has it
//   'unreachable' the store did not answer
//   'late'        the store answered but did not have it within the limit
//   'stale'       the song is no longer wanted
export async function waitForStore({has,wanted,limitMs=60000,everyMs=2000,now=Date.now,
 sleep=ms=>new Promise(done=>setTimeout(done,ms).unref())}){
 const until=now()+limitMs;
 while(wanted()){
  let found;
  try{found=await has();}catch{return wanted()?'unreachable':'stale';}
  if(!wanted())break;
  if(found)return 'stored';
  if(now()>=until)return 'late';
  await sleep(everyMs);
 }
 return 'stale';
}
