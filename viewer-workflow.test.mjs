import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {homeVideo,viewerDiagnostic,windowViewer} from './native/ha-viewer.mjs';
import {managedLive,windowsCamera,viewerFailure} from './native/desktop-live.mjs';
import {panel} from './windows-bridge.mjs';
import {listenTurn} from './native/conversation.mjs';
import {cameraReply} from './camera.mjs';

const linked=async()=>true, signal=()=>new AbortController().signal;
const start='button.bratbot_start_live_view',end='button.bratbot_stop_live_view';
const sensor='sensor.bratbot_live_view_status',stamp='2001-02-03T12:30:00.000000+00:00';
test('diagnostic keeps only labels and status numbers from the fixed status sensor',()=>{
  const diagnostic=viewerDiagnostic({state:'error',attributes:{streaming:false,
    last_error:'ECOVACS start_watch did not return Kinesis credentials (ret=fail, code=1234, message=PRIVATE offline)'}});
  assert.deepEqual(diagnostic,{state:'error',streaming:false,stage:'video_request',code:'1234',reason:'offline'});
  const shown=viewerFailure({code:'START_FAILED',diagnostic});
  assert.match(shown.detail,/1234.+offline/);
  assert.doesNotMatch(shown.detail,/PRIVATE/);
  const hidden=viewerDiagnostic({state:'PRIVATE',attributes:{last_error:'PRIVATE account detail'}});
  assert.doesNotMatch(JSON.stringify(hidden),/PRIVATE/);
});
function packet(n){
  const b=Buffer.alloc(320,n);
  b.set([255,216,255,192,0,17,8,0,180,1,64]);
  b.set([255,217],318);
  return Buffer.concat([Buffer.from('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 320\r\n\r\n'),b,Buffer.from('\r\n')]);
}
function fixture(state='idle'){
  const f={state,buttons:[],streams:0,closed:0,stamp};
  const login=async()=>({
    async speak(pcm,receipt,stop,seconds){
      assert.equal(receipt,stamp);
      return f.send(pcm,stop,seconds);
    },
    async press(name){
      f.buttons.push(name);
      if(name===start){
        assert.equal(f.state,'idle');
        f.state='requesting_session';
        await f.gate;
        f.state=f.failure?'error':'video_received';
        if(f.noReceipt)throw Error('PRIVATE');
      }else{
        assert.equal(name,end);
        if(f.badStop)throw Error('PRIVATE');
        f.state='stopped';
      }
      return stamp;
    },
    async get(path,cancel){
      cancel.throwIfAborted();
      if(path==='/api/states/'+sensor)return {json:async()=>({entity_id:sensor,state:f.state,
        attributes:{streaming:f.state==='video_received',last_error:'PRIVATE'}})};
      if(path==='/api/states/'+start)return {json:async()=>({entity_id:start,state:f.stamp})};
      assert.equal(path,'/api/camera_proxy_stream/camera.bratbot_live_view');
      assert.equal(f.state,'video_received');
      f.streams++;
      const body=(async function*(){
        yield packet(1);yield packet(1);
        for(let i=2;;i++){
          await wait(12,null,{signal:cancel});
          yield packet(i);
        }
      })();
      return {headers:new Headers({'content-type':'multipart/x-mixed-replace; boundary=frame'}),body};
    },
    async close(){f.closed++;}
  });
  f.login=login;
  f.open=(s,opts)=>homeVideo(s,{...opts,linked,login});
  return f;
}

test('one spoken line requires a fresh owned call, and does not expose text or raw response',async()=>{
  const f=fixture();
  let sends=0, renders=0;
  const render=async()=>{renders++;return Buffer.alloc(48000,2);};
  f.send=async(pcm,stop)=>{
    sends++;
    assert.equal(pcm.length,48000);
    assert.equal(stop.aborted,false);
    return {state:'sent',bytes:3000,packets:69,duration_ms:1000,extra:'PRIVATE',callActive:true,callClosed:true};
  };
  const cam=windowsCamera({open:f.open,render});
  assert.equal((await cam.speak('PRIVATE',signal())).state,'not_live');
  assert.equal(renders,0);
  assert.deepEqual(f.buttons,[]);
  await cam.start(signal());
  const ok=await cam.speak('PRIVATE',signal());
  assert.equal(ok.state,'sent');
  assert.equal(ok.playbackVerified,false);
  assert.doesNotMatch(JSON.stringify(ok),/PRIVATE/);
  assert.equal((await cam.frame(signal())).viewerReady,true);
  f.stamp='2001-02-03T13:20:00+00:00';
  assert.equal((await cam.speak('PRIVATE',signal())).state,'not_owned');
  assert.equal(sends,1);
  await cam.close();
  assert.deepEqual(f.buttons,[start]);
  const other=fixture('video_received');
  const joined=windowsCamera({open:other.open,render});
  await joined.start(signal());
  assert.equal((await joined.speak('PRIVATE',signal())).state,'not_owned');
  assert.equal(renders,2);
  await joined.close();
  assert.deepEqual(other.buttons,[]);
});

