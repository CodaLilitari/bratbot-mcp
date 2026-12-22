import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {drivePermission} from './drive-permission.mjs';
import {permittedTap,sendHome} from './native/drive-call.mjs';
import {windowsCamera} from './native/desktop-live.mjs';
import {claimTap} from './stock.mjs';
import {launch} from './client.mjs';

// A separate process that speaks the window's protocol, so real pipes are covered.
// `press` stands in for the person at the PC. No test here can reach a robot.
function desk(){
  const seen=[],windows=[];
  const show=()=>{
    const child=spawn(process.execPath,['-e',`
      const say=word=>process.stdout.write(word+'\\n');
      let allowed=false,quiet=false;
      const input=require('node:readline').createInterface({input:process.stdin});
      input.on('line',line=>process.stderr.write(line+'\\n'));
      input.on('close',()=>{say('stopped');process.exit(0);});
      say('asking');
      setInterval(()=>{if(allowed&&!quiet)say('beat');},40);
      process.on('message',word=>{
        if(word==='allow'){allowed=true;say('allowed');}
        if(word==='hang')quiet=true;
        if(word==='stop'){say('stopped');process.exit(0);}
        if(word==='crash')process.exit(7);
      });`],{stdio:['pipe','pipe','pipe','ipc']});
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',text=>seen.push(...text.trim().split('\n')));
    windows.push(child);
    return child;
  };
  return {show,seen,windows,press:word=>windows.at(-1).send(word)};
}
const signal=()=>AbortSignal.timeout(15000);
async function allowed(t,options={}){
  const pc=desk();
  const permission=drivePermission({show:pc.show,...options});
  t.after(()=>permission.close());
  const asking=permission.ask('Red',signal(),5000);
  await wait(120);
  pc.press('allow');
  assert.equal((await asking).state,'allowed');
  await wait(60);
  return {pc,permission};
}

test('nothing is allowed until a person presses Allow',async t=>{
  const pc=desk();
  const permission=drivePermission({show:pc.show,minutes:3,moves:4});
  t.after(()=>permission.close());
  assert.equal(permission.status().state,'not_asked');
  assert.throws(()=>permission.take(),/not allowed yet/);
  const waiting=await permission.ask('Red',signal(),150);
  assert.equal(waiting.state,'waiting');
  assert.equal(permission.allowed,false);
  assert.throws(()=>permission.take(),/not allowed yet/);
  const again=permission.ask('Red',signal(),5000);
  await wait(50);
  assert.equal(pc.windows.length,1);
  pc.press('allow');
  const reply=await again;
  assert.deepEqual([reply.state,reply.movesLeft,reply.secondsLeft],['allowed',4,180]);
  assert.deepEqual(pc.seen.slice(0,2),['Bratbot-drive-window-v1',JSON.stringify({minutes:3,moves:4,who:'Red'})]);
  assert.equal(permission.take().live(),true);
});

test('a no is final for a while and never opens a second window at once',async t=>{
  const pc=desk();
  const permission=drivePermission({show:pc.show,pauseMs:400});
  t.after(()=>permission.close());
  const asking=permission.ask('Red',signal(),5000);
  await wait(120);
  pc.press('stop');
  assert.equal((await asking).state,'refused');
  assert.equal((await permission.ask('Red',signal(),50)).state,'refused');
  assert.equal(pc.windows.length,1);
  await wait(420);
  assert.equal((await permission.ask('Red',signal(),50)).state,'waiting');
  assert.equal(pc.windows.length,2);
  permission.close();
});

test('Stop, a hung window, a crash, the time limit and a disconnect all end driving and cancel a tap',async t=>{
  for(const [word,state,options={}] of [['stop','stopped'],['hang','silent',{silentMs:300}],['crash','unavailable'],[null,'expired',{minutes:.01}],['close','disconnected']]){
    const {pc,permission}=await allowed(t,options);
    const permit=permission.take();
    const ended=new Promise(resolve=>permit.signal.addEventListener('abort',resolve,{once:true}));
    if(word==='close')permission.close();
    else if(word)pc.press(word);
    await ended;
    assert.equal(permit.live(),false,state);
    assert.equal(permission.status().state,state);
    assert.throws(()=>permission.take(),new RegExp(permission.status().detail.slice(0,20)));
  }
});

