// Keep at most one waiting unsolicited PLAYING position update per session.
// Track changes, pauses and replies stay on the library's normal ordered path.
export function coalesceReceiverState(Session){
 const send=Session.prototype.sendMessage,states=new WeakMap();
 Session.prototype.sendMessage=function(messages,...args){
  const list=Array.isArray(messages)?messages:[messages];
  const periodic=list.length===1&&list[0]?.name==='onStateChange'&&list[0].AID==null&&list[0].payload?.state===1;
  let state=states.get(this);if(!state){state={running:false,pending:null};states.set(this,state);}
  const cancel=()=>{if(state.pending){state.pending.resolve(false);state.pending=null;}};
  if(!periodic){cancel();return send.call(this,messages,...args);}
  const dispatch=(item)=>{
   state.running=true;
   let result;
   try{result=send.call(this,item.messages,...item.args);}catch(error){state.running=false;item.reject(error);cancel();return;}
   Promise.resolve(result).then(value=>{item.resolve(value);state.running=false;const next=state.pending;state.pending=null;if(next)dispatch(next);},
    error=>{item.reject(error);state.running=false;cancel();});
  };
  return new Promise((resolve,reject)=>{
   const item={messages,args,resolve,reject};
   if(state.running){cancel();state.pending=item;}else dispatch(item);
  });
 };
}
