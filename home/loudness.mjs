// YouTube's loudness value for each song, asked from the song store, as the gain
// that brings the song to YouTube's target. Every speaker gets the same gain.
const LIMIT_DB=12;
export const gainFor=loudnessDb=>Number.isFinite(loudnessDb)?Math.min(LIMIT_DB,Math.max(-LIMIT_DB,-loudnessDb))||0:null;

export function createSongGains({storeUrl,request=fetch,keep=200}){
 const known=new Map();
 // Resolves to the gain in dB, or null when the store cannot tell.
 return videoId=>{
  if(!storeUrl)return Promise.resolve(null);
  if(!known.has(videoId)){
   const asked=(async()=>{
    const reply=await request(new URL(`/songs/${videoId}/loudness`,storeUrl),{signal:AbortSignal.timeout(30000)});
    return reply.ok?gainFor((await reply.json()).loudnessDb):null;
   })().catch(()=>null);
   known.set(videoId,asked);
   // An unknown value is asked again next time.
   void asked.then(gain=>{if(gain===null)known.delete(videoId);});
   if(known.size>keep)known.delete(known.keys().next().value);
  }
  return known.get(videoId);
 };
}
