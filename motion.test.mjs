import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {compareFrames,motionPython as python} from './native/motion.mjs';

// Synthetic JPEGs only. Generate them once and keep them in memory.
if(process.env.BRATBOT_TEST_MOTION!=='1'){
  test.skip('OpenCV motion tests require Setup-Motion.ps1',()=>{});
}else{
const images=JSON.parse(execFileSync(python,['-I','-B','-c',`
import base64, json, cv2, numpy as np
cv2.setNumThreads(1)
rng = np.random.default_rng(7)
def texture(h,w):
    return cv2.GaussianBlur(rng.integers(0,256,(h,w),dtype=np.uint8),(5,5),0)
def shift(a,x,y):
    return cv2.warpAffine(a,np.float32([[1,0,x],[0,1,y]]),a.shape[::-1])
def jpeg(a):
    return base64.b64encode(cv2.imencode(".jpg",a)[1]).decode("ascii")
background = texture(240,400)
patch = texture(84,100)
blank = np.full_like(background,128)
def place(bg,x,y):
    frame = bg.copy()
    frame[y:y+84,x:x+100] = patch
    return frame
pan = shift(background,6,-4)
edge = place(background,295,80)
flat = background.copy()
flat[80:164,120:220] = 128
large = texture(800,1280)
print(json.dumps({k:jpeg(v) for k,v in dict(
  background=background, pan=pan, blank=blank, other=texture(240,400),
  start=place(background,120,80), end=place(pan,133,85),
  flat=flat, flatEnd=shift(flat,6,-4),
  solo=place(blank,120,80), soloEnd=place(blank,126,76),
  edge=edge, gone=shift(edge,12,0), large=large, largeEnd=shift(large,-12,8)
).items()}))
`],{timeout:6000,windowsHide:true,maxBuffer:4*1024*1024,encoding:'utf8'}));
const frame=(name,sequence=1)=>({
  sequence,atMs:1000+sequence*250,mimeType:'image/jpeg',data:images[name],
  width:name.startsWith('large')?1280:400,height:name.startsWith('large')?800:240
});
const region={x:120/400,y:80/240,width:100/400,height:84/240};
function near(actual,expected,tolerance=0.6){
  assert.ok(Number.isFinite(actual)&&Math.abs(actual-expected)<tolerance,
    `Expected ${expected} ± ${tolerance}, got ${actual}`);
}

test('median background flow uses signed original pixels, including after resizing',async()=>{
  for(const [a,b,dx,dy] of [['background','pan',6,-4],['large','largeEnd',-12,8]]){
    const out=await compareFrames(frame(a),frame(b,2));
    assert.equal(out.elapsedMs,250);
    assert.equal(out.firstSequence,1);
    assert.equal(out.lastSequence,2);
    assert.equal(out.track,null);
    assert.equal(out.background.reliable,true);
    near(out.background.dxPx,dx);
    near(out.background.dyPx,dy);
    assert.ok(out.localMotion.assessed&&out.localMotion.movingFraction<0.03);
    assert.ok(JSON.stringify(out).length<2048);
  }
});

test('track update distinguishes image shift and residual movement',async()=>{
  const out=await compareFrames(frame('start'),frame('end',2),{region});
  assert.equal(out.track.reliable,true,JSON.stringify(out));
  near(out.background.dxPx,6);
  near(out.background.dyPx,-4);
  near(out.track.dxPx,13);
  near(out.track.dyPx,5);
  near(out.track.relativeDxPx,7);
  near(out.track.relativeDyPx,9);
  near(out.track.region.x,133/400,0.005);
  near(out.track.region.y,85/240,0.005);
  assert.equal(out.track.region.width,region.width);
  assert.ok(out.localMotion.movingFeatures>10);
  assert.ok(out.localMotion.movingFraction>0.05);
});

test('unselected motion also counts residual feature shifts',async()=>{
  const out=await compareFrames(frame('start'),frame('end',2));
  near(out.background.dxPx,6);
  near(out.background.dyPx,-4);
  assert.ok(out.localMotion.assessed&&out.localMotion.movingFeatures>=5,JSON.stringify(out));
});

test('a featureless view or a scene cut gives unknown motion',async()=>{
  for(const [a,b] of [['blank','blank'],['background','other']]){
    const out=await compareFrames(frame(a),frame(b,2),{region});
    for(const stat of [out.background,out.track]){
      assert.equal(stat.reliable,false);
      assert.equal(stat.dxPx,null);
      assert.equal(stat.dyPx,null);
    }
    assert.equal(out.track.region,null);
    assert.equal(out.localMotion.assessed,false);
    assert.equal(out.localMotion.movingFraction,null);
  }
});

test('the selected area is lost if its shifted box leaves the frame',async()=>{
  const out=await compareFrames(frame('edge'),frame('gone',2),{region:{...region,x:295/400}});
  assert.equal(out.track.reliable,false);
  assert.equal(out.track.reason,'out_of_view');
  assert.equal(out.track.region,null);
  assert.equal(out.track.relativeDxPx,null);
});

test('background and selected area can fail independently',async()=>{
  for(const name of ['flat','flatEnd']){
    const flat=await compareFrames(frame('flat'),frame(name,2),{region});
    assert.equal(flat.background.reliable,true);
    assert.equal(flat.track.reliable,false,JSON.stringify(flat));
    assert.equal(flat.track.region,null);
  }
  const solo=await compareFrames(frame('solo'),frame('soloEnd',2),{region});
  assert.equal(solo.background.reliable,false,JSON.stringify(solo));
  assert.equal(solo.track.reliable,true);
  near(solo.track.dxPx,6);
  near(solo.track.dyPx,-4);
  assert.equal(solo.track.relativeDxPx,null);
  assert.equal(solo.localMotion.assessed,false);
});

test('matching static frames are measurable if textured, unlike a blank frame',async()=>{
  const out=await compareFrames(frame('background'),frame('background',2),{region});
  assert.equal(out.background.reliable,true);
  assert.equal(out.track.reliable,true);
  near(out.track.dxPx,0);
  near(out.track.dyPx,0);
  assert.equal(out.localMotion.movingFeatures,0);
});

test('oversized data, wrong geometry, stale frames, malformed JPEG and invalid boxes fail closed',async()=>{
  const a=frame('background'), b=frame('pan',2);
  for(const error of [{data:'A'.repeat(3200004)},{sequence:a.sequence},{atMs:0},
    {width:401},{height:2161},{mimeType:'image/png'}])
    await assert.rejects(compareFrames(a,{...b,...error}));
  for(const error of [{x:0.9},{width:0},{height:-0.1},{y:NaN}])
    await assert.rejects(compareFrames(a,b,{region:{...region,...error}}),RangeError);
  await assert.rejects(compareFrames(a,{...b,data:'AAAA'}),/invalid JPEG/);
  await assert.rejects(compareFrames({...a,width:401},{...b,width:401}),/invalid JPEG/);
});

test('pre-cancellation and active cancellation discard frames',async()=>{
  const a=frame('background'), b=frame('pan',2);
  await assert.rejects(compareFrames(a,b,{signal:AbortSignal.abort()}),{name:'AbortError'});
  const controller=new AbortController();
  const pending=compareFrames(a,b,{signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
});
}
