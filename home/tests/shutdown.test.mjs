import test from 'node:test';
import assert from 'node:assert/strict';
import {createShutdown} from '../receiver.mjs';

function setup(stopSpeakers,waitMs){
  const calls=[];
  const shutdown=createShutdown({stopTimers:()=>calls.push('timers'),stopSpeakers:()=>{calls.push('speakers');return stopSpeakers();},
    closeServer:()=>calls.push('server'),exit:code=>calls.push(`exit ${code}`),waitMs});
  return {calls,shutdown};
}

test('stops the speakers before it exits, and only once',async()=>{
  const {calls,shutdown}=setup(async()=>{});
  await Promise.all([shutdown(),shutdown()]);
  assert.deepEqual(calls,['timers','speakers','server','exit 0']);
});

test('exits when a speaker does not answer or the stop fails',async()=>{
  for(const stop of [()=>new Promise(()=>{}),()=>Promise.reject(new Error('gone'))]){
    const {calls,shutdown}=setup(stop,10);
    await shutdown();
    assert.equal(calls.at(-1),'exit 0');
  }
});
