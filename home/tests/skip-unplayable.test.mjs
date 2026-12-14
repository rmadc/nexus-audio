import test from 'node:test';
import assert from 'node:assert/strict';
import {createUnplayableSkipper} from '../skip-unplayable.mjs';

function setup(){
 const state={epoch:1,skips:0,waiting:[]};
 const skipper=createUnplayableSkipper({next:()=>{state.skips++;},epoch:()=>state.epoch,log:()=>{},
  timers:{setTimeout:fn=>state.waiting.push(fn)}});
 const run=()=>state.waiting.splice(0).forEach(fn=>fn());
 return {state,skipper,run};
}

test('skips a failed song, but at most twice in a row',()=>{
 const {state,skipper,run}=setup();
 for(let i=0;i<4;i++){skipper.failed();run();}
 assert.equal(state.skips,2);
});

test('a song that starts restores the allowance',()=>{
 const {state,skipper,run}=setup();
 for(let i=0;i<2;i++){skipper.failed();run();}
 skipper.started();
 skipper.failed();run();
 assert.equal(state.skips,3);
});

test('a newer command cancels the pending skip',()=>{
 const {state,skipper,run}=setup();
 skipper.failed();state.epoch++;run();
 assert.equal(state.skips,0);
});
