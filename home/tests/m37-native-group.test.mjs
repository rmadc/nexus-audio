import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeGroup,GroupStartError} from '../home-native-group.mjs';
const clients=[{id:'INTEL'},{id:'THINKPAD'}];
function rig(fail){const calls=[];const cap={family:'native-audio',commands:{prepare:true,startAt:true,stop:true,volume:true}};const backends={resolve:async()=>cap,dispatch:async(c,a,args)=>{calls.push({id:c.id,action:a,args});if(fail?.id===c.id&&fail.action===a)throw Error('network outage');return a==='prepare'?{ok:true,ready:true}:{ok:true}}};return {calls,backends};}
test('two-phase prepare first, one shared HOME epoch',async()=>{const r=rig();const group=createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends,clock:()=>1000,startLeadMs:2500});const result=await group.start({clients,videoId:'DpNa6b61daw',epoch:4});assert.equal(result.at,3500);assert.deepEqual(r.calls.filter(c=>c.action==='startAt').map(c=>c.args.at),[3500,3500]);assert.equal(r.calls.filter(c=>c.action==='prepare').length,2);assert.equal(r.calls.filter(c=>c.action==='stop').length,0)});
test('a speaker that fails to prepare is reported and the other starts',async()=>{const r=rig({id:'THINKPAD',action:'prepare'}),events=[];const result=await createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends}).start({clients,videoId:'DpNa6b61daw',epoch:5,onMember:e=>events.push(e)});await result.settled;assert.deepEqual(result.started,['INTEL']);assert.deepEqual(r.calls.filter(c=>c.action==='startAt').map(c=>c.id),['INTEL']);assert.ok(events.some(e=>e.id==='THINKPAD'&&!e.ok&&e.error.includes('prepare')))});
test('a failed start reports only that speaker',async()=>{const r=rig({id:'THINKPAD',action:'startAt'}),events=[];const result=await createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends}).start({clients,videoId:'DpNa6b61daw',epoch:5,onMember:e=>events.push(e)});await result.settled;assert.deepEqual(result.started,['INTEL']);assert.ok(events.some(e=>e.id==='THINKPAD'&&!e.ok&&e.error.includes('startAt')))});
test('every speaker gets the same clock time plus its own delay',async()=>{const r=rig();await createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends,startLeadMs:500}).start({clients,videoId:'DpNa6b61daw',epoch:5,fixedDelayMsById:{THINKPAD:10}});assert.deepEqual(r.calls.filter(c=>c.action==='startAt').map(c=>c.args.startHomeNs),['1500000000','1510000000'])});
test('zero lead schedules the shared start immediately, with configured speaker delay',async()=>{const r=rig();const result=await createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends,clock:()=>1000,startLeadMs:0}).start({clients,videoId:'DpNa6b61daw',epoch:5,fixedDelayMsById:{THINKPAD:10}});assert.equal(result.at,1000);assert.deepEqual(r.calls.filter(c=>c.action==='startAt').map(c=>c.args.startHomeNs),['1000000000','1010000000'])});
test('reject duplicate client registration',async()=>{const r=rig();await assert.rejects(createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends}).start({clients:[clients[0],clients[0]],videoId:'DpNa6b61daw',epoch:5}),/unique/)});
test('an incompatible member is rejected without holding back valid speakers',async()=>{const r=rig(),events=[];r.backends.resolve=async c=>c.id==='THINKPAD'?{family:'other',commands:{}}:{family:'native-audio',commands:{prepare:true,startAt:true,stop:true,volume:true}};const result=await createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends}).start({clients,videoId:'DpNa6b61daw',epoch:5,onMember:e=>events.push(e)});await result.settled;assert.ok(events.some(e=>e.id==='THINKPAD'&&!e.ok&&e.error.includes('not Native Audio')));assert.deepEqual(r.calls.filter(c=>c.action==='startAt').map(c=>c.id),['INTEL'])});

