import test from 'node:test';
import assert from 'node:assert/strict';
import {speakerLevel,scaleFromOffset} from '../volume.mjs';

test('a speaker plays its percentage of the phone volume',()=>{
 assert.equal(speakerLevel(100,28),28);
 assert.equal(speakerLevel(23,28),6);
 assert.equal(speakerLevel(0,200),0);
 assert.equal(speakerLevel(80,150),100);
});

test('an old offset keeps its level at a phone volume of 100',()=>{
 assert.equal(scaleFromOffset(-72),28);
 assert.equal(scaleFromOffset(20),120);
 assert.equal(scaleFromOffset(undefined),100);
});
