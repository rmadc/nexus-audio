import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rename,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {dataPaths} from '../home-paths.mjs';

const codeRoot=new URL('../',import.meta.url);

test('without HOME_DATA_DIR, data stays next to server.mjs',()=>{
 for(const unset of [undefined,'']){
  const p=dataPaths(codeRoot,unset);
  assert.equal(p.stateDir.href,new URL('./.home-state/',codeRoot).href);
  assert.equal(p.configFile.href,new URL('./home-config.json',codeRoot).href);
  assert.equal(p.configTmpFile.href,new URL('./home-config.json.tmp',codeRoot).href);
 }
});

test('HOME_DATA_DIR moves pairing state, config and its temporary file',async()=>{
 // "#" and a space would break a path pasted into a URL without escaping.
 const dir=await mkdtemp(join(tmpdir(),'nexus # data-'));
 try{
  const p=dataPaths(codeRoot,dir);
  assert.equal(fileURLToPath(p.stateDir),join(dir,'.home-state',join('/')));
  assert.equal(fileURLToPath(p.configFile),join(dir,'home-config.json'));
  assert.equal(fileURLToPath(p.configTmpFile),join(dir,'home-config.json.tmp'));
  await mkdir(p.stateDir,{recursive:true});
  await writeFile(p.configTmpFile,'{}');await rename(p.configTmpFile,p.configFile);
  assert.equal(await readFile(join(dir,'home-config.json'),'utf8'),'{}');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('server.mjs takes every writable path from dataPaths',async()=>{
 const source=await readFile(new URL('server.mjs',codeRoot),'utf8');
 assert.match(source,/dataPaths\(root,\s*process\.env\.HOME_DATA_DIR\)/);
 assert.doesNotMatch(source,/\.home-state\/|new URL\('\.\/home-config\.json/);
});
