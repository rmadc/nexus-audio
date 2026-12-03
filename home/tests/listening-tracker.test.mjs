import test from 'node:test';
import assert from 'node:assert/strict';
import {createListeningTracker} from '../listening-tracker.mjs';
test('counts once after 80% listened across pause and seek, not per speaker',()=>{
 let t=0;const done=[];const x=createListeningTracker({completed:e=>done.push(e),now:()=>t,id:()=> 'event'});
 const observe=(position,epoch=1,clientId='A',muted=false)=>x.observe({videoId:'abcdefghijk',epoch,clientId,position,duration:10,muted});
 x.start('abcdefghijk');observe(0);
 for(let i=1;i<=3;i++){t+=1000;observe(i);}x.break();t+=10000;observe(8,2);
 for(let i=1;i<=5;i++){t+=1000;observe(8+i,2);}
 assert.equal(done.length,1);assert.equal(done[0].eventId,'event');assert.equal(done[0].listenedSeconds,8);
 t+=1000;observe(14,2,'B');assert.equal(done.length,1);
});
test('ignores forward jumps, long gaps, mute and leader changes',()=>{
 let t=0;const done=[];const x=createListeningTracker({completed:e=>done.push(e),now:()=>t});x.start('abcdefghijk');
 const o=(position,opts={})=>x.observe({videoId:'abcdefghijk',epoch:1,clientId:'A',position,duration:10,...opts});
 o(0);t+=1000;o(9);t+=10000;o(10);t+=1000;o(11,{muted:true});t+=1000;o(12);t+=1000;o(13,{clientId:'B'});
 assert.equal(done.length,0);
});
