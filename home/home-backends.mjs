// M35: HOME player-family backend registry. Audio output and native PLL stay on clients.
// No side effects, no network access until explicitly invoked.
import {strategyFor,FAMILY} from './sync-strategies.mjs';

export class BackendError extends Error {}
export const PLAYER_COMMANDS=Object.freeze(['prepare','startAt','pause','resume','seek','stop','volume','play','rateAdjust','preload']);
const REQUIRED_NATIVE=['prepare','startAt','stop','volume'];
export function validateCapabilities(cap){
 if(!cap||!Object.values(FAMILY).includes(cap.family))throw new BackendError('Unknown playback family');
 if(cap.family===FAMILY.NATIVE){
  if(cap.synchronization?.strategy!=='client-managed'||cap.synchronization?.homeMonotonicClock!==true)throw new BackendError('Native synchronization contract invalid');
  for(const cmd of REQUIRED_NATIVE)if(cap.commands?.[cmd]!==true)throw new BackendError(`Native missing mandatory ${cmd}`);
 }
 return Object.freeze({...cap,commands:Object.freeze({...cap.commands})});
}
export function createHomeBackends({send,fetchCapabilities,knownNativeIds=[],ttlMs=60000,now=()=>Date.now()}){
 if(typeof send!=='function'||typeof fetchCapabilities!=='function')throw new BackendError('send and fetchCapabilities required');
 const known=new Set(knownNativeIds),cache=new Map();
 async function resolve(client,{refresh=false}={}){
  const id=client.id; if(!id)throw new BackendError('Missing client ID');
  const old=cache.get(id);if(!refresh&&old&&old.until>now())return old.cap;
  let cap;
  try{cap=validateCapabilities(await fetchCapabilities(client));}
  catch(e){if(known.has(id))throw new BackendError(`Native ${id} capability probe failed: ${e.message}`);
   // Existing Chromium receivers do not expose /capabilities. Preserve existing behavior.
   cap=validateCapabilities({family:FAMILY.CHROMIUM,commands:Object.fromEntries(PLAYER_COMMANDS.map(x=>[x,true]))});
  }
  if(known.has(id)&&cap.family!==FAMILY.NATIVE)throw new BackendError(`Configured native ${id} did not identify as native`);
  if(cap.family===FAMILY.NATIVE&&!known.has(id))throw new BackendError(`Unregistered native ${id}: explicitly opt in before routing`);
  cache.set(id,{cap,until:now()+ttlMs});return cap;
 }
 async function dispatch(client,action,args={},{purpose='transport'}={}){
  if(!PLAYER_COMMANDS.includes(action))throw new BackendError(`Unknown command ${action}`);
  const cap=await resolve(client); const strategy=strategyFor(cap);
  if(purpose==='sync-correction'&&strategy.owner==='client')return {ok:true,skipped:true,reason:'native-client-managed'};
  if(cap.commands?.[action]===false)throw new BackendError(`${client.id}: ${action} unsupported`);
  return send(client,action,args);
 }
 async function correctionsAllowed(client){return (await resolve(client)).family===FAMILY.CHROMIUM;}
 return Object.freeze({resolve,dispatch,correctionsAllowed,clear:(id)=>id?cache.delete(id):cache.clear()});
}
export function nativeClientDeclaration(cap){return {family:cap.family,driver:cap.output,clockAuthority:cap.synchronization?.authority,
  driftOwner:strategyFor(cap).owner,manualDelayOwner:'home',commands:cap.commands};}
