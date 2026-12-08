// Keep at most one waiting unsolicited player-state update per session.
// Explicit replies, pauses and unrelated messages keep the normal ordered path.
export function coalesceReceiverState(Session){
 const send=Session.prototype.sendMessage,states=new WeakMap();
 Session.prototype.sendMessage=function(messages,...args){
  const list=Array.isArray(messages)?messages:[messages];
  const unsolicited=list.length>0&&list.every(message=>message?.AID==null&&['onStateChange','nowPlaying','onHasPreviousNextChanged'].includes(message.name));
  const metadata=unsolicited&&list.some(message=>message.name==='nowPlaying');
  const periodic=unsolicited&&list.length===1&&list[0].name==='onStateChange'&&list[0].payload?.state===1;
  let state=states.get(this);if(!state){state={running:false,pending:null};states.set(this,state);}
  const cancel=()=>{if(state.pending){state.pending.resolve(false);state.pending=null;}};
  if(!periodic&&!metadata){
   if(list.some(message=>['onStateChange','nowPlaying','loungeScreenDisconnected'].includes(message?.name)))cancel();
   return send.call(this,messages,...args);
  }
  const dispatch=(item)=>{
   state.running=true;
   let result;
   try{result=send.call(this,item.messages,...item.args);}catch(error){state.running=false;item.reject(error);cancel();return;}
   Promise.resolve(result).then(value=>{item.resolve(value);state.running=false;const next=state.pending;state.pending=null;if(next)dispatch(next);},
    error=>{item.reject(error);state.running=false;cancel();});
  };
  return new Promise((resolve,reject)=>{
   const item={messages,args,resolve,reject,metadata};
   if(state.running){
    // A position-only update must not discard the only waiting track metadata.
    if(periodic&&state.pending?.metadata){resolve(false);return;}
    cancel();state.pending=item;
   }else dispatch(item);
  });
 };
}
