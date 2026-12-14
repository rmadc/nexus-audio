// Where the song was when HOME last shut down. After a restart the phone stays
// connected, but Play sends the same song from 0. That first play resumes
// instead, if it comes soon. Any first play uses the point up, so choosing a
// song again later starts it from the beginning.
import {readFileSync,rmSync,writeFileSync} from 'node:fs';

export function createResumePoint(file,{now=Date.now,maxAgeMs=300000}={}){
  let point=null;
  try{point=JSON.parse(readFileSync(file,'utf8'));}catch{}
  try{rmSync(file,{force:true});}catch{}
  return {
    save(videoId,position){
      if(videoId&&position>0)writeFileSync(file,JSON.stringify({videoId,position,at:now()}),{mode:0o600});
    },
    claim(videoId,position){
      const saved=point;point=null;
      const fits=saved&&saved.videoId===videoId&&position<1&&now()-saved.at<maxAgeMs&&Number.isFinite(saved.position);
      return fits?saved.position:position;
    },
  };
}