test('a PC too busy to prepare the line says so and sends nothing',async()=>{
  const f=fixture();
  let sends=0,problem=new DOMException('PRIVATE','TimeoutError');
  f.send=async()=>{sends++;};
  const cam=windowsCamera({open:f.open,render:async()=>{throw problem;}});
  await cam.start(signal());
  const slow=await cam.speak('PRIVATE',signal());
  assert.deepEqual([slow.state,sends],['synthesis_slow',0]);
  assert.match(slow.detail,/too busy[^]*Nothing was said/);
  problem=Error('PRIVATE');
  assert.equal((await cam.speak('PRIVATE',signal())).state,'synthesis_failed');
  assert.equal(sends,0);
  await cam.close();
});

test('failed line never retries, and closing interrupts a pending line and stops its call once',async()=>{
  const f=fixture();
  const cam=windowsCamera({open:f.open,render:async()=>Buffer.alloc(24000,4)});
  let sends=0;
  f.send=async()=>{sends++;throw Error('PRIVATE');};
  await cam.start(signal());
  const lost=await cam.speak('PRIVATE',signal());
  assert.doesNotMatch(JSON.stringify(lost),/PRIVATE/);
  assert.equal(lost.state,'unconfirmed');
  assert.equal(sends,1);
  let entered;
  const started=new Promise(resolve=>{entered=resolve;});
  f.send=async(pcm,stop)=>{entered();await wait(5000,null,{signal:stop});};
  const line=cam.speak('PRIVATE',signal());
  await started;
  assert.equal((await cam.speak('PRIVATE',signal())).state,'busy');
  assert.equal(await cam.close(),true);
  assert.equal((await line).state,'interrupted');
  assert.deepEqual(f.buttons,[start,end]);
});

test('a failed End Call closes the owned view, and packets alone cannot certify call mode',async()=>{
  const f=fixture();
  const cam=windowsCamera({open:f.open,render:async()=>Buffer.alloc(48000,5)});
  await cam.start(signal());
  const sent={state:'sent',bytes:45440,packets:284,duration_ms:5334};
  f.send=async()=>sent;
  assert.equal((await cam.speak('PRIVATE',signal())).state,'unconfirmed');
  f.send=async()=>({...sent,callActive:true,callClosed:false});
  const result=await cam.speak('PRIVATE',signal());
  assert.equal(result.state,'call_stop_unconfirmed');
  assert.equal(result.playbackVerified,false);
  assert.equal((await cam.speak('PRIVATE',signal())).state,'not_live');
  assert.deepEqual(f.buttons,[start,end]);
  await cam.close();
});

test('an explicit listen turn separates optional WAV, transcript, and metadata, and rejects excess bytes',async()=>{
  const f=fixture();
  const cam=windowsCamera({open:f.open,render:async()=>Buffer.alloc(48000,5)});
  const pcm=Buffer.alloc(32000,5);
  const heard={state:'heard',bytes:45440,packets:284,duration_ms:5334,callActive:true,callClosed:true,
    reply:pcm.toString('base64'),extra:'PRIVATE'};
  f.send=async(cue,stop,seconds)=>{
    assert.equal(seconds,3);
    assert.equal(cue.length,48000);
    return heard;
  };
  const listen=includeAudio=>listenTurn(cam,{cue:'go',seconds:3,includeAudio},signal(),async raw=>{
    assert.deepEqual(raw,pcm);
    return 'green';
  });
  assert.ok((await listen(true)).isError);
  await cam.start(signal());
  const a=await listen(false);
  assert.equal(a.isError,false);
  assert.equal(a.structuredContent.transcript,'green');
  assert.equal(a.content.length,1);
  assert.deepEqual(JSON.parse(a.content[0].text),{source:'robot microphone',...a.structuredContent});
  assert.doesNotMatch(JSON.stringify(a),/PRIVATE|audioBlock|BQUFBQ/);
  const b=await listen(true);
  const wav=Buffer.from(b.content[1].data,'base64');
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  assert.equal(wav.readUInt32LE(24),16000);
  assert.deepEqual(wav.subarray(44),pcm);
  assert.ok(!(await cam.speak('hello',signal())).audioBlock);
  f.send=async()=>({...heard,reply:Buffer.alloc(32000*4).toString('base64')});
  assert.ok((await listen(true)).isError);
  await cam.close();
  assert.deepEqual(f.buttons,[start,end]);
});

