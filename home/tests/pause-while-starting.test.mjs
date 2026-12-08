import test from 'node:test';
import assert from 'node:assert/strict';
import {pauseWhileStarting} from '../pause-while-starting.mjs';

// The real library player, so the test follows its status rules.
async function setup(t){
 let library;
 try{library=await import('yt-cast-receiver');}catch{t.skip('pinned dependency is not installed');return null;}
 const {Player,PLAYER_STATUSES:statuses}=library;
 let starting=false,finishStart;
 class Speakers extends pauseWhileStarting(Player,{statuses,isStarting:()=>starting}){
  pauses=0;
  doPlay(){starting=true;return new Promise(resolve=>{finishStart=()=>{starting=false;resolve(true);};});}
  async doPause(){this.pauses++;starting=false;return true;}
  doResume(){return this.doPlay();}
  async doStop(){return true;}
  async doGetVolume(){return {level:50,muted:false};}
  async doGetPosition(){return 0;}
  async doGetDuration(){return 100;}
 }
 const player=new Speakers();
 player.setLogger({info(){},warn(){},error(){},debug(){}});
 const started=()=>new Promise(resolve=>setImmediate(resolve));
 return {player,statuses,started,finish:()=>finishStart()};
}

test('keeps a Pause sent while a song starts',async t=>{
 const s=await setup(t);if(!s)return;
 const play=s.player.play({id:'a'},0);await s.started();
 assert.equal(await s.player.pause(),true);
 s.finish();await play;
 assert.equal(s.player.pauses,1);
 assert.equal(s.player.status,s.statuses.PAUSED);
});

test('keeps a Pause sent while a resume starts',async t=>{
 const s=await setup(t);if(!s)return;
 const play=s.player.play({id:'a'},0);await s.started();s.finish();await play;
 await s.player.pause();
 const resume=s.player.resume();await s.started();
 assert.equal(await s.player.pause(),true);
 assert.equal(s.player.pauses,2);
 assert.equal(s.player.status,s.statuses.PAUSED);
 s.finish();await resume;
});

test('plays normally after an earlier interrupted start',async t=>{
 const s=await setup(t);if(!s)return;
 const first=s.player.play({id:'a'},0);await s.started();await s.player.pause();s.finish();await first;
 const second=s.player.play({id:'b'},0);await s.started();s.finish();await second;
 assert.equal(s.player.status,s.statuses.PLAYING);
});
