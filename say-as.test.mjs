import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {respell,spellings} from './say-as.mjs';

test('a spelling replaces whole words once and leaves everything else alone',()=>{
  const names=new Map([['siobhan','Shivawn'],['shivawn','Wrong'],['zoë','Zoey']]);
  assert.equal(respell("Siobhan's kettle is on, SIOBHAN. Zoë, too!",names),"Shivawn's kettle is on, Shivawn. Zoey, too!");
  assert.equal(respell('Siobhanne and 42 cats.',names),'Siobhanne and 42 cats.');
  assert.equal(respell('Nothing to change.',new Map()),'Nothing to change.');
});

test('the owner can add, list and remove a spelling, and a damaged file is ignored',async t=>{
  const LOCALAPPDATA=await mkdtemp(join(tmpdir(),'bratbot-names-'));
  t.after(()=>rm(LOCALAPPDATA,{recursive:true,force:true}));
  const file=join(LOCALAPPDATA,'BratbotMCP','say-as.json');
  const tool=fileURLToPath(new URL('./say-as.mjs',import.meta.url));
  const run=async(...args)=>(await promisify(execFile)(process.execPath,[tool,...args],
    {env:{...process.env,LOCALAPPDATA},timeout:15000,windowsHide:true})).stdout.trim();
  assert.equal(await run(),'No spellings yet.');
  assert.equal(await run('set','Siobhan','Shivawn'),'siobhan is spoken as Shivawn');
  assert.deepEqual([...spellings(file)],[['siobhan','Shivawn']]);
  for(const args of [['set','Siobhan'],['set','two words','x'],['set','a','<b>'],['set','a','b','c'],['remove'],['list','a'],['other']])
    await assert.rejects(run(...args),{code:2},args.join(' '));
  assert.equal(await run('remove','SIOBHAN'),'No spellings yet.');
  for(const text of ['{','null','[]','{"a b":"c","d":7,"e":"<f>"}']){
    await writeFile(file,text);
    assert.equal(spellings(file).size,0);
  }
});
