// The speakers: the list HOME is configured with.
import {writeFile,rename} from 'node:fs/promises';
const validClientId=/^[A-Za-z0-9_-]{1,40}$/;
export function validateClients(body){
  if(!body || !Array.isArray(body.clients)||body.clients.length>24)throw Error('Invalid clients');
  const ids=new Set();
  return {clients:body.clients.map(c=>{
    if(!validClientId.test(c.id)||ids.has(c.id)||typeof c.selected!=='boolean'||!Number.isInteger(c.delayMs)||c.delayMs<0||c.delayMs>10000 || typeof c.url!=='string' || !/^http:\/\/(?:192\.168\.[0-9.]+|10\.[0-9.]+|172\.(?:1[6-9]|2[0-9]|3[01])\.[0-9.]+|localhost|127\.0\.0\.1):[0-9]{2,5}$/.test(c.url))throw Error('Invalid client (ID, delay or HTTP URL)');
    ids.add(c.id);
    // This speaker's factor: its percentage of the phone's volume.
    const volumeScale=c.volumeScale===undefined?100:c.volumeScale;
    const muted=c.muted===undefined?false:c.muted;
    const balance=c.balance===undefined?50:c.balance;
    if(!Number.isInteger(balance)||balance<0||balance>100)throw Error('Invalid balance (0 to 100)');
    if(!Number.isInteger(volumeScale)||volumeScale<0||volumeScale>100||typeof muted!=='boolean')throw Error('Invalid mute or volume percentage (0 to 100)');
    return {id:c.id,url:c.url,selected:c.selected,delayMs:c.delayMs,volumeScale,muted,balance};
  })};
}


export function createClientsRoutes(app){
  const {json,body,denyForeign,eventLog,emit,state,configFile,configTmpFile,selectedClients,apiClient,retryStop,sendVolume,scheduleRetime,keepGroupComplete}=app;
  return async function(req,res){
    if(req.method==='PUT'&&req.url==='/api/clients'){
      if(denyForeign(req,res))return true;
      const incoming=await body(req),next=validateClients(incoming);
      const before=new Map(app.config.clients.map(c=>[c.id,c]));
      const tmp=configTmpFile;
      await writeFile(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600});await rename(tmp,configFile);
      app.config=next;
      if(!app.config.clients.some(c=>c.selected&&c.id===app.referenceId))app.referenceId=null;
      emit('clients-changed');json(res,200,state());
      // A deselected speaker is only paused: it keeps the song loaded, so
      // selecting it again is quick. One that does not answer is told to stop
      // until it does. With none left selected, it is stopped.
      for(const prior of before.values())if(prior.selected&&!next.clients.find(c=>c.id===prior.id&&c.selected)){
        const hold=Boolean(app.runningGroup&&app.playback.videoId&&selectedClients().length);
        void apiClient(prior,hold?'pause':'stop',{epoch:app.playback.epoch}).catch(e=>{console.warn('Nexus deselect:',prior.id,e.message);retryStop(prior);});
      }
      // What each save changed, so a press with no effect is visible too.
      for(const c of next.clients){
        const old=before.get(c.id);if(!old)continue;
        const changes=['selected','delayMs','volumeScale','muted','balance'].filter(k=>old[k]!==c[k]).map(k=>`${k} ${old[k]} to ${c[k]}`);
        if(changes.length)eventLog.add(c.id,`setting changed: ${changes.join(', ')}`);
      }
      // Apply gain/mute immediately. The desired settings persist in home-config.json.
      // No restart/rejoin is necessary just to mute or calibrate volume.
      for(const c of next.clients){
        const old=before.get(c.id);
        if(c.selected && old?.selected && (old.muted!==c.muted||old.volumeScale!==c.volumeScale||old.balance!==c.balance)){
          if(app.playback.videoId)void sendVolume(c).catch(e=>console.warn('Nexus volume:',c.id,e.message));
        }
      }
      for(const c of next.clients){
        const old=before.get(c.id);
        if(c.selected&&old?.selected&&old.delayMs!==c.delayMs)scheduleRetime(c.id);
      }
      const added=next.clients.filter(c=>c.selected&&!before.get(c.id)?.selected);
      // keepGroupComplete brings a speaker in, at once when just selected.
      if(added.length)void keepGroupComplete(new Set(added.map(c=>c.id))).catch(e=>eventLog.add('HOME',`join check failed: ${e.message}`,'error'));
      return true;
    }
    return false;
  };
}
