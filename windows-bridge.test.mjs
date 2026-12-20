import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {panel} from './windows-bridge.mjs';
import {homeVideo,frames} from './native/ha-viewer.mjs';
import {desktopLive,windowsCamera} from './native/desktop-live.mjs';
import {cameraReply} from './camera.mjs';

const ok={reported:true,launchFlag:true,versionMatch:true,pinConfigured:true};
const jpeg=(variant,w=320)=>{
  // Minimal header for the multipart parser. Never sent into an image decoder.
  const buf=Buffer.alloc(254,variant);
  Buffer.from([255,216,255,192,0,17,8,0,180,w>>8,w&255]).copy(buf);
  buf.set([255,217],252);
  return Buffer.concat([Buffer.from('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 254\r\n\r\n'),buf,Buffer.from('\r\n')]);
};
async function* split(buf){
  for(let i=0;i<buf.length;i+=13)yield buf.subarray(i,i+13);
}
test('MJPEG reader accepts split headers and rejects a tiny placeholder and oversized parts',async()=>{
  const found=await Array.fromAsync(frames(split(Buffer.concat([jpeg(1),jpeg(2)]))));
  assert.equal(found.length,2);assert.equal(found[0].width,320);
  assert.notEqual(found[0].data,found[1].data);
  await assert.rejects(Array.fromAsync(frames(split(jpeg(1,1)))));
  await assert.rejects(Array.fromAsync(frames(split(Buffer.from(
    '--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 76000000\r\n\r\n')))));
});
test('owner settings must match and no configured camera means no sign-in window',async()=>{
  for(const name of Object.keys(ok)){
    let requests=0;
    await assert.rejects(desktopLive(new AbortController().signal,{
      settings:async()=>({...ok,[name]:false}),viewer:()=>requests++}),{code:'SETTINGS'});
    assert.equal(requests,0);
  }
  let prompts=0;
  await assert.rejects(homeVideo(new AbortController().signal,{linked:async()=>false,login:async()=>prompts++}),
    {code:'NOT_LINKED'});
  assert.equal(prompts,0);
});
test('reader discards first and duplicate frames, ends on close, and never opens an idle camera',async()=>{
  for(const live of [false,true]){
    let reads=0,closed=0;
    const stop=new AbortController();
    const login=async()=>({
      close:async()=>{closed++;stop.abort();},
      get:async (path,signal)=>{
        if(path==='/api/states/sensor.bratbot_live_view_status')
          return {json:async()=>({entity_id:'sensor.bratbot_live_view_status',
            state:live?'video_received':'idle',attributes:{streaming:live}})};
        assert.equal(path,'/api/camera_proxy_stream/camera.bratbot_live_view');reads++;
        const body=(async function*(){
          yield jpeg(1);yield jpeg(1);await wait(8);yield jpeg(2);
          await wait(1000,null,{signal});
        })();
        return {headers:new Headers({'content-type':'multipart/x-mixed-replace; boundary=frame'}),body};
      }
    });
    const result=homeVideo(stop.signal,{linked:async()=>true,login});
    if(!live){await assert.rejects(result,{code:'NOT_READY'});assert.equal(reads,0);}
    else{
      const c=await result;
      const f=await c.next(stop.signal);
      assert.equal(f.sequence,2);assert.equal(f.frame.mimeType,'image/jpeg');c.close();
      assert.equal(reads,1);
    }
    assert.equal(closed,1);
  }
});
test('MCP reports no image on unlinked camera and does not echo viewer errors',async()=>{
  const c=windowsCamera({linked:async()=>false,open:async()=>{throw new Error('private-data');}});
  assert.equal((await c.status()).registered,false);
  const r=cameraReply(await c.frame(new AbortController().signal));
  assert.equal(r.isError,true);assert.doesNotMatch(JSON.stringify(r),/private-data/);
  assert.equal(r.content.filter(i=>i.type==='image').length,0);c.close();
});
test('panel rejects direction before video, in demo, after stale view and after one tap',async()=>{
  for(const [demo,canTurn] of [[true,true],[false,true],[false,undefined],[false,false]]){
    const controller=new AbortController();
    let time=5,turns=0,sent=false,ready;
    const emitted=new Promise(res=>{ready=res;});
    const ui=panel({demo,emit:x=>{if(x.kind==='frame')ready();},
      now:()=>time,turn:async dir=>{assert.equal(dir,'right');turns++;},
      open:async()=>({canTurn,next:async cancel=>{
        if(sent)return wait(5000,null,{signal:cancel});
        sent=true;return {sequence:1,capturedAt:new Date().toISOString(),
          frame:{mimeType:'image/png',data:'iVBORw0KGgo'}};
      },close:()=>controller.abort()})});
    ui('left');const opened=ui('start');await emitted;
    if(demo)await ui('right');
    time+=3000;await ui('left');assert.equal(turns,0);
    time=10;await ui('right');await ui('right');assert.equal(turns,!demo&&canTurn?1:0);
    ui('close');await opened;assert.ok(controller.signal.aborted);
  }
});
test('explicit in-sight mode never opens a camera and cannot send expired or repeated taps',async()=>{
  let taps=0,opens=0,clock=100;
  const ui=panel({demo:false,inSight:true,emit:()=>{},now:()=>clock,open:()=>opens++,
    turn:async(op,signal)=>{signal.throwIfAborted();assert.equal(op,'left');taps++;
      return {delivery:{attempted:false}};}});
  ui('right');await ui('start');clock+=30001;ui('right');assert.equal(taps,0);
  ui('stop');await ui('start');await ui('left');await ui('start');ui('right');
  ui('close');assert.equal(opens,0);assert.equal(taps,1);
});
test('late viewer cannot deliver frames after Stop',async()=>{
  let resolve,closed=0;
  const ui=panel({demo:false,emit:x=>assert.notEqual(x.kind,'frame'),
    open:()=>new Promise(r=>{resolve=r;})});
  const opening=ui('start');ui('stop');resolve({close(){closed++;}});
  await opening;assert.equal(closed,1);ui('close');
});
