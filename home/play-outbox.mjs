import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';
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
