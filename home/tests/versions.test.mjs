import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createVersions} from '../versions.mjs';

const build=(component,version)=>({component,version,commit:'abc1234',date:'2026-12-16'});

test('a part is outdated only against its own kind',()=>{
 const v=createVersions({latest:{'client-linux':10,clock:3}});
 v.report('TAPEPI',build('client-linux',9));v.report('clock',build('clock',3));
 assert.deepEqual(v.list(['TAPEPI','clock','BEDDY']).map(x=>x.outdated),[true,false,undefined]);
});

test('a speaker deployed after HOME raises the latest, and reports survive a restart',()=>{
 const dir=mkdtempSync(join(tmpdir(),'versions-')),file=join(dir,'versions.json');
 try{
  const first=createVersions({latest:{'client-linux':10},file});
  first.report('TAPEPI',build('client-linux',10));first.report('BEDDY',build('client-linux',12));
  first.report('BEDDY',{version:'junk'});
  const after=createVersions({latest:{'client-linux':10},file}).list(['TAPEPI','BEDDY']);
  assert.deepEqual(after.map(x=>[x.version,x.outdated]),[[10,true],[12,false]]);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
