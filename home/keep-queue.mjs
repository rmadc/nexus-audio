// A receiver restart (after a network outage) resets the library's player. The
// phone still believes its queue is loaded and sends only play, next or
// previous, which then did nothing. Keep the queue and put it back on demand.
export function keepQueue(Base,{position}){
  return class extends Base{
    // What it takes to put the queue back, as plain data; null without a queue.
    snapshot(){
      const {current,id,videoIds}=this.queue;
      if(!current||!id)return null;
      const {index,ctt,params}=current.context||{};
      return {client:current.client,position:position(),payload:{listId:id,videoIds:videoIds.join(','),videoId:current.id,currentIndex:String(index??Math.max(0,videoIds.indexOf(current.id))),ctt,params}};
    }
    reset(AID){
      this.kept=this.snapshot()||this.kept;
      return super.reset(AID);
    }
    // Returns the saved position when it put a queue back, otherwise null.
    async restoreQueue(){
      if(this.queue.current||!this.kept)return null;
      const {client,payload,position:at}=this.kept;
      this.kept=null;
      await this.queue.updateByMessage({name:'setPlaylist',payload},client);
      return at;
    }
    // After a restart of HOME: takes back a saved queue, and plays it when it
    // was playing. A queue the phone has sent meanwhile wins.
    async restart(kept,playing){
      if(this.queue.current||!kept)return false;
      this.kept=kept;
      if(!playing)return false;
      const at=await this.restoreQueue();
      return at===null?false:this.play(this.queue.current,at);
    }
    async resume(AID){
      const at=await this.restoreQueue();
      return at===null?super.resume(AID):this.play(this.queue.current,at,AID);
    }
    async next(AID){await this.restoreQueue();return super.next(AID);}
    async previous(AID){await this.restoreQueue();return super.previous(AID);}
  };
}
