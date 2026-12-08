// A receiver restart (after a network outage) resets the library's player. The
// phone still believes its queue is loaded and sends only play, next or
// previous, which then did nothing. Keep the queue and put it back on demand.
export function keepQueue(Base,{position}){
  return class extends Base{
    reset(AID){
      const {current,id,videoIds}=this.queue;
      if(current&&id){
        const {index,ctt,params}=current.context||{};
        this.kept={client:current.client,position:position(),payload:{listId:id,videoIds:videoIds.join(','),videoId:current.id,currentIndex:String(index??Math.max(0,videoIds.indexOf(current.id))),ctt,params}};
      }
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
    async resume(AID){
      const at=await this.restoreQueue();
      return at===null?super.resume(AID):this.play(this.queue.current,at,AID);
    }
    async next(AID){await this.restoreQueue();return super.next(AID);}
    async previous(AID){await this.restoreQueue();return super.previous(AID);}
  };
}