test('a tap needs a recent sign of life even while the permission still stands',async t=>{
  const {pc,permission}=await allowed(t,{freshMs:200,silentMs:5000});
  const permit=permission.take();
  assert.equal(permit.live(),true);
  pc.press('hang');
  await wait(320);
  assert.equal(permission.allowed,true);
  assert.equal(permit.live(),false);
  permission.close();
});

test('moves are counted, unsent ones come back, and an uncertain stop ends the permission',async t=>{
  const {pc,permission}=await allowed(t,{moves:2});
  permission.take().settle({attempted:false,confirmed:false,last:'left'});
  assert.equal(permission.status().movesLeft,2);
  permission.take().settle({attempted:true,confirmed:true,last:'left'});
  await wait(60);
  assert.equal(pc.seen.at(-1),JSON.stringify({left:1,last:'left'}));
  const last=permission.take();
  assert.throws(()=>permission.take(),/No moves left/);
  last.settle({attempted:true,confirmed:false,last:'forward'});
  assert.equal(permission.status().state,'unconfirmed');
  assert.equal(last.signal.aborted,true);
});

test('a robot that left its dock only goes forward until the person says it is clear, even in a new window',async t=>{
  const pc=desk();
  const permission=drivePermission({show:pc.show,pauseMs:0});
  t.after(()=>permission.close());
  const open=async()=>{
    const asking=permission.ask('Red',signal(),5000);
    await wait(120);
    pc.press('allow');
    assert.equal((await asking).state,'allowed');
  };
  await open();
  const answered={attempted:true,confirmed:true,last:'forward'};
  // A refusal on the dock moved nothing, so nothing changes.
  permission.take({direction:'forward'}).settle({attempted:false,confirmed:false,last:'forward',docked:true});
  assert.equal(permission.status().forwardOnly,undefined);
  permission.take({direction:'forward'}).settle({...answered,docked:true});
  assert.equal(permission.status().forwardOnly,true);
  for(const direction of ['left','right','backward'])
    assert.throws(()=>permission.take({direction}),/clear of it/);
  assert.equal(permission.status().movesLeft,29);
  // The charging contacts let go after the first tap. It is still inside its station.
  permission.take({direction:'forward'}).settle(answered);
  assert.throws(()=>permission.take({direction:'left'}),/clear of it/);
  pc.press('stop');
  await wait(100);
  await open();
  assert.throws(()=>permission.take({direction:'left'}),/clear of it/);
  permission.take({direction:'left',clear:true}).settle({...answered,last:'left'});
  assert.equal(permission.status().forwardOnly,undefined);
  permission.take({direction:'backward'}).settle({...answered,docked:true});
  assert.throws(()=>permission.take({direction:'right'}),/clear of it/);
});

test('a trip home needs the window, works from the mouth of the station, and only a person or a broken window ends it',async t=>{
  for(const [end,cancels,options={}] of [['stop',true],['crash',true],['hang',true,{silentMs:300}],['close',false],[null,false,{minutes:.01}]]){
    const {pc,permission}=await allowed(t,options);
    permission.take({direction:'forward'}).settle({attempted:true,confirmed:true,last:'forward',docked:true});
    let cancelled=0;
    const result=await sendHome({permission,signal:signal(),trip:async({canGo,onStop})=>{
      assert.equal(canGo(),true);
      onStop(async()=>{cancelled++;return true;});
      return {state:'returning',requested:true};
    }});
    assert.equal(result.state,'returning');
    // The robot is on its way after the call. Only some endings call it back.
    if(end==='close')permission.close();
    else if(end)pc.press(end);
    await wait(end==='hang'?450:end?120:700);
    assert.equal(permission.allowed,false);
    assert.equal(cancelled,cancels?1:0,end??'time');
  }
  const {permission}=await allowed(t);
  const idle=await sendHome({permission,signal:signal(),trip:async()=>({state:'docked',requested:false})});
  assert.deepEqual([idle.state,permission.status().movesLeft,permission.status().longerMoves],['docked',30,false]);
  await sendHome({permission,signal:signal(),trip:async({onStop})=>{onStop(()=>{});return {state:'docked',requested:true};}});
  assert.deepEqual([permission.status().movesLeft,permission.status().longerMoves],[29,false]);
  const lost=await sendHome({permission,signal:signal(),trip:async({onStop})=>{onStop(()=>{});throw Error('token-88');}});
  assert.equal(lost.state,'unconfirmed');
  permission.close();
  await assert.rejects(sendHome({permission,signal:signal(),trip:async()=>assert.fail('no window')}),/ended with the session/);
});

