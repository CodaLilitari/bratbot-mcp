import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {operations} from './operations.mjs';

const signal=new AbortController().signal;
const open=()=>{const {promise,resolve}=Promise.withResolvers();return {promise,resolve};};

test('one operation holds the slot while a shared call can still look at it',async()=>{
  const slot=operations({canEnd:true}),gate=open();
  const first=slot.run('bratbot_start_view',()=>gate.promise,{signal});
  assert.equal(slot.current,'bratbot_start_view');
  await assert.rejects(slot.run('bratbot_look',async()=>'late',{signal}),
    /already in progress\. Wait for bratbot_start_view or call bratbot_disconnect/);
  assert.equal(await slot.run('bratbot_capabilities',async()=>slot.current,{signal,shared:true}),'bratbot_start_view');
  assert.equal(slot.current,'bratbot_start_view');
  gate.resolve('frame');
  assert.equal(await first,'frame');
  assert.equal(slot.current,null);
  assert.equal(await slot.run('bratbot_look',async()=>'next',{signal}),'next');
  await assert.rejects(operations().run('a',async()=>{throw Error('PRIVATE');},{signal}),/PRIVATE/);
});

test('an end cancels a pending call, waits for its cleanup and only then releases',async()=>{
  const slot=operations(),order=[];
  const pending=slot.run('bratbot_start_view',async stop=>{
    try{await wait(5000,null,{signal:stop});}
    finally{await wait(20);order.push('cleanup');}
  },{signal});
  const ended=slot.end(false,async()=>{order.push('release');});
  await assert.rejects(slot.run('bratbot_look',async()=>{},{signal}),/closing/);
  await assert.rejects(pending,/Ended by bratbot_disconnect/);
  assert.equal(await ended,'bratbot_start_view');
  assert.deepEqual(order,['cleanup','release']);
  assert.equal(slot.current,null);
  assert.equal(await slot.end(false,async()=>{}),null);
});

test('a spoken line finishes unless the caller asks to end it now',async()=>{
  const slot=operations({patient:['bratbot_speak']});
  const gate=open();
  const line=slot.run('bratbot_speak',()=>gate.promise,{signal});
  let released=0;
  const release=async()=>{released++;};
  const polite=slot.end(false,release);
  await wait(10);
  assert.equal(released,0);
  gate.resolve('sent');
  assert.equal(await line,'sent');
  assert.equal(await polite,null);
  assert.equal(released,1);
  // A second end can cut short the wait begun by the first.
  const long=slot.run('bratbot_speak',stop=>wait(5000,null,{signal:stop}).catch(()=>'interrupted'),{signal});
  const both=[slot.end(false,release),slot.end(true,release)];
  assert.equal(await long,'interrupted');
  assert.deepEqual(await Promise.all(both),['bratbot_speak','bratbot_speak']);
  assert.equal(released,2);
});

test('a drive cut short keeps its record of the release attempts',async()=>{
  const slot=operations({patient:['bratbot_speak','bratbot_listen']});
  const drive=slot.run('bratbot_drive_and_listen',async stop=>{
    await wait(5000,null,{signal:stop}).catch(()=>{});
    return {state:'submitted',stopAttempts:2};
  },{signal});
  assert.equal(await slot.end(false,async()=>{}),'bratbot_drive_and_listen');
  assert.deepEqual(await drive,{state:'submitted',stopAttempts:2});
});

test('a failed release is reported once to every caller and does not lock the session',async()=>{
  const slot=operations();
  const bad=async()=>{throw Error('Stop unconfirmed.');};
  const both=await Promise.allSettled([slot.end(false,bad),slot.end(false,bad)]);
  assert.ok(both.every(r=>r.status==='rejected'&&/unconfirmed/.test(r.reason.message)));
  assert.equal(await slot.end(false,async()=>{}),null);
  assert.equal(await slot.run('bratbot_look',async()=>'ok',{signal}),'ok');
});
