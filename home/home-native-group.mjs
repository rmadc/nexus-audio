// Native Audio group start: each speaker starts as soon as it is ready.
// This module is side-effect-free until a caller explicitly invokes its methods.
// HOME sends a {level,muted} volume envelope to the native adapter.
// Numeric HOME client volumes are percentages, not normalized gains.
export function normalizeHomeVolume(value){
 const raw=typeof value==='number'?{level:value,muted:false}:value;
 if(!raw||typeof raw.level!=='number'||!Number.isFinite(raw.level)||raw.level<0||raw.level>100||typeof raw.muted!=='boolean')throw new GroupStartError('Invalid HOME volume');
 const balance=raw.balance??50;
 if(!Number.isInteger(balance)||balance<0||balance>100)throw new GroupStartError('Invalid balance');
 return {level:raw.level,muted:raw.muted,balance};
}
// Speakers play a song at 0 dB unless told otherwise.
const songGain=gainDb=>gainDb?{gainDb}:{};
export class GroupStartError extends Error {constructor(message,details={}){super(message);this.name='GroupStartError';this.details=details;}}
const distinct=clients=>Array.isArray(clients)&&clients.length>0&&clients.every(c=>typeof c?.id==='string'&&c.id.length>0)&&new Set(clients.map(c=>c.id)).size===clients.length;
export function createNativeGroup({send,clock=()=>Date.now(),startLeadMs=0,prepareTimeoutMs=120000,gainWaitMs=150,clockNs}={}){
 if(typeof send!=='function')throw new TypeError('Speaker sender required');
 if(typeof clockNs!=='function')throw new TypeError('Clock reader required');
 if(!Number.isFinite(startLeadMs)||startLeadMs<0||!Number.isFinite(prepareTimeoutMs)||prepareTimeoutMs<=0)throw new TypeError('Invalid timing');
 async function stopAll(clients){return Promise.allSettled(clients.map(c=>send(c,'stop',{})));}
 async function start({clients,videoId,epoch,position=0,volumeById={},fixedDelayMsById={},gainDb=null,stillCurrent=()=>true,onMember=()=>{},signal}){
  if(!distinct(clients))throw new GroupStartError('Group requires unique registered client IDs');
  if(typeof videoId!=='string'||!/^[\w-]{11}$/.test(videoId)||!Number.isSafeInteger(epoch))throw new GroupStartError('Invalid playback identity');
  if(!Number.isFinite(position)||position<0)throw new GroupStartError('Invalid start position');
  const members=[...clients],failed=[];let anchorPromise;
  const current=c=>{if(signal?.aborted||!stillCurrent(c))throw new GroupStartError('Playback changed');};
  const anchor=()=>anchorPromise||(anchorPromise=(async()=>{
   // A song gain that is not known by now is applied later, while it plays.
   let timer;const gain=await Promise.race([gainDb,new Promise(done=>{timer=setTimeout(done,gainWaitMs,null);})]);clearTimeout(timer);
   current();const startNs=(await clockNs())+BigInt(Math.round(startLeadMs*1e6));current();
   const at=clock()+startLeadMs;
   console.log('HOME native timing:',JSON.stringify({phase:'committing',at:clock(),scheduledAt:at}));
   return {startNs,at,gainDb:Number.isFinite(gain)?gain:0};
  })());
  const timed=(promise)=>new Promise((resolve,reject)=>{
   let finished=false;
   const finish=(fn,value)=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',cancelPrepare);fn(value);};
   const cancelPrepare=()=>finish(reject,new GroupStartError('Playback changed'));
   const timer=setTimeout(()=>finish(reject,Error('prepare timeout')),prepareTimeoutMs);
   if(signal?.aborted)cancelPrepare();else signal?.addEventListener('abort',cancelPrepare,{once:true});
   Promise.resolve(promise).then(value=>finish(resolve,value),error=>finish(reject,error));
  });
  console.log('HOME native timing:',JSON.stringify({phase:'preparing',at:clock()}));
  const tasks=members.map(async c=>{
   let step='prepare';
   try{
    current(c);const prep=await timed(send(c,'prepare',{videoId,epoch,position}));current(c);
    if(prep?.ok!==true||prep.ready!==true)throw Error('not acknowledged');
    step='volume';if(volumeById[c.id]!==undefined){const volume=await send(c,'volume',{volume:normalizeHomeVolume(volumeById[c.id])});current(c);if(volume?.ok!==true)throw Error('not acknowledged');}
    step='startAt';const time=await anchor();current(c);
    const result=await send(c,'startAt',{epoch,at:time.at,position,...songGain(time.gainDb),startHomeNs:String(time.startNs+BigInt(Math.round((fixedDelayMsById[c.id]||0)*1e6)))});current(c);
    if(result?.ok!==true)throw Error('not acknowledged');
    onMember({id:c.id,ok:true});return {id:c.id,...time};
   }catch(error){
    if(!signal?.aborted&&stillCurrent(c)){
     const failure={id:c.id,error:`${step}: ${error.message}`};failed.push(failure);onMember({id:c.id,ok:false,error:failure.error});
    }else onMember({id:c.id,ok:false,cancelled:true});
    throw error;
   }
  });
  const settled=Promise.allSettled(tasks);
  let cancel;
  const cancelled=new Promise((_,reject)=>{cancel=()=>reject(new GroupStartError('Playback changed'));
   if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});});
  try{
   const first=await Promise.race([Promise.any(tasks),cancelled]);
   return {phase:'PLAYING',videoId,epoch,clients:members.map(c=>c.id),started:[first.id],failed:[],gainDb:first.gainDb,
    startNs:String(first.startNs),at:first.at,position,fixedDelayMsById:{...fixedDelayMsById},settled};
  }catch(error){
   if(signal?.aborted||!stillCurrent())throw new GroupStartError('Playback changed');
   throw new GroupStartError('Native group start failed',{failed});
  }finally{signal?.removeEventListener('abort',cancel);}
 }
 // Brings one speaker into a playback that is already running. It gets the
 // same start time, so its renderer joins in step.
 async function join({client,session,volume,delayMs=0,stillCurrent=()=>true}){
  const must=async(action,args)=>{if(!stillCurrent())throw new GroupStartError('Playback changed');const r=await send(client,action,args);if(r?.ok!==true)throw new GroupStartError(`${action} not acknowledged`);return r;};
  try{
   await must('prepare',{videoId:session.videoId,epoch:session.epoch,position:session.position});
   await must('volume',{volume:normalizeHomeVolume(volume)});
   await must('startAt',{epoch:session.epoch,at:session.at,position:session.position,...songGain(session.gainDb),startHomeNs:String(BigInt(session.startNs)+BigInt(Math.round(delayMs*1e6)))});
   // A pause or a new song may have arrived while the start was on its way.
   if(!stillCurrent())throw new GroupStartError('Playback changed');
  }catch(e){await stopAll([client]);throw e;}
 }
 // Moves one speaker's start while it plays: the same playback with its new delay.
 async function retime({client,session,delayMs}){
  const r=await send(client,'startAt',{epoch:session.epoch,at:session.at,position:session.position,...songGain(session.gainDb),startHomeNs:String(BigInt(session.startNs)+BigInt(Math.round(delayMs*1e6)))});
  if(r?.ok!==true)throw new GroupStartError('delay change not acknowledged');
 }
 return Object.freeze({start,join,retime});
}
