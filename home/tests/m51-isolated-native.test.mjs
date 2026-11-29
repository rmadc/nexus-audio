import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeGroup} from '../home-native-group.mjs';
test('native group translates shared HOME epoch using per-client clock offsets',async()=>{
 const sent=[];const clients=[{id:'INTEL'},{id:'THINKPAD'}];
 const backends={resolve:async()=>({family:'native-audio',commands:{prepare:true,startAt:true,stop:true,volume:true}}),dispatch:async(c,action,args)=>{sent.push({id:c.id,action,args});return action==='prepare'?{ok:true,ready:true}:{ok:true}}};
 const clock=()=>1000;const group=createNativeGroup({backends,clock,calibrateClientClock:async c=>({offsetMs:c.id==='THINKPAD'?50:0})});
 const r=await group.start({clients,videoId:'DpNa6b61daw',epoch:5});assert.equal(r.at,3500);
 assert.deepEqual(sent.filter(x=>x.action==='startAt').map(x=>x.args.at),[3500,3550]);
});
