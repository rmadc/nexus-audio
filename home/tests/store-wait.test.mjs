import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForStore} from '../store-wait.mjs';

// A clock that only moves when the code waits.
function rig({has,wanted=()=>true}){
 let time=0,asked=0;
 return {
  result:waitForStore({has:async()=>has(++asked),wanted,limitMs:10000,everyMs:2000,now:()=>time,sleep:async ms=>{time+=ms;}}),
  asked:()=>asked,
 };
}

test('the speakers wait until the store has the song',async()=>{
 const r=rig({has:n=>n===3});
 assert.equal(await r.result,'stored');
 assert.equal(r.asked(),3);
});

test('a store that does not answer holds nobody back',async()=>{
 const r=rig({has:()=>{throw Error('offline');}});
 assert.equal(await r.result,'unreachable');
 assert.equal(r.asked(),1);
});

test('the wait for the store has a limit',async()=>{
 const r=rig({has:()=>false});
 assert.equal(await r.result,'late');
 assert.equal(r.asked(),6);
});

test('a song that is no longer wanted is dropped',async()=>{
 let wanted=true;
 const r=rig({has:n=>{if(n===2)wanted=false;return n===2;},wanted:()=>wanted});
 assert.equal(await r.result,'stale');
});
