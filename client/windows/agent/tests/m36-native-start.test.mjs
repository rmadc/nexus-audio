import test from 'node:test';
import assert from 'node:assert/strict';
import {mapNativeStart} from '../native-start-bridge.mjs';
const input={atMs:5000,nowMs:3000,readyHomeNs:100000000000n,readyAgeMs:100};
test('converts schedule to HOME nanoseconds',()=>assert.equal(mapNativeStart(input).homeNs,'102100000000'));
test('rejects stale clock',()=>assert.throws(()=>mapNativeStart({...input,readyAgeMs:1100}),/Stale/));
test('rejects short lead',()=>assert.throws(()=>mapNativeStart({...input,atMs:3100}),/lead/));
test('rejects distant schedule',()=>assert.throws(()=>mapNativeStart({...input,atMs:100000}),/Unreasonable/));
test('rejects invalid epoch',()=>assert.throws(()=>mapNativeStart({...input,readyHomeNs:0n}),/nanoseconds/));