test('same Windows panel reuses one approval, stops each stream and releases authorization on exit',async()=>{
  let approvals=0;
  const f=fixture();
  const win=windowViewer({linked,login:async()=>{approvals++;return f.login();}});
  for(let i=0;i<2;i++){
    f.state='idle';
    const session=await win.open(signal(),{activate:true});
    assert.equal((await session.next(signal())).frame.width,320);
    assert.equal(await session.close(),true);
    assert.equal(f.state,'stopped');
  }
  assert.equal(approvals,1);assert.equal(f.closed,0);
  await win.close();assert.equal(f.closed,1);
  assert.deepEqual(f.buttons,[start,end,start,end]);
});

test('explicit start waits for fresh frames and de-duplicates stop, even after partial consumption',async()=>{
  const f=fixture(),progress=[];
  const v=await f.open(signal(),{activate:true,progress:p=>progress.push(p)});
  assert.equal(v.owned,true);
  const one=await v.next(signal()),two=await v.next(signal());
  assert.notEqual(one.frame.data,two.frame.data);
  assert.equal(one.sequence,2);
  assert.deepEqual(progress,['authorize','checking','starting','waiting','frames','advancing']);
  assert.deepEqual(await Promise.all([v.close(),v.close()]),[true,true]);
  assert.deepEqual(f.buttons,[start,end]);assert.equal(f.closed,1);
});
test('already running or replaced views are left alone',async()=>{
  for(const existing of [true,false]){
    const f=fixture(existing?'video_received':'idle');
    const v=await f.open(signal(),{activate:true});
    assert.equal(v.owned,!existing);
    await v.next(signal());
    f.stamp='2001-02-03T12:40:00.000000+00:00';
    assert.equal(await v.close(),true);
    assert.deepEqual(f.buttons,existing?[]:[start]);assert.equal(f.state,'video_received');
  }
});
test('a stop while starting waits for the receipt and releases the late session without a frame',async()=>{
  const f=fixture(),a=new AbortController();
  let unlock;
  f.gate=new Promise(r=>{unlock=r;});
  const cam=windowsCamera({linked,open:f.open});
  const opening=cam.start(a.signal);
  await wait(1);assert.equal(f.state,'requesting_session');
  const closing=cam.close();unlock();
  assert.equal(await closing,true);
  assert.equal((await opening).viewerReady,false);assert.equal(f.streams,0);
  assert.deepEqual(f.buttons,[start,end]);assert.equal(f.closed,1);
});
test('MCP read never starts the camera. Explicit start returns real session state and closes after inactivity',async()=>{
  const f=fixture();
  const cam=windowsCamera({linked,open:f.open,idleMs:35});
  assert.equal((await cam.status(signal())).registered,true);
  assert.equal((await cam.frame(signal())).state,'NOT_READY');
  assert.deepEqual(f.buttons,[]);
  assert.equal(cam.open,false);
  const first=await cam.start(signal());
  assert.equal(cam.open,true);
  assert.equal(first.startedHere,true);
  assert.equal(first.viewerReady,true);
  assert.equal((await cam.status(signal())).viewerReady,true);
  assert.ok((await cam.frame(signal())).sequence>first.sequence);
  await wait(110);
  assert.deepEqual(f.buttons,[start,end]);
  assert.equal((await cam.status(signal())).viewerReady,false);
  assert.equal(cam.open,false);
  await cam.close();
});
test('busy, failed and unacknowledged sessions cannot masquerade as live or leak vendor details',async()=>{
  for(const mode of ['connecting','failure','noReceipt']){
    const f=fixture(mode==='connecting'?mode:'idle');
    f[mode]=true;
    const cam=windowsCamera({linked,open:f.open});
    const r=await cam.start(signal());
    assert.equal(r.state,mode==='connecting'?'BUSY':mode==='failure'?'START_FAILED':'STOP_UNCONFIRMED');
    assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
    assert.equal(f.streams,0);
    assert.equal(f.closed,1);
    assert.equal(await cam.close(),mode!=='noReceipt');
  }
});
test('failed stop is reported and does not start another session',async()=>{
  const f=fixture();
  const cam=windowsCamera({linked,open:f.open});
  await cam.start(signal());
  f.badStop=true;
  assert.equal(await cam.close(),false);
  assert.equal((await cam.start(signal())).state,'STOP_UNCONFIRMED');
  assert.deepEqual(f.buttons,[start,end]);assert.equal(f.closed,1);
});
test('a later disconnect clears an unconfirmed stop only when Home Assistant reports the view has ended',async()=>{
  const f=fixture();
  let idle=false,checks=0;
  const cam=windowsCamera({linked,open:f.open,recheck:async cancel=>{
    assert.equal(cancel.aborted,false);
    checks++;
    if(idle==='offline')throw Error('PRIVATE');
    return idle;
  }});
  await cam.start(signal());
  f.badStop=true;
  assert.equal(await cam.close(),false);
  assert.equal(checks,0);
  for(const state of [false,'offline']){
    idle=state;
    assert.equal(await cam.close(),false);
    const blocked=await cam.start(signal());
    assert.equal(blocked.state,'STOP_UNCONFIRMED');
    assert.match(blocked.detail,/bratbot_disconnect/);
    assert.equal((await cam.frame(signal())).state,'STOP_UNCONFIRMED');
  }
  assert.equal(checks,2);
  assert.deepEqual(f.buttons,[start,end]);
  Object.assign(f,{badStop:false,state:'idle'});
  idle=true;
  assert.equal(await cam.close(),true);
  assert.equal((await cam.start(signal())).viewerReady,true);
  assert.equal(await cam.close(),true);
  assert.equal(checks,3);
  assert.deepEqual(f.buttons,[start,end,start,end]);
});
test('a saved-only viewer asks for remembered access and explains how to add it',async()=>{
  const f=fixture(),asked=[];
  const viewer=savedOnly=>windowsCamera({savedOnly,open:(s,options)=>homeVideo(s,{...options,linked,
    login:async(cancel,mode)=>{
      asked.push(mode);
      if(mode==='check'&&!f.remembered)throw Object.assign(Error('PRIVATE'),{code:'NO_GRANT'});
      return f.login();
    }})});
  const quiet=viewer(true);
  const missing=await quiet.start(signal());
  assert.equal(missing.state,'NO_GRANT');
  assert.match(missing.detail,/viewer-login\.mjs remember/);
  assert.doesNotMatch(JSON.stringify(missing),/PRIVATE/);
  assert.deepEqual(f.buttons,[]);
  assert.equal(await quiet.close(),true);
  f.remembered=true;
  assert.equal((await quiet.start(signal())).viewerReady,true);
  assert.equal(await quiet.close(),true);
  f.state='idle';
  const prompted=viewer(false);
  assert.equal((await prompted.start(signal())).viewerReady,true);
  assert.equal(await prompted.close(),true);
  assert.deepEqual(asked,['check','check','open']);
});
test('state is readable in text as well as structured content, whichever a host passes on',()=>{
  const view={state:'ready',detail:'Fresh.',viewerReady:true,startedHere:true,sequence:4,
    frame:{width:864,height:480,mimeType:'image/jpeg',data:'/9j/2Q=='}};
  const good=cameraReply(view);
  assert.deepEqual(good.content.map(block=>block.type),['image','text']);
  assert.deepEqual(JSON.parse(good.content[1].text),good.structuredContent);
  assert.equal(good.structuredContent.startedHere,true);
  assert.doesNotMatch(JSON.stringify(good.structuredContent)+good.content[1].text,/9j/);
  const bad=cameraReply({state:'NOT_READY',detail:'No active video.',viewerReady:false});
  assert.equal(bad.isError,true);
  assert.equal(bad.content[0].text,'No active video.');
  assert.deepEqual(JSON.parse(bad.content[1].text),bad.structuredContent);
});
test('Windows setup is explicit and missing stock readings allow only video',async()=>{
  const f=fixture();let setup=0,turns=0,ready;
  const visible=new Promise(r=>{ready=r;});
  const ui=panel({demo:false,setup:async()=>{setup++;return 'setup';},turn:async()=>turns++,
    open:(s,o)=>managedLive(s,{...o,settings:async()=>({reported:false}),viewer:f.open,linked}),
    emit:m=>{if(m.kind==='frame')ready();if(m.kind==='state')assert.equal(m.canTurn,false);}});
  await ui('setup');assert.equal(setup,1);assert.deepEqual(f.buttons,[]);
  const opening=ui('start');await visible;
  await ui('left');await ui('stop');await opening;
  assert.equal(turns,0);assert.deepEqual(f.buttons,[start,end]);
});
