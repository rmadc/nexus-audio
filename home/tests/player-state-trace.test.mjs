import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {tracePlayerState} from '../player-state-trace.mjs';

test('traces bounded track state without sender data',()=>{
 let time=0;const lines=[],player=new EventEmitter();
 const trace=tracePlayerState(player,{log:line=>lines.push(line),now:()=>time,windowMs:100,maxEvents:2});
 const state={current:{queue:{current:{id:'abcdefghijk',context:{index:4}}},position:3,status:'playing',private:'secret'}};
 player.emit('state',state);assert.equal(lines.length,0);
 trace.begin();player.emit('state',state);player.emit('state',state);player.emit('state',state);
 assert.equal(lines.length,2);assert.match(lines[0],/abcdefghijk/);assert.doesNotMatch(lines[0],/secret/);
 time=101;player.emit('state',state);assert.equal(lines.length,2);
 trace.begin();player.emit('state',state);assert.equal(lines.length,3);
});
