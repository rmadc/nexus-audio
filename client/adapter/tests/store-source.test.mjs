import test from 'node:test';
import assert from 'node:assert/strict';
import {Adapter} from '../home-v2-adapter.mjs';
test('store lookup chooses a hit and falls back on missing or unreachable',async()=>{
 const original=globalThis.fetch;
 const adapter=new Adapter({storeUrl:'http://store:32130'});
 try{
  globalThis.fetch=async (url,options)=>{assert.equal(options.method,'HEAD');assert.equal(url,'http://store:32130/songs/abcdefghijk/audio');return {ok:true};};
  assert.equal(await adapter.sourceFor('abcdefghijk'),'store:http://store:32130/songs/abcdefghijk/audio');
  const secure=new Adapter({storeUrl:'https://store:32130'});
  globalThis.fetch=async()=>({ok:true});assert.equal(await secure.sourceFor('abcdefghijk'),'https://store:32130/songs/abcdefghijk/audio');
  globalThis.fetch=async()=>({ok:false});assert.equal(await adapter.sourceFor('abcdefghijk'),'abcdefghijk');
  globalThis.fetch=async()=>{throw Error('offline');};assert.equal(await adapter.sourceFor('abcdefghijk'),'abcdefghijk');
 }finally{globalThis.fetch=original;}
});
