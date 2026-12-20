import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runtime} from './runtime.mjs';
import {videoAction,videoMessage,createVideoPad} from './x1-video.mjs';
import {preview} from './commands.mjs';

test('both X1 OMNI product records select the UI assets checked in build 148',()=>{
  const products=runtime('ecovacs-deebot/library/productIotMap.json');
  for(const [id,ui] of [['1b23du','t10_ww_n_omniwhite'],['1vxt52','t10_ww_n_omni']]){
    const product=products.find(row=>row.classid===id).product;
    assert.equal(product.name,'DEEBOT X1 OMNI');
    assert.equal(product.UILogicId,ui);
  }
});

test('all four buttons and drive stop agree with the Android controller',()=>{
  for (const [key,expected] of Object.entries({
    left:{act:'turnLeft',a:90}, right:{act:'turnRight',a:90},
    forward:{act:'forward',a:0}, backward:{act:'backward',a:0}, stop_drive:{act:'stop'}
  })) {
    const {name,ct,payload}=videoMessage(key);
    assert.equal(name,'move');
    assert.equal(ct,'m');
    assert.equal(payload.header.pri,2);
    assert.equal(payload.header.ver,'0.0.22');
    assert.match(payload.header.ts,/^\d+$/);
    assert.equal(payload.header.tzm,-new Date(Number(payload.header.ts)).getTimezoneOffset());
    const {bdTaskID,...params}=payload.body.data;
    assert.equal(bdTaskID.slice(0,-3),payload.header.ts);
    assert.match(bdTaskID.slice(-3),/^[1-9]\d\d$/);
    assert.deepEqual(params,expected);
    assert.deepEqual(preview({action:key}).dispatch,{name,body:expected});
  }
  for (const bad of ['stop_task','__proto__','constructor','SpinLeft',undefined])
    assert.throws(()=>videoAction(bad),RangeError);
});

function pad(t,transport=()=>{}) {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:100000});
  const log=[];
  const controller=createVideoPad(message=>{
    log.push([Date.now()-100000,message.payload.body.data.act]);
    return transport(message);
  });
  return {...controller,log,tick:n=>t.mock.timers.tick(n)};
}

test('press at 30 ms, hold at 3030, release at 3100, stop at 3130',async t=>{
  const p=pad(t);
  const done=p.press('left',3100);
  p.tick(29);
  assert.deepEqual(p.log,[]);
  p.tick(1);
  p.tick(3000);
  p.tick(70);
  p.tick(29);
  assert.deepEqual(p.log,[[30,'turnLeft'],[3030,'turnLeft']]);
  p.tick(1);
  p.tick(6000);
  assert.deepEqual(p.log,[[30,'turnLeft'],[3030,'turnLeft'],[3130,'stop']]);
  assert.equal((await done).length,3);
});

test('cancel before first movement suppresses the queued direction',async t=>{
  const p=pad(t);
  const done=p.press('right',900);
  p.tick(10);
  p.cancel();
  p.release();
  assert.throws(()=>p.press('forward',200),/pending/);
  p.tick(30);
  p.tick(4500);
  assert.deepEqual(p.log,[[40,'stop']]);
  await done;
});

test('a suspended client does not start a stale turn after waking',async t=>{
  const p=pad(t);
  const done=p.press('right',150);
  p.tick(5000);
  p.tick(30);
  assert.deepEqual(p.log,[[5030,'stop']]);
  await done;
});

test('stop goes out even with the movement reply pending',async t=>{
  const pending=Promise.withResolvers();
  const p=pad(t,({payload})=>payload.body.data.act==='stop'?undefined:pending.promise);
  const done=p.press('backward',180);
  p.tick(30);
  p.tick(150);
  p.tick(30);
  assert.deepEqual(p.log,[[30,'backward'],[210,'stop']]);
  assert.throws(()=>p.press('left',180),/pending/);
  pending.resolve();
  await done;
});

test('lost transport cancels the next repeat and still attempts stop',async t=>{
  const p=pad(t,()=>{throw Error('unavailable');});
  const done=p.press('forward',3500);
  p.tick(30);
  await Promise.resolve();
  p.tick(30);
  p.tick(6000);
  assert.deepEqual(p.log,[[30,'forward'],[60,'stop']]);
  assert.deepEqual((await done).map(r=>r.status),['rejected','rejected']);
  assert.throws(()=>p.press('left',50),/failed/);
  for(const ms of [0,-1,NaN,Infinity,2**31])assert.throws(()=>p.press('left',ms));
});