test('longer moves need one answered short move under the same permission',async t=>{
  const {pc,permission}=await allowed(t,{pauseMs:0});
  for(const holdMs of [600,1000])assert.throws(()=>permission.take({direction:'forward',holdMs}),/one short move first/);
  permission.take({direction:'forward',holdMs:300}).settle({attempted:false,confirmed:false,last:'forward'});
  assert.throws(()=>permission.take({direction:'forward',holdMs:600}),/one short move first/);
  assert.equal(permission.status().longerMoves,false);
  permission.take({direction:'forward',holdMs:300}).settle({attempted:true,confirmed:true,last:'forward'});
  assert.equal(permission.take({direction:'forward',holdMs:1000}).live(),true);
  assert.deepEqual([permission.status().longerMoves,permission.status().movesLeft],[true,28]);
  pc.press('stop');
  await wait(100);
  const again=permission.ask('Red',signal(),5000);
  await wait(120);
  pc.press('allow');
  await again;
  assert.throws(()=>permission.take({direction:'forward',holdMs:600}),/one short move first/);
});

test('a docked tap reports what the robot did and passes the dock on to the permission',async t=>{
  const {permission}=await allowed(t);
  const reply=await permittedTap('forward',150,{permit:permission.take({direction:'forward'}),fresh:()=>true,signal:signal(),
    trial:async(until,direction,holdMs,gate)=>{gate.onDispatch();return {
      outcome:'complete',timeline:[{event:'forward submitted',ms:1},{event:'ChargeState',ms:9,state:'idle'},{event:'CleanReport',ms:20,state:'move'},{event:'CleanReport',ms:4000,state:'returning'}],
      feedback:{submissionAttempted:true,manualModeReported:true,idleReportAfterManualMs:null,idleXYDeltaNative:41.6,idleHeadingDeltaNative:0,bothPositionsValid:true},
      delivery:{attempted:true,stops:[{http:200},{http:200}],after:[{state:'move'}],before:{getBattery:{battery:100},getChargeState:{isCharging:1},
        getCleanInfo_V2:{state:'idle'},getRelocationState:{state:'ok',method:'slot'},getError:{faultFree:true,faultCodes:[]}}}};}});
  assert.deepEqual([reply.state,reply.docked,reply.taskBefore,reply.taskAfter,reply.chargeReport],['submitted',true,'idle','returning','idle']);
  assert.deepEqual([reply.blockers,reply.location,reply.poseChange],[[],['ok','slot'],{distance:42,heading:0,valid:true}]);
  assert.equal(reply.faultCodes,undefined);
  assert.equal(permission.status().forwardOnly,true);
});

test('a stale picture, a closed window or a second use never reaches the controller',async t=>{
  const {permission}=await allowed(t);
  let calls=0;
  const trial=async()=>{calls++;};
  const blind=await permittedTap('left',150,{permit:permission.take(),fresh:()=>false,signal:signal(),trial});
  assert.deepEqual([blind.state,blind.attempted,calls],['declined',false,0]);
  const permit=permission.take();
  permission.close();
  const late=await permittedTap('left',150,{permit,fresh:()=>true,signal:signal(),trial});
  assert.deepEqual([late.state,late.attempted,calls],['declined',false,0]);
  // Never call the real controller from a test. A saved sign-in could reach the robot.
  const other={};
  assert.deepEqual([claimTap(permit),claimTap(permit),claimTap(other),claimTap(other)],[true,false,true,false]);
});

test('a failure before the tap returns the move, a failure after it ends the permission',async t=>{
  const {permission}=await allowed(t,{moves:5});
  const before=await permittedTap('left',150,{permit:permission.take(),fresh:()=>true,signal:signal(),
    trial:async()=>{throw Error('token-77');}});
  assert.equal(before.state,'declined');
  assert.doesNotMatch(JSON.stringify(before),/token-77/);
  assert.equal(permission.status().movesLeft,5);
  const after=await permittedTap('left',150,{permit:permission.take(),fresh:()=>true,signal:signal(),
    trial:async(until,direction,holdMs,gate)=>{gate.onDispatch();throw Error('lost');}});
  assert.deepEqual([after.state,after.attempted],['unconfirmed',null]);
  assert.equal(permission.status().state,'unconfirmed');
});

