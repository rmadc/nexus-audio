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
export function createNativeGroup({backends,clock=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),startLeadMs=2500,prepareTimeoutMs=120000,calibrateClientClock=null}={}){
 if(!backends?.dispatch||!backends?.resolve)throw new TypeError('Native backend router required');
 if(!Number.isFinite(startLeadMs)||startLeadMs<1100||!Number.isFinite(prepareTimeoutMs)||prepareTimeoutMs<=0)throw new TypeError('Invalid timing');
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
   for(const c of members){const cap=await backends.resolve(c,{refresh:true});if(cap.family!=='native-audio')throw new GroupStartError(`${c.id} is not Native Audio`);for(const op of ['prepare','startAt','stop','volume'])if(cap.commands?.[op]!==true)throw new GroupStartError(`${c.id} lacks ${op}`);}
   state.phase='PREPARING'; console.log('HOME native timing:',JSON.stringify({phase:'preparing',at:clock()}));
   // Parallel preparation is required: a slow Wi-Fi receiver must not cause a staggered start.
   const pending=members.map(c=>backends.dispatch(c,'prepare',{videoId,epoch,position}));
   const outcomes=await Promise.allSettled(pending.map(p=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('prepare timeout')),prepareTimeoutMs);Promise.resolve(p).then(v=>{clearTimeout(timer);resolve(v)},e=>{clearTimeout(timer);reject(e)});})));
   const failed=outcomes.map((r,i)=>({r,id:members[i].id})).filter(x=>x.r.status==='rejected'||x.r.value?.ok!==true||x.r.value?.ready!==true);
   if(failed.length)throw new GroupStartError('Native PREPARE/READY failed',{failed:failed.map(x=>({id:x.id,error:String(x.r.reason?.message||'not ready')}))});
   state.phase='READY'; console.log('HOME native timing:',JSON.stringify({phase:'ready',at:clock()}));
   await Promise.all(members.filter(c=>volumeById[c.id]!==undefined).map(c=>backends.dispatch(c,'volume',{volume:normalizeHomeVolume(volumeById[c.id])})));
   // Absolute HOME command timestamp shared across clients; individual fixed acoustic delays
   // must not shift this group epoch. HOME applies those independently on the output side.
   // Calibrate after both clients are READY. The PLL remains governed by HOME's
   // monotonic clock; this only translates the absolute scheduling envelope.
   const mappings=calibrateClientClock ? await Promise.all(members.map(c=>calibrateClientClock(c))) : null;
   const at=clock()+startLeadMs;
   state.phase='COMMITTING';state.at=at; console.log('HOME native timing:',JSON.stringify({phase:'committing',at:clock(),scheduledAt:at}));
   const commits=await Promise.allSettled(members.map((c,i)=>backends.dispatch(c,'startAt',{epoch,at:at+(mappings?.[i]?.offsetMs||0),position})));
   const rejected=commits.map((r,i)=>({r,id:members[i].id})).filter(x=>x.r.status==='rejected'||x.r.value?.ok!==true);
   if(rejected.length)throw new GroupStartError('Native START commit failed',{failed:rejected.map(x=>({id:x.id,error:String(x.r.reason?.message||'not acknowledged')}))});
   state.phase='PLAYING';return {...state,fixedDelayMsById:{...fixedDelayMsById}};
  }catch(e){state.phase='ROLLBACK';const stopResults=await stopAll(members);throw new GroupStartError(e.message,{...(e.details||{}),rollback:stopResults.map((r,i)=>({id:members[i].id,ok:r.status==='fulfilled'&&r.value?.ok===true}))});}
  finally{active=false;}
 }
 return Object.freeze({start,stop:async clients=>{if(!distinct(clients))throw new GroupStartError('Invalid stop group');return stopAll(clients);}});
}
