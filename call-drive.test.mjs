import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {launch} from './client.mjs';
import {callDrive,readCallStream,driveSetup} from './native/drive-call.mjs';
import {listenTurn} from './native/conversation.mjs';
import {windowsCamera} from './native/desktop-live.mjs';

test('only opt-in drive mode accepts supervised call taps, never while disconnected',async t=>{
  for(const mode of ['--conversation','--windows-view','--conversation-drive']){
    const {call,client}=await launch(mode);
    t.after(()=>client.close());
    const tools=(await client.listTools()).tools;
    const tool=tools.find(x=>x.name==='bratbot_drive_and_listen');
    assert.equal(!!tool,mode==='--conversation-drive');
    assert.equal(tools.find(t=>t.name==='bratbot_drive_setup')?.annotations.readOnlyHint,tool?true:undefined);
    assert.equal(/tap in progress is released/.test(tools.find(t=>t.name==='bratbot_disconnect').description),!!tool);
    if(!tool)continue;
    assert.equal(tool.annotations.readOnlyHint,false);
    const ok={direction:'forward',supervised:true,cue:'Testing the call.'};
    for(const values of [{supervised:false},{direction:'other'},{holdMs:300},{seconds:2},{cue:''},{}]){
      const response=await call(tool.name,{...ok,...values});
      assert.equal(response.isError,true);
    }
    assert.equal((await call('bratbot_capabilities')).structuredContent.spent,false);
  }
});

test('read-only setup reports simultaneous battery and charging blockers without starting a viewer',async()=>{
  const sample={battery:15,charge:'charging',clean:'idle',
    results:{GetBatteryState:'response',GetChargeState:'response',GetCleanState:'response'}};
  const read=()=>driveSetup(new AbortController().signal,async(...args)=>{
    assert.equal(args[3],true);
    return {poll:async()=>sample};
  });
  const blocked=await read();
  assert.deepEqual(blocked.blockers,['below_25_percent','charging']);
  assert.equal(blocked.physicalCommandSent,false);
  // With a person's window on the PC, the dock stops being a blocker for forward only.
  const leaving=await driveSetup(AbortSignal.timeout(2000),async()=>({poll:async()=>({...sample,battery:90})}),true);
  assert.deepEqual([leaving.blockers,leaving.setupClear,leaving.forwardOnly],[[],true,true]);
  Object.assign(sample,{battery:25,charge:'idle'});
  assert.equal((await read()).setupClear,true);
  sample.results.GetChargeState='failed';
  assert.deepEqual((await read()).blockers,['off_dock_unconfirmed']);
});

test('a delayed or short call, replaced video, or lost heartbeat cannot dispatch a tap',async()=>{
  const signal=AbortSignal.timeout(5000);
  const ok=()=>true;
  const event=()=>({active:true,at:Date.now(),remaining:9000});
  for(const [first,visible] of [[{...event(),at:Date.now()-1200},ok],[{...event(),remaining:200},ok],[event(),()=>false],[{active:false},ok]]){
    let count=0;
    const drive=callDrive('right',signal,()=>++count);
    drive.beat(first,visible);
    drive.beat({...event(),at:Date.now()+1},ok);
    await drive.finish();
    assert.equal(count,0);
  }
  let checks=[];
  const drive=callDrive('left',signal,async(expiry,direction,ms,gate)=>{
    checks.push(gate.canDispatch());
    await wait(830);
    checks.push(gate.canDispatch());
  });
  drive.beat(event(),ok);
  await wait(860);
  drive.beat(event(),ok);
  await drive.finish();
  assert.deepEqual(checks,[true,false]);
});

test('a disconnect during a tap releases it at once and keeps the report of both releases',async()=>{
  const host=new AbortController(),seen=[];
  const drive=callDrive('left',host.signal,async(expiry,direction,ms,gate)=>{
    seen.push('pressed');
    await new Promise(resolve=>gate.signal.addEventListener('abort',resolve,{once:true}));
    await wait(15);
    seen.push('released');
    return {delivery:{attempted:true,stops:[{http:200},{http:200}]}};
  });
  const camera={isOwnedLive:()=>true,listen:async(cue,seconds,stop,handler)=>{
    handler.beat({active:true,at:Date.now(),remaining:9000},()=>true);
    await wait(5000,null,{signal:stop}).catch(()=>seen.push('call ended'));
    return {state:'interrupted',detail:'Interrupted.'};
  }};
  const turn=listenTurn(camera,{cue:'test',seconds:10},host.signal,undefined,drive);
  await wait(10);
  host.abort();
  const reply=await turn;
  assert.deepEqual(seen,['pressed','call ended','released']);
  assert.equal(reply.isError,true);
  assert.deepEqual([reply.structuredContent.drive.state,reply.structuredContent.drive.stopResponses],['submitted',2]);
  assert.match(reply.content.at(-1).text,/"stopResponses":2/);
});

test('one fragmented live response starts one tap before reply and drains release work before disconnect',async()=>{
  const seen=[];
  const signal=AbortSignal.timeout(5000);
  const drive=callDrive('forward',signal,async (expiry,direction,ms,gate)=>{
    assert.equal(gate.canDispatch(),true);
    seen.push([direction,ms]);
    await new Promise(resolve=>gate.signal.addEventListener('abort',resolve,{once:true}));
    await wait(25);
    seen.push('release complete');
    return {delivery:{attempted:true,stops:[{http:200},{http:200}]},feedback:{manualModeReported:true}};
  });
  const line=value=>Buffer.from(JSON.stringify(value)+'\n');
  async function* response(){
    seen.push('call active');
    const b=line({active:true,at:Date.now(),remaining:10000});
    yield b.subarray(0,9);yield b.subarray(9);
    await wait(18);
    yield line({active:true,at:Date.now(),remaining:9982});
    seen.push('reply');
    yield line({active:false});
    yield line({result:{state:'heard',packets:125,bytes:29000,duration_ms:2000,callActive:true,callClosed:true,
                        reply:Buffer.alloc(32000,2).toString('base64')}});
  }
  const cam=windowsCamera({render:async()=>Buffer.alloc(960),open:async()=>({
    owned:true,next:async()=>({}),close:async()=>{seen.push('viewer released');return true;},
    speak:(pcm,cancel,seconds,handler)=>readCallStream(response(),e=>handler.beat(e,()=>true))
  })});
  await cam.start(signal);
  const reply=await listenTurn(cam,{cue:'test',seconds:10},signal,async()=> 'test reply',drive);
  await cam.close();
  assert.equal(reply.structuredContent.transcript,'test reply');
  assert.equal(reply.structuredContent.drive.stopResponses,2);
  assert.equal(reply.structuredContent.drive.physicalStopConfirmed,false);
  assert.deepEqual(seen,['call active',['forward',150],'reply','release complete','viewer released']);
});
