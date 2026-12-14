import test from 'node:test';
import assert from 'node:assert/strict';
import {keepQueue} from '../keep-queue.mjs';

// The real library player and queue, reset the way a receiver restart does it.
async function setup(t){
 let library;
 try{library=await import('yt-cast-receiver');}catch{t.skip('pinned dependency is not installed');return null;}
 const {Player}=library,played=[];
 class Speakers extends keepQueue(Player,{position:()=>42}){
  async doPlay(video,position){played.push([video.id,position]);return true;}
  async doPause(){return true;}
  async doResume(){return true;}
  async doStop(){return true;}
  async doGetVolume(){return {level:50,muted:false};}
  async doGetPosition(){return 0;}
  async doGetDuration(){return 100;}
 }
 const player=new Speakers(),quiet={info(){},warn(){},error(){},debug(){}};
 player.setLogger(quiet);player.queue.setLogger(quiet);
 // Like HOME's handler: neighbours come from the queue's own ids.
 player.queue.setRequestHandler({reset(){},async getPreviousNextVideosAbortable(target,{videoIds}){
  const at=index=>videoIds[index]?{id:videoIds[index],context:{index}}:null;
  return {previous:at(target.context.index-1),next:at(target.context.index+1)};
 }});
 await player.queue.updateByMessage({name:'setPlaylist',payload:{listId:'list',videoIds:'a,b,c',videoId:'b',currentIndex:'1'}},{name:'YouTube Music'});
 await player.play(player.queue.current,0);
 await player.reset();
 assert.equal(player.queue.current,null);
 played.length=0;
 return {player,played};
}

test('Play after a reset continues the kept song where it stopped',async t=>{
 const s=await setup(t);if(!s)return;
 assert.equal(await s.player.resume(),true);
 assert.deepEqual(s.played,[['b',42]]);
});

test('Next and Previous work after a reset',async t=>{
 const s=await setup(t);if(!s)return;
 await s.player.next();
 await s.player.previous();
 assert.deepEqual(s.played.map(([id])=>id),['c','b']);
});

test('a saved queue plays again in a new player, only if it was playing',async t=>{
 const s=await setup(t);if(!s)return;
 const saved=JSON.parse(JSON.stringify(s.player.kept));
 const other=(await setup(t)).player,paused=(await setup(t)).player;
 other.kept=paused.kept=undefined;
 assert.equal(await other.restart(saved,true),true);
 assert.equal(other.queue.current.id,'b');
 assert.equal(await paused.restart(saved,false),false);
 assert.equal(paused.queue.current,null);
});
