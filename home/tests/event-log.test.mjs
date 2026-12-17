import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {createEventLog} from '../event-log.mjs';
import {describeSpeaker,pingClockServer,startMonitor} from '../speakers.mjs';

test('a busy source does not push out a quiet one',()=>{
  const log=createEventLog({limit:2});
  log.add('CLOCK','quiet');for(let i=0;i<5;i++)log.add('INTEL',`i${i}`);
  assert.deepEqual(log.since(0).events.map(e=>e.text),['quiet','i3','i4']);
});

test('event log keeps the newest events and only records changes once',()=>{
  const log=createEventLog({limit:3});
  log.change('k','INTEL','idle');log.change('k','INTEL','idle');
  assert.equal(log.since(0).events.length,1);
  for(let i=0;i<4;i++)log.add('HOME',`e${i}`);
  const result=log.since(0);
  assert.deepEqual(result.events.map(e=>e.text),['idle','e1','e2','e3']);
  assert.equal(result.last,5);
  assert.deepEqual(log.since(4).events.map(e=>e.text),['e3']);
});

test('speaker description marks agent errors',()=>{
  assert.equal(describeSpeaker({adapter:{phase:'IDLE'},renderer:{alive:false}}).level,'info');
  const bad=describeSpeaker({adapter:{phase:'IDLE'},renderer:{error:'Renderer exited'}});
  assert.equal(bad.level,'error');assert.match(bad.text,/Renderer exited/);
});

test('monitor reports an unreachable speaker and its return',async()=>{
  const log=createEventLog();let up=false;
  const fetcher=async()=>{if(!up)throw Error('refused');return {ok:true,json:async()=>({adapter:{phase:'IDLE'},renderer:{alive:false}})};};
  const stop=startMonitor({log,clients:()=>[{id:'A',url:'http://a'}],clockAddress:null,intervalMs:5,fetcher});
  await new Promise(r=>setTimeout(r,30));up=true;await new Promise(r=>setTimeout(r,30));stop();
  assert.deepEqual(log.since(0).events.map(e=>e.text),['adapter unreachable: refused','adapter reachable','adapter IDLE, renderer not running']);
});

test('monitor hands every poll result to its caller',async()=>{
  let up=true;const polls=[];
  const fetcher=async()=>{if(!up)throw Error('refused');return {ok:true,json:async()=>({adapter:{phase:'IDLE'}})};};
  const stop=startMonitor({log:createEventLog(),clients:()=>[{id:'A',url:'http://a'}],clockAddress:null,intervalMs:5,fetcher,onPoll:(c,status)=>polls.push(status?.adapter.phase??null)});
  const wait=()=>new Promise(r=>setTimeout(r,30));
  await wait();up=false;await wait();up=true;await wait();stop();
  assert.deepEqual(polls.filter((x,i)=>x!==polls[i-1]),['IDLE',null,'IDLE']);
});

test('clock ping accepts an NCLK1 reply and times out without one',async()=>{
  const server=dgram.createSocket('udp4');
  server.on('message',(data,from)=>server.send(`${data} 1 2`,from.port,from.address));
  await new Promise(r=>server.bind(0,'127.0.0.1',r));
  const {port}=server.address();
  assert.ok(await pingClockServer('127.0.0.1',port)>=0);
  server.removeAllListeners('message');
  await assert.rejects(pingClockServer('127.0.0.1',port,100));
  server.close();
});
