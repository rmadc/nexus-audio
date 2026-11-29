// M37: opt-in HOME Native Audio two-phase group transaction.
// This module is side-effect-free until a caller explicitly invokes its methods.
// HOME sends a {level,muted} volume envelope to the native adapter.
// Numeric HOME client volumes are percentages, not normalized gains.
export function normalizeHomeVolume(value){
 const raw=typeof value==='number'?{level:value,muted:false}:value;
 if(!raw||typeof raw.level!=='number'||!Number.isFinite(raw.level)||raw.level<0||raw.level>100||typeof raw.muted!=='boolean')throw new GroupStartError('Invalid HOME volume');
 return {level:raw.level,muted:raw.muted};
}
export class GroupStartError extends Error {constructor(message,details={}){super(message);this.name='GroupStartError';this.details=details;}}
const distinct=clients=>Array.isArray(clients)&&clients.length>0&&clients.every(c=>typeof c?.id==='string'&&c.id.length>0)&&new Set(clients.map(c=>c.id)).size===clients.length;
export function createNativeGroup({backends,clock=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),startLeadMs=500,prepareTimeoutMs=120000,clockNs}={}){
 if(!backends?.dispatch||!backends?.resolve)throw new TypeError('Native backend router required');
 if(typeof clockNs!=='function')throw new TypeError('Clock reader required');
 if(!Number.isFinite(startLeadMs)||startLeadMs<0||!Number.isFinite(prepareTimeoutMs)||prepareTimeoutMs<=0)throw new TypeError('Invalid timing');
 let active=false;
 async function stopAll(clients){return Promise.allSettled(clients.map(c=>backends.dispatch(c,'stop',{})));}
 async function start({clients,videoId,epoch,position=0,volumeById={},fixedDelayMsById={}}){
  if(active)throw new GroupStartError('A group transaction is already in flight');
  if(!distinct(clients))throw new GroupStartError('Group requires unique registered client IDs');
  if(typeof videoId!=='string'||!/^[\w-]{11}$/.test(videoId)||!Number.isSafeInteger(epoch))throw new GroupStartError('Invalid playback identity');
  if(!Number.isFinite(position)||position<0)throw new GroupStartError('Invalid start position');
  active=true;
  const members=[...clients];const state={phase:'VALIDATING',videoId,epoch,clients:members.map(c=>c.id)};
  try{
   // One speaker that fails does not stop the others: it is left out and told
   // to stop. A speaker out of reach must not delay them, so nothing waits.
   const failed=[];
   const drop=(c,step,error)=>{failed.push({id:c.id,error:`${step}: ${error}`});void stopAll([c]);};
   const settle=(group,step,results,ok)=>{
     const kept=[];
     for(let i=0;i<group.length;i++){const r=results[i];
       if(r.status==='fulfilled'&&ok(r.value))kept.push(group[i]);
       else drop(group[i],step,String(r.reason?.message||'not acknowledged'));}
     if(!kept.length)throw new GroupStartError(`Native ${step} failed`,{failed});
     return kept;
   };
   const checks=await Promise.allSettled(members.map(async c=>{const cap=await backends.resolve(c,{refresh:true});if(cap.family!=='native-audio')throw new GroupStartError(`${c.id} is not Native Audio`);for(const op of ['prepare','startAt','stop','volume'])if(cap.commands?.[op]!==true)throw new GroupStartError(`${c.id} lacks ${op}`);return true;}));
   // A speaker of the wrong kind is a setup error and fails the group.
   const wrong=checks.find(r=>r.reason instanceof GroupStartError);if(wrong)throw wrong.reason;
   const reachable=settle(members,'capability check',checks,v=>v===true);
   state.phase='PREPARING'; console.log('HOME native timing:',JSON.stringify({phase:'preparing',at:clock()}));
   // Parallel preparation is required: a slow Wi-Fi receiver must not cause a staggered start.
   const pending=reachable.map(c=>backends.dispatch(c,'prepare',{videoId,epoch,position}));
   const outcomes=await Promise.allSettled(pending.map(p=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('prepare timeout')),prepareTimeoutMs);Promise.resolve(p).then(v=>{clearTimeout(timer);resolve(v)},e=>{clearTimeout(timer);reject(e)});})));
   let playing=settle(reachable,'prepare',outcomes,v=>v?.ok===true&&v.ready===true);
   state.phase='READY'; console.log('HOME native timing:',JSON.stringify({phase:'ready',at:clock()}));
   const volumes=await Promise.allSettled(playing.map(async c=>volumeById[c.id]===undefined?{ok:true}:backends.dispatch(c,'volume',{volume:normalizeHomeVolume(volumeById[c.id])})));
   playing=settle(playing,'volume',volumes,v=>v?.ok===true);
   // The start is a time on the clock server, the same for every speaker, plus
   // that speaker's own delay. One that gets it late joins in step.
   const startNs=(await clockNs())+BigInt(Math.round(startLeadMs*1e6));
   state.startNs=String(startNs);state.position=position;
   const at=clock()+startLeadMs;
   state.phase='COMMITTING';state.at=at; console.log('HOME native timing:',JSON.stringify({phase:'committing',at:clock(),scheduledAt:at}));
   const commits=await Promise.allSettled(playing.map(c=>backends.dispatch(c,'startAt',{epoch,at,position,startHomeNs:String(startNs+BigInt(Math.round((fixedDelayMsById[c.id]||0)*1e6)))})));
   playing=settle(playing,'startAt',commits,v=>v?.ok===true);
   state.started=playing.map(c=>c.id);state.failed=failed;
   state.phase='PLAYING';return {...state,fixedDelayMsById:{...fixedDelayMsById}};
  }catch(e){state.phase='ROLLBACK';const stopResults=await stopAll(members);throw new GroupStartError(e.message,{...(e.details||{}),rollback:stopResults.map((r,i)=>({id:members[i].id,ok:r.status==='fulfilled'&&r.value?.ok===true}))});}
  finally{active=false;}
 }
 // Brings one speaker into a playback that is already running. It gets the
 // same start time, so its renderer joins in step.
 async function join({client,session,volume,delayMs=0,stillCurrent=()=>true}){
  const must=async(action,args)=>{if(!stillCurrent())throw new GroupStartError('Playback changed');const r=await backends.dispatch(client,action,args);if(r?.ok!==true)throw new GroupStartError(`${action} not acknowledged`);return r;};
  try{
   await backends.resolve(client,{refresh:true});
   await must('prepare',{videoId:session.videoId,epoch:session.epoch,position:session.position});
   await must('volume',{volume:normalizeHomeVolume(volume)});
   await must('startAt',{epoch:session.epoch,at:session.at,position:session.position,startHomeNs:String(BigInt(session.startNs)+BigInt(Math.round(delayMs*1e6)))});
   // A pause or a new song may have arrived while the start was on its way.
   if(!stillCurrent())throw new GroupStartError('Playback changed');
  }catch(e){await stopAll([client]);throw e;}
 }
 // Moves one speaker's start while it plays: the same playback with its new delay.
 async function retime({client,session,delayMs}){
  const r=await backends.dispatch(client,'startAt',{epoch:session.epoch,at:session.at,position:session.position,startHomeNs:String(BigInt(session.startNs)+BigInt(Math.round(delayMs*1e6)))});
  if(r?.ok!==true)throw new GroupStartError('delay change not acknowledged');
 }
 return Object.freeze({start,join,retime,stop:async clients=>{if(!distinct(clients))throw new GroupStartError('Invalid stop group');return stopAll(clients);}});
}