test('closing the view cancels a tap and waits for its releases, and a slow host keeps an allowed view',async()=>{
  const seen=[];
  let keep=true;
  const view={owned:true,closed:false,fresh:true,next:async()=>({}),close:async()=>{seen.push('viewer released');return true;}};
  const camera=windowsCamera({open:async()=>view,idleMs:60,keepOpen:()=>keep});
  await assert.rejects(camera.attend(async()=>seen.push('blind'),signal()),/Live View first/);
  await camera.start(signal());
  await wait(200);
  assert.equal(camera.open,true);
  const tap=camera.attend(async(active,fresh)=>{
    seen.push('pressed '+fresh());
    view.fresh=false;
    seen.push('fresh '+fresh());
    await new Promise(resolve=>active.addEventListener('abort',resolve,{once:true}));
    await wait(30);
    seen.push('released');
  },signal());
  await assert.rejects(camera.attend(async()=>seen.push('overlap'),signal()),/Live View/);
  await wait(20);
  await camera.close();
  await tap;
  assert.deepEqual(seen,['pressed true','fresh false','released','viewer released']);
  const second=windowsCamera({open:async()=>({...view,closed:false,fresh:true}),idleMs:40,keepOpen:()=>keep});
  await second.start(signal());
  keep=false;
  await wait(200);
  assert.equal(second.open,false);
});

test('driving is opt-in, needs recent frames and cannot start by itself',async t=>{
  for(const [options,valid] of [[{askToDrive:true},false],[{memory:true},true],[{memory:true,askToDrive:true},true]]){
    if(!valid){await assert.rejects(launch('--conversation',undefined,options));continue;}
    const {client,call}=await launch('--conversation',undefined,options);
    t.after(()=>client.close());
    const names=(await client.listTools()).tools.map(tool=>tool.name);
    const on=options.askToDrive===true;
    for(const name of ['bratbot_ask_to_drive','bratbot_drive','bratbot_drive_setup','bratbot_send_home'])assert.equal(names.includes(name),on,name);
    const {structuredContent:facts}=await call('bratbot_capabilities');
    assert.equal(facts.physicalWrites,false);
    assert.equal(facts.driving?.state,on?'not_asked':undefined);
    if(!on)continue;
    const reply=await call('bratbot_drive',{direction:'forward'});
    assert.equal(reply.isError,true);
    assert.match(reply.content[0].text,/Live View first/);
    const home=await call('bratbot_send_home');
    assert.equal(home.isError,true);
    assert.match(home.content[0].text,/not allowed yet/);
    for(const args of [{direction:'up'},{direction:'left',holdMs:450},{direction:'left',supervised:true},{}])
      assert.equal((await call('bratbot_drive',args)).isError,true);
    assert.equal((await call('bratbot_ask_to_drive',{name:'<b>Red</b>'})).isError,true);
  }
  await assert.rejects(launch('--windows-view',undefined,{askToDrive:true}));
});

const local={skip:process.platform!=='win32',timeout:30000};
const script=fileURLToPath(new URL('./drive-window.ps1',import.meta.url));
const ps=join(process.env.SystemRoot??'','System32','WindowsPowerShell','v1.0','powershell.exe');
test('the window script loads in Windows PowerShell',local,async()=>{
  const child=spawn(ps,['-NoProfile','-NonInteractive','-Sta','-File',script,'-Check'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  child.stdin.end();
  assert.equal(await new Promise(resolve=>child.on('close',resolve)),0);
});

test('the real window opens unallowed and closes with its parent',
  {...local,skip:local.skip||process.env.BRATBOT_TEST_WINDOW!=='1'},async()=>{
    const permission=drivePermission();
    const reply=await permission.ask('Offline test',signal(),4000);
    assert.equal(reply.state,'waiting');
    assert.throws(()=>permission.take(),/not allowed yet/);
    permission.close();
    assert.equal(permission.status().state,'disconnected');
  });
