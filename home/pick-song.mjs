// Plays a song chosen on the dashboard. A song in the phone's queue is a jump in
// that queue. Any other song is a detour: it borrows the current song's place, so
// that the queue goes on after it.
export function pickSong(Base){
  return class extends Base{
    constructor(...args){
      super(...args);
      // A queue update from the phone drops a current song it does not list, and
      // the library then stops playback. Show it the interrupted song meanwhile.
      const update=this.queue.updateByMessage.bind(this.queue);
      this.queue.updateByMessage=async(message,client)=>{
        const resume=message.name==='updatePlaylist'&&this.onDetour()?this.detour.resume:null;
        if(!resume)return update(message,client);
        this.queue.setAsCurrent(resume);
        await update(message,client);
        if(!this.queue.current)return;
        this.detour.resume=this.queue.current;
        this.queue.setAsCurrent(this.detour.video);
      };
    }
    onDetour(){return !!this.detour&&this.queue.current?.id===this.detour.video.id;}
    async pick(videoId){
      await this.restoreQueue?.();
      const {current,id,videoIds}=this.queue;
      if(current?.id===videoId)return this.play(current,0);
      const index=videoIds.indexOf(videoId);
      if(id&&index>=0){
        const {ctt,params}=current?.context||{};
        this.detour=null;
        await this.queue.updateByMessage({name:'setPlaylist',payload:{listId:id,videoIds:videoIds.join(','),videoId,currentIndex:String(index),ctt,params}},current?.client);
        return this.play(this.queue.current,0);
      }
      const resume=this.onDetour()?this.detour.resume:current;
      const video={id:videoId,client:resume?.client,...(resume?.context&&{context:{...resume.context}})};
      this.detour=resume?{video,resume}:null;
      return this.play(video,0);
    }
    // Previous goes back to the interrupted song.
    previous(AID){return this.onDetour()?this.play(this.detour.resume,0,AID):super.previous(AID);}
    // A receiver restart keeps the phone's song, not the detour.
    reset(AID){if(this.onDetour())this.queue.setAsCurrent(this.detour.resume);this.detour=null;return super.reset(AID);}
  };
}
