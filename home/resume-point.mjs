// Where the song was when HOME last shut down. After a restart the phone stays
// connected, but Play sends the same song from 0. That first play resumes
// instead, if it comes soon. Any first play uses the point up, so choosing a
// song again later starts it from the beginning. The saved queue and whether it
// was playing let HOME continue by itself once the phone is back.
import {readFileSync,rmSync,writeFileSync} from 'node:fs';

export function createResumePoint(file,{now=Date.now,maxAgeMs=300000}={}){
  let point=null;
  try{point=JSON.parse(readFileSync(file,'utf8'));}catch{}
  try{rmSync(file,{force:true});}catch{}
  const fresh=saved=>saved&&now()-saved.at<maxAgeMs;
  let untaken=point;
  return {
    save(videoId,position,rest={}){
      if(videoId&&position>0)writeFileSync(file,JSON.stringify({...rest,videoId,position,at:now()}),{mode:0o600});
    },
    // The whole saved point, once, when it is recent.
    take(){
      const saved=untaken;untaken=null;
      return fresh(saved)?saved:null;
    },
    claim(videoId,position){
      const saved=point;point=null;
      const fits=fresh(saved)&&saved.videoId===videoId&&position<1&&Number.isFinite(saved.position);
      return fits?saved.position:position;
    },
  };
}
