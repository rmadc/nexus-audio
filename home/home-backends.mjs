// Speaker adapters: HOME checks what each one can do before it sends commands.
// Audio output and synchronization stay on the speakers.
// No side effects, no network access until explicitly invoked.
export class BackendError extends Error {}
export const PLAYER_COMMANDS=Object.freeze(['prepare','startAt','pause','stop','volume','preload']);
const REQUIRED=['prepare','startAt','stop','volume'];
export function validateCapabilities(cap){
 if(cap?.family!=='native-audio')throw new BackendError('Unknown playback family');
 if(cap.synchronization?.strategy!=='client-managed'||cap.synchronization?.homeMonotonicClock!==true)throw new BackendError('Native synchronization contract invalid');
 for(const cmd of REQUIRED)if(cap.commands?.[cmd]!==true)throw new BackendError(`Native missing mandatory ${cmd}`);
 return Object.freeze({...cap,commands:Object.freeze({...cap.commands})});
}
export function createHomeBackends({send,fetchCapabilities,ttlMs=60000,now=()=>Date.now()}){
 if(typeof send!=='function'||typeof fetchCapabilities!=='function')throw new BackendError('send and fetchCapabilities required');
 const cache=new Map();
 async function resolve(client,{refresh=false}={}){
  const id=client.id; if(!id)throw new BackendError('Missing client ID');
  const old=cache.get(id);if(!refresh&&old&&old.until>now())return old.cap;
  let cap;
  try{cap=validateCapabilities(await fetchCapabilities(client));}
  catch(e){throw new BackendError(`Native ${id} capability probe failed: ${e.message}`,{cause:e});}
  cache.set(id,{cap,until:now()+ttlMs});return cap;
 }
 async function dispatch(client,action,args={}){
  if(!PLAYER_COMMANDS.includes(action))throw new BackendError(`Unknown command ${action}`);
  const cap=await resolve(client);
  if(cap.commands?.[action]===false)throw new BackendError(`${client.id}: ${action} unsupported`);
  return send(client,action,args);
 }
 return Object.freeze({resolve,dispatch});
}