test('first ready speaker starts while another is still preparing',async()=>{
 const r=rig(),send=r.backends.dispatch,events=[];let finishSlow;
 r.backends.dispatch=async(c,a,args)=>{if(c.id==='THINKPAD'&&a==='prepare'){r.calls.push({id:c.id,action:a,args});return new Promise(resolve=>{finishSlow=resolve;});}return send(c,a,args);};
 const result=await createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends,startLeadMs:0}).start({clients,videoId:'DpNa6b61daw',epoch:5,onMember:e=>events.push(e)});
 assert.deepEqual(result.started,['INTEL']);assert.deepEqual(r.calls.filter(c=>c.action==='startAt').map(c=>c.id),['INTEL']);
 finishSlow({ok:true,ready:true});await result.settled;
 const starts=r.calls.filter(c=>c.action==='startAt');assert.deepEqual(starts.map(c=>c.id),['INTEL','THINKPAD']);
 assert.equal(starts[0].args.startHomeNs,starts[1].args.startHomeNs);assert.deepEqual(events.map(e=>e.id),['INTEL','THINKPAD']);
});

test('a newer command cancels a start before any speaker is ready',async()=>{
 const r=rig(),send=r.backends.dispatch,controller=new AbortController();let finish;
 r.backends.dispatch=async(c,a,args)=>a==='prepare'?new Promise(resolve=>{finish=resolve;}):send(c,a,args);
 const pending=createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends}).start({clients:[clients[0]],videoId:'DpNa6b61daw',epoch:5,signal:controller.signal});
 await new Promise(resolve=>setImmediate(resolve));controller.abort();await assert.rejects(pending,/Playback changed/);
 finish({ok:true,ready:true});await new Promise(resolve=>setImmediate(resolve));assert.equal(r.calls.filter(c=>c.action==='startAt').length,0);
});

test('a late speaker cannot start an obsolete song after the first speaker started',async()=>{
 const r=rig(),send=r.backends.dispatch,controller=new AbortController(),events=[];let finishSlow;
 r.backends.dispatch=async(c,a,args)=>c.id==='THINKPAD'&&a==='prepare'?new Promise(resolve=>{finishSlow=resolve;}):send(c,a,args);
 const result=await createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends,startLeadMs:0}).start({clients,videoId:'DpNa6b61daw',epoch:5,signal:controller.signal,onMember:e=>events.push(e)});
 assert.deepEqual(result.started,['INTEL']);controller.abort();finishSlow({ok:true,ready:true});await result.settled;
 assert.deepEqual(r.calls.filter(c=>c.action==='startAt').map(c=>c.id),['INTEL']);assert.deepEqual(events.map(e=>[e.id,e.cancelled===true]),[['INTEL',false],['THINKPAD',true]]);
});

test('all speakers failing is reported as a group failure',async()=>{
 const r=rig();r.backends.resolve=async()=>{throw Error('offline');};
 await assert.rejects(createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends}).start({clients,videoId:'DpNa6b61daw',epoch:5}),e=>e.details.failed.length===2);
});

test('a speaker that does not answer is left out and the other starts',async()=>{const r=rig();const resolve=r.backends.resolve;r.backends.resolve=async c=>{if(c.id==='INTEL')throw Error('timeout');return resolve(c);};const result=await createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends}).start({clients,videoId:'DpNa6b61daw',epoch:5});assert.deepEqual(result.started,['THINKPAD']);assert.deepEqual(r.calls.filter(c=>c.action==='prepare').map(c=>c.id),['THINKPAD'])});

test('a speaker joins a running playback with the same start, and is stopped if playback changed',async()=>{
 const r=rig();const group=createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends});
 const session={videoId:'DpNa6b61daw',epoch:5,position:30,at:1,startNs:'1500000000'};
 await group.join({client:{id:'THINKPAD'},session,volume:{level:50,muted:false},delayMs:10});
 const start=r.calls.find(c=>c.action==='startAt');assert.equal(start.args.startHomeNs,'1510000000');assert.equal(start.args.position,30);
 let checks=0;await assert.rejects(group.join({client:{id:'THINKPAD'},session,volume:50,stillCurrent:()=>++checks<4}),/Playback changed/);
 assert.equal(r.calls.at(-1).action,'stop');
});

test('a delay change moves only that speaker, from the original start',async()=>{
 const r=rig();const group=createNativeGroup({clockNs:async()=>1000000000n,backends:r.backends});
 await group.retime({client:{id:'THINKPAD'},session:{epoch:5,at:1,position:30,startNs:'1500000000'},delayMs:25});
 assert.deepEqual(r.calls.map(c=>[c.id,c.action,c.args.startHomeNs]),[['THINKPAD','startAt','1525000000']]);
});
