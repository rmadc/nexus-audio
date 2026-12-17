// The dashboard's master controls: volume, play and pause, and the audio window.
import {parseWindow} from '../speakers.mjs';

export function createControlsRoutes(app){
  const {json,body,denyForeign,eventLog,emit,state,homePlayer,store}=app;
  // Answers true when the address is one of its own, false otherwise.
  return async function(req,res){
    if(req.method==='PUT'&&req.url==='/api/volume'){
      if(denyForeign(req,res))return true;
      // The dashboard's master volume: the library tells the phone, so its slider follows.
      const {level}=await body(req);
      if(!Number.isInteger(level)||level<0||level>100)throw Error('Invalid master volume (0 to 100)');
      await homePlayer.setVolume({level,muted:app.playback.volume.muted});
      json(res,200,state());return true;
    }
    if(req.method==='PUT'&&req.url==='/api/playback'){
      if(denyForeign(req,res))return true;
      // The dashboard's play and pause: the library tells the phone, so its button follows.
      const {paused}=await body(req);
      if(typeof paused!=='boolean')throw Error('Invalid pause value');
      await (paused?homePlayer.pause():homePlayer.resume());
      json(res,200,state());return true;
    }
    if(req.method==='PUT'&&req.url==='/api/window'){
      if(denyForeign(req,res))return true;
      // Takes effect from the next song each speaker loads.
      const next=parseWindow(await body(req));
      await store.set('audio-window',next);app.audioWindow=next;
      eventLog.add('HOME',`audio window: ${next.behind} min behind, ${next.ahead} ahead, ${next.next} of the next song`);
      emit('window-changed');json(res,200,state());return true;
    }
    return false;
  };
}
