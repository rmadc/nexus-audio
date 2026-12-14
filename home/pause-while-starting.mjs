// yt-cast-receiver acts on Pause only when its player is already PLAYING, so a
// Pause sent while a song was starting or resuming was lost.
export function pauseWhileStarting(Base,{statuses,isStarting}){
  return class extends Base{
    async pause(AID){
      if(this.status===statuses.PLAYING||!isStarting())return super.pause(AID);
      this.pausedWhileStarting=true;
      if(!await this.doPause())return false;
      await this.notifyExternalStateChange(statuses.PAUSED);
      return true;
    }
    async play(video,position,AID){
      this.pausedWhileStarting=false;
      const result=await super.play(video,position,AID);
      // The library still reports PLAYING when the interrupted start returns.
      if(this.pausedWhileStarting)await this.notifyExternalStateChange(statuses.PAUSED);
      return result;
    }
    resume(AID){this.pausedWhileStarting=false;return super.resume(AID);}
  };
}
