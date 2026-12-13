import test from 'node:test';
import assert from 'node:assert/strict';
import {keepQueue} from '../keep-queue.mjs';
import {pickSong} from '../pick-song.mjs';

// The real library player and queue, playing b of the phone's queue a,b,c.
async function setup(t){
 let library;
 try{library=await import('yt-cast-receiver');}catch{t.skip('pinned dependency is not installed');return null;}
 const {Player}=library,played=[];
 class Speakers extends pickSong(keepQueue(Player,{position:()=>0})){
  async doPlay(video){played.push(video.id);return true;}
  async doStop(){return true;}
  async doGetVolume(){return {level:50,muted:false};}
  async doGetPosition(){return 0;}
  async doGetDuration(){return 100;}
 }
 const player=new Speakers(),quiet={info(){},warn(){},error(){},debug(){}};
 player.setLogger(quiet);player.queue.setLogger(quiet);
 player.queue.setRequestHandler({reset(){},async getPreviousNextVideosAbortable(target,{videoIds}){
  const at=index=>videoIds[index]?{id:videoIds[index],context:{index}}:null;
  return {previous:at(target.context.index-1),next:at(target.context.index+1)};
 }});
 const phone=(name,videoIds,extra={})=>player.queue.updateByMessage({name,payload:{listId:'list',videoIds,...extra}},{name:'YouTube Music'});
 await phone('setPlaylist','a,b,c',{videoId:'b',currentIndex:'1'});
 await player.play(player.queue.current,0);
 played.length=0;
 return {player,played,phone};
}

test('a picked song from the queue is a jump in the queue',async t=>{
 const s=await setup(t);if(!s)return;
 await s.player.pick('a');
 await s.player.next();
 assert.deepEqual(s.played,['a','b']);
});

test('after a picked song outside the queue, the queue goes on',async t=>{
 const s=await setup(t);if(!s)return;
 await s.player.pick('x');
 await s.player.pick('y');
 await s.player.next();
 assert.deepEqual(s.played,['x','y','c']);
});

test('Previous after a picked song returns to the interrupted one',async t=>{
 const s=await setup(t);if(!s)return;
 await s.player.pick('x');
 await s.player.previous();
 assert.deepEqual(s.played,['x','b']);
});

test('a queue update from the phone keeps the picked song playing',async t=>{
 const s=await setup(t);if(!s)return;
 await s.player.pick('x');
 await s.phone('updatePlaylist','a,b,d');
 assert.equal(s.player.queue.current.id,'x');
 await s.player.next();
 assert.deepEqual(s.played,['x','d']);
});
