// What HOME saves on disk: where it keeps its files, the point to resume at, the
// play history waiting to be sent, and the build each part last reported.
import path from 'node:path';
import {resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFileSync,rmSync,writeFileSync} from 'node:fs';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';

// Everything HOME writes lives in one data folder. HOME_DATA_DIR moves it, for
// example to a container volume. Without it, the folder of server.mjs is used.
export function dataPaths(codeRoot,dataDir){
  const base=dataDir?pathToFileURL(resolve(dataDir)+sep):codeRoot;
  return {
    stateDir:new URL('./.home-state/',base),
    configFile:new URL('./home-config.json',base),
    configTmpFile:new URL('./home-config.json.tmp',base),
  };
}

// Where the song was when HOME last shut down. After a restart the phone stays
// connected, but Play sends the same song from 0. That first play resumes
// instead, if it comes soon. Any first play uses the point up, so choosing a
// song again later starts it from the beginning. The saved queue and whether it
// was playing let HOME continue by itself once the phone is back.

export function createResumePoint(file,{now=Date.now,maxAgeMs=300000}={}){
  let point=null,found='no file';
  try{point=JSON.parse(readFileSync(file,'utf8'));found=`saved ${Math.round((now()-point.at)/1000)} s ago`;}
  catch(e){if(e.code!=='ENOENT')found=`unreadable: ${e.message}`;}
  try{rmSync(file,{force:true});}catch{}
  const fresh=saved=>saved&&now()-saved.at<maxAgeMs;
  let untaken=point;
  return {
    // What the start found, for the log.
    found,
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

// Completed events are persisted before sending and removed only after success.
// A stable event ID lets the store safely deduplicate retries.
export async function createPlayOutbox({dir,url,post=fetch,log=console.error}){
 await mkdir(dir,{recursive:true});
 const file=path.join(dir,'play-outbox.json'),tmp=path.join(dir,'play-outbox.tmp');
 let pending=[];try{pending=JSON.parse(await readFile(file,'utf8'));if(!Array.isArray(pending))throw Error('invalid play outbox');}catch(e){if(e.code!=='ENOENT')throw e;}
 let chain=Promise.resolve();
 const persist=async()=>{await writeFile(tmp,JSON.stringify(pending),{mode:0o600});await rename(tmp,file);};
 const serial=fn=>{const job=chain.then(fn);chain=job.catch(e=>log(`play history: ${e.message}`));return job;};
 const drain=()=>serial(async()=>{
  while(pending.length){
   let response;try{response=await post(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(pending[0]),signal:AbortSignal.timeout(3000)});}catch{return;}
   if(!response.ok)return;
   pending.shift();await persist();
  }
 });
 const timer=setInterval(()=>void drain().catch(()=>{}),30000);timer.unref();
 void drain().catch(()=>{});
 return {
  async add(event){await serial(async()=>{if(!pending.some(x=>x.eventId===event.eventId)){pending.push(event);await persist();}});void drain().catch(()=>{});},
  async flush(){await drain();},
  close(){clearInterval(timer);}
 };
}

// Which build each part runs. A part reports its own version. HOME keeps the
// last report in one file, so a sleeping speaker still shows what it had.

export function readJson(file){try{return JSON.parse(readFileSync(file,'utf8'));}catch{return null;}}

// `latest` is what the repository held when HOME was deployed. A part deployed
// later reports a higher number, which then counts as the latest of its kind.
export function createVersions({latest={},file,log=()=>{}}){
 const seen=(file&&readJson(file))||{};
 function report(id,v){
  if(!v||typeof v.component!=='string'||!Number.isInteger(v.version))return;
  const next={component:v.component,version:v.version,commit:String(v.commit||''),date:String(v.date||'')};
  if(JSON.stringify(seen[id])===JSON.stringify(next))return;
  seen[id]=next;
  if(file)try{writeFileSync(file,JSON.stringify(seen,null,1)+'\n');}catch(e){log(`Could not save versions: ${e.message}`);}
 }
 function list(ids){
  const newest={...latest};
  for(const v of Object.values(seen))newest[v.component]=Math.max(v.version,newest[v.component]||0);
  return ids.map(id=>seen[id]?{id,...seen[id],outdated:seen[id].version<newest[seen[id].component]}:{id});
 }
 return {report,list};
}
