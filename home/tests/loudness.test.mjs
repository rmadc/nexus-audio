import test from 'node:test';
import assert from 'node:assert/strict';
import {createSongGains,gainFor} from '../speakers.mjs';
test('the gain undoes the loudness, within 12 dB',()=>{
 assert.equal(gainFor(-7.65),7.65);assert.equal(gainFor(3),-3);assert.equal(gainFor(-30),12);assert.equal(gainFor(20),-12);
 assert.equal(gainFor(0),0);assert.equal(gainFor(null),null);
});
test('asks the store once per song, and again only after no answer',async()=>{
 const asked=[];let ok=false;
 const gain=createSongGains({storeUrl:'http://store',request:async url=>{asked.push(url.pathname);return {ok,json:async()=>({loudnessDb:2})};}});
 assert.equal(await gain('abcdefghijk'),null);
 ok=true;assert.equal(await gain('abcdefghijk'),-2);assert.equal(await gain('abcdefghijk'),-2);
 assert.deepEqual(asked,['/songs/abcdefghijk/loudness','/songs/abcdefghijk/loudness']);
 assert.equal(await createSongGains({storeUrl:undefined})('abcdefghijk'),null);
});
