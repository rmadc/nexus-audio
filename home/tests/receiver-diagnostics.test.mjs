import test from 'node:test';
import assert from 'node:assert/strict';
import {traceSessionLifecycle} from '../receiver-diagnostics.mjs';

test('reports overlapping session calls while preserving results and errors',async()=>{
 let finish;const pending=new Promise(resolve=>{finish=resolve;});const lines=[];
 class Session { client={name:'YouTube Music'}; async end(){await pending;return 7;} async begin(){throw Error('private data');} }
 traceSessionLifecycle(Session,line=>lines.push(line));
 const session=new Session(),end=session.end();
 await assert.rejects(session.begin(),/private data/);
 finish();assert.equal(await end,7);
 assert.match(lines[1],/begin #2 start activeBegin=0 activeEnd=1/);
 assert.match(lines[2],/begin #2 failed/);
 assert.ok(lines.every(line=>!line.includes('private data')));
});
