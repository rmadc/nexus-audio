import test from 'node:test';
import assert from 'node:assert/strict';
import {pendingSong} from '../player-state.mjs';

test('a queue change before play reports zero instead of the previous position',()=>{
 assert.deepEqual(pendingSong({id:'next'}, {id:'old',position:43}, 'old'),{id:'next',position:0});
});

test('a requested seek is retained for the new track',()=>{
 assert.deepEqual(pendingSong({id:'next'}, {id:'next',position:53}, 'old'),{id:'next',position:53});
 assert.equal(pendingSong({id:'next'}, {id:'next',position:53}, 'next'),null);
 assert.equal(pendingSong(null,null,'old'),null);
});
