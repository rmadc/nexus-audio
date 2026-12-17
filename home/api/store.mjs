// The song store as the dashboard sees it: the list, keeping and deleting songs,
// and playing one.
import {gainFor} from '../speakers.mjs';
import {isSongId} from './http.mjs';

export function createStoreRoutes(app){
  const {json,body,denyForeign,eventLog,homePlayer,store,nextVideoId}=app;
  // Answers true when the address is one of its own, false otherwise.
  return async function(req,res){
    if(req.method==='GET'&&req.url==='/api/store'){
      if(!process.env.NEXUS_STORE_URL){json(res,200,{configured:false});return true;}
      try{
        const reply=await fetch(new URL('/stats',process.env.NEXUS_STORE_URL),{signal:AbortSignal.timeout(2000)});
        if(!reply.ok)throw Error(`HTTP ${reply.status}`);
        json(res,200,{configured:true,...await reply.json()});
      }catch(e){json(res,200,{configured:true,error:e.message});}
      return true;
    }
    if(req.method==='GET'&&req.url==='/api/store/songs'){
      if(!process.env.NEXUS_STORE_URL){json(res,404,{error:'no song store'});return true;}
      try{
        const reply=await fetch(new URL('/songs',process.env.NEXUS_STORE_URL),{signal:AbortSignal.timeout(2000)});
        if(!reply.ok)throw Error(`HTTP ${reply.status}`);
        json(res,200,{songs:(await reply.json()).map(song=>({...song,gainDb:gainFor(song.loudnessDb)})),current:app.playback.videoId,paused:app.playback.paused,next:nextVideoId()??null});
      }catch(e){json(res,502,{error:e.message});}
      return true;
    }
    if((req.method==='PUT'||req.method==='DELETE')&&/^\/api\/store\/songs\/[A-Za-z0-9_-]{11}(?:\/sticky)?$/.test(req.url)){
      if(denyForeign(req,res))return true;
      if(!process.env.NEXUS_STORE_URL){json(res,404,{error:'no song store'});return true;}
      try{
        const request={method:req.method,signal:AbortSignal.timeout(10000)};
        if(req.method==='PUT'){request.headers={'content-type':'application/json'};request.body=JSON.stringify(await body(req));}
        const reply=await fetch(new URL(req.url.replace('/api/store',''),process.env.NEXUS_STORE_URL),request);
        let result;try{result=await reply.json();}catch{result={error:`Datastore HTTP ${reply.status}`};}
        json(res,reply.status,result);
      }catch(e){json(res,502,{error:e.message});}
      return true;
    }
    if(req.method==='POST'&&req.url==='/api/store/play'){
      if(denyForeign(req,res))return true;
      const {videoId}=await body(req);
      if(!isSongId(videoId)){json(res,400,{error:'Invalid video ID'});return true;}
      // Starting takes seconds, so the answer does not wait for it.
      homePlayer.dashboardPick=videoId;
      homePlayer.pick(videoId).catch(e=>eventLog.add('HOME',`playing the picked song failed: ${e.message}`,'error'));
      json(res,202,{ok:true});return true;
    }
    return false;
  };
}
