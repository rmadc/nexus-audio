import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_WINDOW,parseWindow,windowArgs} from '../audio-window.mjs';

test('a window is three whole numbers of minutes within limits',()=>{
 assert.deepEqual(parseWindow({behind:2,ahead:10,next:3,extra:1}),{behind:2,ahead:10,next:3});
 for(const bad of [null,{},{behind:0,ahead:5,next:1},{behind:1,ahead:61,next:1},{behind:1,ahead:5,next:1.5},{behind:'1',ahead:5,next:1}])
  assert.throws(()=>parseWindow(bad),/Invalid window/);
});

test('a preload holds less than the song that plays, and a start widens it',()=>{
 assert.deepEqual(windowArgs(DEFAULT_WINDOW,'prepare'),{window:{behindMs:60000,aheadMs:300000}});
 assert.deepEqual(windowArgs(DEFAULT_WINDOW,'preload'),{window:{behindMs:60000,aheadMs:60000}});
 assert.deepEqual(windowArgs(DEFAULT_WINDOW,'startAt'),{window:{aheadMs:300000}});
 assert.deepEqual(windowArgs(DEFAULT_WINDOW,'stop'),{});
});
