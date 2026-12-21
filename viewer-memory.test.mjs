import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {homeVideo} from './native/ha-viewer.mjs';
import {windowsCamera} from './native/desktop-live.mjs';
import {localVoices} from './native/synthesize.mjs';

const signal=()=>new AbortController().signal;
const start='button.bratbot_start_live_view',stop='button.bratbot_stop_live_view';
const sensor='sensor.bratbot_live_view_status';
const receipt='2026-12-20T12:00:00Z';
function packet(n){
  const bytes=Buffer.alloc(320,n);
  bytes.set([255,216,255,192,0,17,8,0,180,1,64]);
  bytes.set([255,217],318);
  return Buffer.concat([Buffer.from('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 320\r\n\r\n'),
    bytes,Buffer.from('\r\n')]);
}
function buffer(){
  return {
    frames:[],audio:[],writes:0,
    pushFrame(sample){this.writes++;this.frames.push(sample);},
    pushAudio(block,endMs){this.writes++;this.audio.push({block,endMs});},
    clear(){this.frames.length=this.audio.length=0;}
  };
}
function fixture(t,existing=false,memory=buffer()){
  const f={buttons:[],memory,active:existing,receipt};
  const body=new ReadableStream({start(c){
    f.emit=n=>c.enqueue(packet(n));f.end=()=>c.close();
    f.emit(1);f.emit(1);
  }});
  const linked=async()=>true;
  const login=async()=>({
    async press(button){
      f.buttons.push(button);
      if(f.badStop&&button===stop)throw Error();
      f.active=button===start;
      return receipt;
    },
    async get(path,signal){
      signal.throwIfAborted();
      if(path==='/api/states/'+sensor)return {json:async()=>({entity_id:sensor,
        state:f.active?'video_received':'idle',attributes:{streaming:f.active}})};
      if(path==='/api/states/'+start)return {json:async()=>({entity_id:start,state:f.receipt})};
      assert.equal(path,'/api/camera_proxy_stream/camera.bratbot_live_view');
      signal.addEventListener('abort',f.end,{once:true});
      return {body,headers:new Headers({'content-type':'multipart/x-mixed-replace; boundary=frame'})};
    },
    async close(){}
  });
  f.cam=windowsCamera({linked,memory,open:(s,opts)=>homeVideo(s,{...opts,login})});
  t.after(()=>f.cam.close());
  f.begin=async()=>{
    const opening=f.cam.start(signal());
    await tick();
    assert.equal(f.cam.isOwnedLive(),false);
    assert.equal(memory.frames.length,0);
    f.emit(2);
    return opening;
  };
  return f;
}
test('owned MJPEG drains fresh parts while idle, skipping the first still and duplicates',async t=>{
  const f=fixture(t);
  const {cam,memory}=f;
  const started=await f.begin();
  assert.equal(cam.isOwnedLive(),true);
  assert.equal(started.sequence,2);
  assert.deepEqual(memory.frames,[{sequence:2,capturedAt:started.capturedAt,frame:started.frame}]);
  assert.equal(new Date(started.capturedAt).toISOString(),started.capturedAt);
  f.emit(2);f.emit(3);f.emit(4);
  await tick();
  assert.deepEqual(memory.frames.map(s=>s.sequence),[2,3,4]);
  assert.equal(memory.audio.length,0);
  const closing=cam.close();
  assert.equal(cam.isOwnedLive(),false);
  assert.equal(memory.frames.length,0);
  assert.equal(await closing,true);
  assert.deepEqual(f.buttons,[start,stop]);
});
test('an attached viewer contributes no frames or audio and cannot be stopped here',async t=>{
  const f=fixture(t,true);
  assert.equal((await f.begin()).startedHere,false);
  f.emit(3);await tick();
  assert.equal(f.cam.isOwnedLive(),false);
  assert.equal((await f.cam.listen(undefined,3,signal())).state,'not_owned');
  assert.equal(f.memory.writes,0);
  await f.cam.close();
  assert.deepEqual(f.buttons,[]);
});
test('a replacement Start revokes retention on the next telemetry check without stopping its view',async t=>{
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const f=fixture(t);
  await f.begin();
  assert.equal(f.memory.frames.length,1);
  f.receipt='2026-12-20T12:01:00Z';
  now=1001;
  f.emit(3);await tick();
  assert.equal(f.cam.isOwnedLive(),false);
  assert.equal(f.memory.frames.length,0);
  assert.deepEqual(f.buttons,[start]);
});
test('failed stop clears the buffer and leaves the camera unavailable',async t=>{
  const f=fixture(t);
  await f.begin();
  f.badStop=true;
  assert.equal(await f.cam.close(),false);
  assert.equal(f.memory.frames.length,0);
  assert.equal(f.cam.isOwnedLive(),false);
  assert.equal((await f.cam.start(signal())).state,'STOP_UNCONFIRMED');
});

