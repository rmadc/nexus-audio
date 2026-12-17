import test from 'node:test';
import assert from 'node:assert/strict';
import {speakerLevel} from '../speakers.mjs';

test('a speaker plays its factor of the phone volume',()=>{
 assert.equal(speakerLevel(100,28),28);
 assert.equal(speakerLevel(23,28),6);
 assert.equal(speakerLevel(0,100),0);
 assert.equal(speakerLevel(100,100),100);
 assert.equal(speakerLevel(17,100),17);
});

test('a bad phone volume never sends more than 100',()=>{
 assert.equal(speakerLevel(250,100),100);
 assert.equal(speakerLevel(undefined,100),0);
});
