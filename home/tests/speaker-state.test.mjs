import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpeakerState} from '../speaker-state.mjs';

test('an unknown speaker is taken to be there',()=>{
  assert.equal(createSpeakerState().reachable('INTEL'),true);
});

test('a status poll clears what a missed command left behind',()=>{
  const state=createSpeakerState();state.answered('TAPEPI',false);
  assert.equal(state.reachable('TAPEPI'),false);
  assert.equal(state.polled('TAPEPI',{adapter:{phase:'IDLE'}}),false);
  assert.equal(state.reachable('TAPEPI'),true);
});

test('a speaker is back only after a failed poll',()=>{
  const state=createSpeakerState();
  state.polled('TAPEPI',null);
  assert.equal(state.reachable('TAPEPI'),false);
  assert.equal(state.polled('TAPEPI',{}),true);
  assert.equal(state.polled('TAPEPI',{}),false);
});

test('playing means the adapter plays this very playback',()=>{
  const state=createSpeakerState();state.polled('INTEL',{adapter:{phase:'PLAYING',epoch:7}});
  assert.equal(state.playing('INTEL',7),true);
  assert.equal(state.playing('INTEL',8),false);
  state.polled('INTEL',null);
  assert.equal(state.playing('INTEL',7),false);
});
