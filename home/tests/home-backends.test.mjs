import test from 'node:test';
import assert from 'node:assert/strict';
import {createHomeBackends} from '../home-backends.mjs';

test('a failed capability request retains its underlying cause',async()=>{
 const network=Object.assign(new Error('connection refused'),{code:'ECONNREFUSED'});
 const backend=createHomeBackends({send:()=>{},fetchCapabilities:async()=>{throw network;}});
 await assert.rejects(backend.resolve({id:'THINKPAD'}),error=>{
  assert.match(error.message,/THINKPAD.*connection refused/);
  assert.equal(error.cause,network);
  assert.equal(error.cause.code,'ECONNREFUSED');
  return true;
 });
});
