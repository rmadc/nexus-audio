// Trace session calls without logging receiver IDs, tokens, URLs or messages.
export function traceSessionLifecycle(Session, log) {
 const active=new WeakMap();let serial=0;
 for(const method of ['begin','end']){
  const original=Session.prototype[method];
  Session.prototype[method]=function(...args){
   let state=active.get(this);if(!state){state={begin:0,end:0};active.set(this,state);}
   const id=++serial,client=this.client?.name||'unknown';
   const before={...state};state[method]++;
   log(`receiver-session ${client} ${method} #${id} start activeBegin=${before.begin} activeEnd=${before.end}`);
   const finish=outcome=>{state[method]--;log(`receiver-session ${client} ${method} #${id} ${outcome} activeBegin=${state.begin} activeEnd=${state.end}`);};
   try{return Promise.resolve(original.apply(this,args)).then(value=>{finish('returned');return value;},error=>{finish('failed');throw error;});}
   catch(error){finish('failed');throw error;}
  };
 }
}
