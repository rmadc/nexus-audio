// One yt-dlp lookup per song gives both its metadata and YouTube's loudness
// value. yt-dlp's JSON has no loudness field, so it is read from the raw pages
// that --dump-pages prints.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const args=['--no-playlist','--no-warnings','--extractor-args','youtube:player_client=visionos','-f','bestaudio',
 '--dump-pages','--dump-single-json','--no-quiet','--skip-download'];
const ytDlp=async id=>(await run('yt-dlp',[...args,'https://www.youtube.com/watch?v='+id],{timeout:90000,maxBuffer:32*1024*1024})).stdout;

// How far the song is above YouTube's target. The player response gives the
// song's loudness and the target, and the same difference on each audio format.
function loudnessOf(player){
 const audio=player.playerConfig?.audioConfig;
 const fromAudio=audio?.perceptualLoudnessDb-audio?.loudnessTargetLkfs;
 if(Number.isFinite(fromAudio))return Math.round(fromAudio*100)/100;
 return player.streamingData?.adaptiveFormats?.map(f=>f.loudnessDb).find(Number.isFinite);
}

// loudnessDb is null when the response does not say.
export function parseProbe(stdout){
 let info,loudnessDb=null;
 for(const line of stdout.split('\n')){
  try{
   if(line.startsWith('{'))info=JSON.parse(line);
   else if(line.length>100&&/^[A-Za-z0-9+/=]+\r?$/.test(line)){
    const value=loudnessOf(JSON.parse(Buffer.from(line,'base64')));
    if(Number.isFinite(value))loudnessDb??=value;
   }
  }catch{} // Other pages are not JSON.
 }
 if(!info)throw Error('yt-dlp returned no metadata');
 return {...info,loudnessDb};
}

export function createProbe({db,lookup=ytDlp}){
 const running=new Map();
 const probe=id=>{
  if(!running.has(id))running.set(id,(async()=>{
   const info=parseProbe(await lookup(id));
   if(info.id===id&&info.loudnessDb!==null)db.prepare('INSERT OR REPLACE INTO loudness VALUES (?,?)').run(id,info.loudnessDb);
   return info;
  })().finally(()=>running.delete(id)));
  return running.get(id);
 };
 const loudness=async id=>db.prepare('SELECT loudness_db FROM loudness WHERE video_id=?').get(id)?.loudness_db??(await probe(id)).loudnessDb;
 return {probe,loudness};
}
