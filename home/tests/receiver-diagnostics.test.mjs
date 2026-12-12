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

test('bounds log volume during a session storm',async()=>{
 let now=0;const lines=[];
 class Session { client={name:'YouTube'}; async begin(){} async end(){} }
 traceSessionLifecycle(Session,line=>lines.push(line),()=>now);
 const session=new Session();for(let i=0;i<30;i++)await session.begin();
 assert.equal(lines.length,20);
 now=1000;await session.begin();
 assert.match(lines[20],/suppressed 40 lines/);
 assert.equal(lines.length,23);
});

test('records slow state sends without logging message payloads',async()=>{
 let time=0,resolveSend;const lines=[];
 class Session { async begin(){} async end(){} sendMessage(){return new Promise(resolve=>{resolveSend=resolve;});} }
 traceSessionLifecycle(Session,line=>lines.push(line),()=>time);
 const pending=new Session().sendMessage({name:'nowPlaying',payload:{secret:'private'}});
 time=1200;resolveSend(true);assert.equal(await pending,true);
 assert.match(lines[0],/receiver-state-send nowPlaying elapsedMs=1200 sent=true/);
 assert.doesNotMatch(lines[0],/private/);
});
