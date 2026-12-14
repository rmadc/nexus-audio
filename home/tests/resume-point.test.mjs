import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createResumePoint} from '../resume-point.mjs';

function restart(save,later=1000){
  const dir=mkdtempSync(join(tmpdir(),'resume-')),file=join(dir,'resume-point.json');
  createResumePoint(file,{now:()=>0}).save(...save);
  const point=createResumePoint(file,{now:()=>later});
  const again=createResumePoint(file,{now:()=>later});
  rmSync(dir,{recursive:true});
  return {point,again};
}

test('the first play of the same song from 0 resumes, only once',()=>{
  const {point,again}=restart(['a',56]);
  assert.equal(point.claim('a',0),56);
  assert.equal(point.claim('a',0),0);
  assert.equal(again.claim('a',0),0);
});

test('another song, a chosen position or a late play is left alone',()=>{
  const other=restart(['a',56]).point;
  assert.equal(other.claim('b',0),0);
  assert.equal(other.claim('a',0),0);
  assert.equal(restart(['a',56]).point.claim('a',30),30);
  assert.equal(restart(['a',56],300000).point.claim('a',0),0);
});

test('the saved queue is handed out once, and not when it is old',()=>{
  const {point,again}=restart(['a',56,{playing:true}]);
  assert.equal(point.found,'saved 1 s ago');
  assert.equal(again.found,'no file');
  assert.equal(point.take().playing,true);
  assert.equal(point.take(),null);
  assert.equal(restart(['a',56],300000).point.take(),null);
});
