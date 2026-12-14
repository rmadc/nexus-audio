import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {keepReceiverRunning} from '../receiver-restart.mjs';

function fakeTimers(){
 const pending=[];
 return {pending,setTimeout(fn,ms){const t={fn,ms};pending.push(t);return t;},clearTimeout(t){const i=pending.indexOf(t);if(i>=0)pending.splice(i,1);},
  async fire(){const t=pending.shift();t.fn();await new Promise(r=>setImmediate(r));return t.ms;}};
}
function fakeReceiver(failures){
 const r=new EventEmitter();r.starts=0;
 r.start=async()=>{r.starts++;if(failures-->0)throw Error('(YouTube) Failed to establish session');};
 return r;
}

test('a terminated receiver is started again',async()=>{
 const timers=fakeTimers(),receiver=fakeReceiver(0),log=[];
 const keeper=keepReceiverRunning({receiver,log:t=>log.push(t),onError:()=>{},timers});
 assert.equal(await keeper.start(),true);
 receiver.emit('terminate',Error('(YouTube) Failed to establish session'));
 assert.equal(timers.pending.length,1);
 assert.equal(await timers.fire(),5000);
 assert.equal(receiver.starts,2);
 assert.match(log.at(-1),/running/);
});

test('failed restarts wait longer each time, up to the limit, and reset after success',async()=>{
 const timers=fakeTimers(),receiver=fakeReceiver(4),errors=[];
 const keeper=keepReceiverRunning({receiver,log:()=>{},onError:e=>errors.push(e.message),timers,maxWaitMs:20000});
 assert.equal(await keeper.start(),false);
 const waits=[];
 while(timers.pending.length)waits.push(await timers.fire());
 assert.deepEqual(waits,[5000,10000,20000,20000]);
 assert.equal(receiver.starts,5);
 assert.equal(errors.length,4);
 receiver.emit('terminate',Error('again'));
 assert.equal(await timers.fire(),5000);
});

test('a second terminate does not start a second timer, and stop cancels it',async()=>{
 const timers=fakeTimers(),receiver=fakeReceiver(0);
 const keeper=keepReceiverRunning({receiver,log:()=>{},onError:()=>{},timers});
 receiver.emit('terminate',Error('x'));receiver.emit('terminate',Error('x'));
 assert.equal(timers.pending.length,1);
 keeper.stop();
 assert.equal(timers.pending.length,0);
 receiver.emit('terminate',Error('x'));
 assert.equal(timers.pending.length,0);
});

test('network recovery wakes a backed-off retry without resetting the TV identity',async()=>{
 const timers=fakeTimers(),receiver=fakeReceiver(0),log=[];let online=false;
 const keeper=keepReceiverRunning({receiver,log:t=>log.push(t),onError:()=>{},timers,firstWaitMs:60000,
  networkProbe:async()=>{if(!online)throw Error('offline');}});
 await keeper.start();receiver.emit('terminate',Error('offline'));
 const fireProbe=async()=>{const i=timers.pending.findIndex(t=>t.ms===5000);assert.notEqual(i,-1);const [task]=timers.pending.splice(i,1);task.fn();await new Promise(r=>setImmediate(r));};
 await fireProbe();assert.equal(receiver.starts,1);
 online=true;await fireProbe();assert.equal(receiver.starts,2);
 assert.ok(log.some(line=>line.includes('Network returned')));
 assert.equal(timers.pending.length,0);
});

test('a reachable network does not bypass backoff for unrelated receiver errors',async()=>{
 const timers=fakeTimers(),receiver=fakeReceiver(0);
 const keeper=keepReceiverRunning({receiver,log:()=>{},onError:()=>{},timers,firstWaitMs:60000,networkProbe:async()=>{}});
 await keeper.start();receiver.emit('terminate',Error('unrelated'));
 const i=timers.pending.findIndex(t=>t.ms===5000);const [probe]=timers.pending.splice(i,1);probe.fn();await new Promise(r=>setImmediate(r));
 assert.equal(receiver.starts,1);keeper.stop();assert.equal(timers.pending.length,0);
});
