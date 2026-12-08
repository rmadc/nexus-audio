// Trace session calls without logging receiver IDs, tokens, URLs or messages.
export function traceSessionLifecycle(Session, log, now=Date.now) {
 const active=new WeakMap();let serial=0;
 let windowStart=now(),written=0,suppressed=0;
 function record(line){
  const at=now();
  if(at-windowStart>=1000){if(suppressed)log(`receiver-session suppressed ${suppressed} lines`);windowStart=at;written=0;suppressed=0;}
  if(written<20){written++;log(line);}else suppressed++;
 }
 for(const method of ['begin','end']){
  const original=Session.prototype[method];
  Session.prototype[method]=function(...args){
   let state=active.get(this);if(!state){state={begin:0,end:0};active.set(this,state);}
   const id=++serial,client=this.client?.name||'unknown';
   const before={...state};state[method]++;
   record(`receiver-session ${client} ${method} #${id} start activeBegin=${before.begin} activeEnd=${before.end}`);
   const finish=outcome=>{state[method]--;record(`receiver-session ${client} ${method} #${id} ${outcome} activeBegin=${state.begin} activeEnd=${state.end}`);};
   try{return Promise.resolve(original.apply(this,args)).then(value=>{finish('returned');return value;},error=>{finish('failed');throw error;});}
   catch(error){finish('failed');throw error;}
  };
 }
 const send=Session.prototype.sendMessage;
 if(typeof send==='function')Session.prototype.sendMessage=function(messages,...args){
  const relevant=(Array.isArray(messages)?messages:[messages]).filter(message=>message?.name==='nowPlaying'||message?.name==='onStateChange');
  const names=relevant.map(message=>message.name),response=relevant.some(message=>message.AID!=null);
  if(!names.length)return send.call(this,messages,...args);
  const started=now();
  return Promise.resolve(send.call(this,messages,...args)).then(value=>{
   const elapsed=now()-started;if(elapsed>=500)record(`receiver-state-send ${names.join('+')} elapsedMs=${elapsed} sent=${value===true} response=${response}`);
   return value;
  },error=>{
   const elapsed=now()-started;record(`receiver-state-send ${names.join('+')} elapsedMs=${elapsed} failed`);throw error;
  });
 };
}
