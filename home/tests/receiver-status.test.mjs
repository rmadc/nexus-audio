import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createReceiverStatus} from '../receiver-status.mjs';

function fixture(){
 const receiver=new EventEmitter(),pairing=new EventEmitter(),pending=[],events=[];
 pairing.starts=0;pairing.start=()=>{pairing.starts++;};
 let failures=0;
 receiver.start=async()=>{if(failures-->0)throw Error('receiver unavailable');};
 const timers={setTimeout(fn,ms){const task={fn,ms};pending.push(task);return task;},
  clearTimeout(task){const i=pending.indexOf(task);if(i>=0)pending.splice(i,1);}};
 const status=createReceiverStatus({receiver,pairing,timers,log:()=>{},emit:(type)=>events.push(type)});
 return {receiver,pairing,status,pending,events,fail(count){failures=count;},
  async retry(){const task=pending.shift();assert.ok(task);task.fn();await new Promise(r=>setImmediate(r));}};
}

test('pairing responses do not hide receiver failure, successful restart clears it',async()=>{
 const f=fixture();assert.equal(await f.status.start(),true);
 f.pairing.emit('response','123456789');
 f.receiver.emit('terminate',Error('receiver terminated'));
 assert.equal(f.status.code,null);
 f.pairing.emit('response','123456789');
 assert.equal(f.status.error,'receiver terminated');
 f.fail(1);await f.retry();
 assert.equal(f.status.error,'receiver unavailable');
 await f.retry();
 assert.equal(f.status.error,null);
 assert.ok(f.events.includes('receiver-ready'));
 assert.equal(f.pairing.starts,2);
});

test('receiver recovery does not clear a separate pairing failure',async()=>{
 const f=fixture();await f.status.start();
 f.pairing.emit('error',Error('pairing unavailable'));
 f.receiver.emit('terminate',Error('receiver terminated'));
 await f.retry();
 assert.equal(f.status.error,'pairing unavailable');
 f.pairing.emit('response','123456789');
 assert.equal(f.status.error,null);
});

test('initial receiver failure survives pairing response until a successful retry',async()=>{
 const f=fixture();f.fail(1);assert.equal(await f.status.start(),false);
 f.pairing.emit('response','123456789');
 assert.equal(f.status.error,'receiver unavailable');
 await f.retry();assert.equal(f.status.error,null);
});

test('termination during an in-flight start is not mistaken for recovery',async()=>{
 const f=fixture();let finish;
 f.receiver.start=()=>new Promise(resolve=>{finish=resolve;});
 const starting=f.status.start();
 f.receiver.emit('terminate',Error('receiver terminated'));
 finish();assert.equal(await starting,false);
 assert.equal(f.status.error,'receiver terminated');
 f.receiver.start=async()=>{};await f.retry();
 assert.equal(f.status.error,null);
});

test('successful restart reports sender state restored without a connect event',async()=>{
 const receiver=new EventEmitter(),pairing=new EventEmitter();let connected=0;
 receiver.connectedSenders=[];receiver.start=async()=>{receiver.connectedSenders=[{}];};pairing.start=()=>{};
 const status=createReceiverStatus({receiver,pairing,emit:()=>{},log:()=>{},onStarted:()=>{connected=receiver.connectedSenders.length;}});
 await status.start();assert.equal(connected,1);
});