const heard={state:'heard',callActive:true,callClosed:true,duration_ms:20,packets:1,bytes:24,
  reply:Buffer.alloc(32000,5).toString('base64')};
test('voice level defaults are per profile and an explicit zero still wins',async t=>{
  const rendered=[];
  const cam=windowsCamera({render:async(_text,_stop,gain,voice)=>{
    rendered.push([voice,gain]);return Buffer.alloc(960);
  },open:async()=>({owned:true,next:async()=>({}),speak:async()=>({...heard,state:'sent'}),close:async()=>true})});
  t.after(()=>cam.close());
  await cam.start(signal());
  for(const voice of ['coda','lily','red','zira'])await cam.speak('hello',signal(),undefined,voice);
  await cam.speak('hello',signal(),0,'coda');
  assert.deepEqual(rendered,[['coda',3],['lily',3],['red',3],['zira',0],['coda',0]]);
});
test('a host can choose its usual voice, and a single line can still ask for another',async t=>{
  const rendered=[];
  const cam=windowsCamera({voice:'red',render:async(_text,_stop,gain,voice)=>{
    rendered.push([voice,gain]);return Buffer.alloc(960);
  },open:async()=>({owned:true,next:async()=>({}),speak:async()=>({...heard,state:'sent'}),close:async()=>true})});
  t.after(()=>cam.close());
  assert.equal(cam.defaultVoice,localVoices?'red':'zira');
  await cam.start(signal());
  assert.equal((await cam.speak('hello',signal())).voice,cam.defaultVoice);
  assert.equal((await cam.speak('hello',signal(),undefined,'lily')).voice,'lily');
  assert.deepEqual(rendered,[[cam.defaultVoice,localVoices?3:0],['lily',3]]);
});
function calls(t,memory=buffer()){
  const f={memory};
  f.cam=windowsCamera({memory,render:async()=>Buffer.alloc(960),open:async(_signal,opts)=>{
    f.observe=opts.memory;
    return {owned:true,next:async()=>({}),speak:()=>f.reply(),close:async()=>true};
  }});
  t.after(()=>f.cam.close());
  f.listen=(drive)=>f.cam.listen(undefined,3,signal(),drive);
  return f;
}
test('only a validated listen WAV enters memory, using sample receipt or local reply time',async t=>{
  const f=calls(t);
  await f.cam.start(signal());
  f.reply=()=>heard;
  await f.cam.speak('cue',signal());
  f.reply=()=>({...heard,reply:'invalid'});
  await f.listen();
  assert.equal(f.memory.writes,0);
  let at;
  f.reply=async()=>{at=Date.now();await tick();return {...heard,reply_end_ms:at};};
  const ok=await f.listen();
  assert.equal(ok.state,'heard');
  assert.deepEqual(f.memory.audio,[{block:{data:ok.audioBlock.data,mimeType:'audio/wav'},endMs:at}]);
  for(const reply_end_ms of [undefined,1,Date.now()+90000]){
    const before=Date.now();
    f.reply=()=>({...heard,reply_end_ms});
    await f.listen();
    const {endMs}=f.memory.audio.at(-1);
    assert.ok(endMs>=before&&endMs<=Date.now());
  }
  f.reply=()=>({state:'not_owned'});
  await f.listen();
  assert.equal(f.cam.isOwnedLive(),false);
  assert.equal(f.memory.audio.length,0);
});
test('close blocks late audio and frames while waiting for a cancelled call',async t=>{
  const f=calls(t);
  await f.cam.start(signal());
  const gate=Promise.withResolvers();
  f.reply=()=>gate.promise;
  const listening=f.listen();
  await tick();
  const closing=f.cam.close();
  f.observe.pushFrame({sequence:3});
  gate.resolve(heard);
  await listening;
  await closing;
  assert.equal(f.memory.writes,0);
});
test('a broken memory listener cannot interrupt drive cleanup or hangup',async t=>{
  let finished=false;
  const f=calls(t,{async pushAudio(){throw Error();},clear(){throw Error();}});
  await f.cam.start(signal());
  f.reply=()=>heard;
  const result=await f.listen({async finish(){finished=true;}});
  assert.equal(result.state,'heard');
  assert.equal(finished,true);
  assert.equal(await f.cam.close(),true);
});
