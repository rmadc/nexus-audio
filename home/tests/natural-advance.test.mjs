import test from 'node:test';
import assert from 'node:assert/strict';
import {createNaturalAdvance} from '../playback.mjs';

const rig=(over={})=>{
  const player={status:'playing',queue:{isUpdating:false},calls:0,async next(){this.calls++;return true;},...over};
  return {player,advance:createNaturalAdvance({epoch:()=>7,player,playing:'playing'})};
};
test('moves to the next song once for the same song and epoch',async()=>{
  const {player,advance}=rig();
  assert.equal(await advance('abcdefghijk','media-ended'),true);
  assert.equal(await advance('abcdefghijk','media-ended'),false);
  assert.equal(player.calls,1);
});
test('does nothing when the player is not playing',async()=>{
  const {player,advance}=rig({status:'paused'});
  assert.equal(await advance('abcdefghijk','media-ended'),false);
  assert.equal(player.calls,0);
});
test('waits while the queue updates, then moves on',async()=>{
  const {player,advance}=rig();
  player.queue.isUpdating=true;
  assert.equal(await advance('abcdefghijk','media-ended'),false);
  player.queue.isUpdating=false;
  await new Promise(done=>setTimeout(done,400));
  assert.equal(player.calls,1);
});
