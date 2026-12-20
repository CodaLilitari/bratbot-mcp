import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,unlinkSync,rmdirSync,existsSync} from 'node:fs';
import {controlWindow} from './control-window.mjs';

test('one device across windows, retries cannot replay a spent reservation',async t=>{
  const path=mkdtempSync(join(tmpdir(),'bratbot-reservation-'));
  const end=Date.now()+44000;
  t.after(()=>{
    for(const name of ['tap-'+end+'.used','tap-'+(end+1)+'.used','bratbot-turn.active']){
      const target=join(path,name);
      if(existsSync(target))unlinkSync(target);
    }
    rmdirSync(path);
  });
  const first=controlWindow(end,path);
  const duplicate=controlWindow(end,path);
  const other=controlWindow(end+1,path);
  assert.equal(first.status().available,true);
  await first.run(async()=>{
    assert.equal(other.status().busy,true);
    assert.equal(duplicate.status().spent,true);
    await assert.rejects(other.run(()=>assert.fail('overlap')),/unavailable/);
  });
  assert.equal(other.status().busy,false);
  await assert.rejects(duplicate.run(()=>assert.fail('replay')),/unavailable/);
  await assert.rejects(other.run(()=>{throw Error('unknown delivery');}),/unknown delivery/);
  assert.deepEqual(other.status(),{available:false,busy:false,spent:true});
  assert.equal(controlWindow(Date.now()-10,path).status().available,false);
  assert.equal(controlWindow(Date.now()+120000,path).status().available,false);
});
