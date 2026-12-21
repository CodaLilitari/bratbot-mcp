import test from 'node:test';
import assert from 'node:assert/strict';
import {launch} from './client.mjs';
import {createPerception} from './native/perception.mjs';
import {setImmediate as next} from 'node:timers/promises';
const camera={isOwnedLive:()=>true};
const push=(p,n,at)=>p.memory.pushFrame({sequence:n,capturedAt:at,frame:{mimeType:'image/jpeg',
  data:Buffer.from([255,216,n,255,217]).toString('base64'),width:864,height:480}});

test('opt-in MCP permits only the correct tools and rejects a missing owned session',async()=>{
  for(const [mode,memory] of [['--conversation',false],['--conversation',true],['--conversation-drive',true]]){
    const {call,client}=await launch(mode,undefined,{memory});
    try{
      const tools=(await client.listTools()).tools.map(x=>x.name);
      for(const tool of ['watch','watch_and_listen','track','motion'])
        assert.equal(tools.includes('bratbot_'+tool),memory);
      assert.equal(tools.includes('bratbot_drive_and_observe'),memory&&mode==='--conversation-drive');
      if(memory){
        assert.equal((await call('bratbot_watch')).structuredContent.state,'owned_view_required');
        assert.equal((await call('bratbot_watch_and_listen',{seconds:11})).isError,true);
        assert.equal((await call('bratbot_track',{region:{x:.9,y:0,width:.3,height:.4}})).isError,true);
        if(mode==='--conversation-drive'){
          assert.equal((await call('bratbot_drive_and_observe',{supervised:true,cue:'test',direction:'forward'})).isError,true);
          assert.equal((await call('bratbot_capabilities')).structuredContent.spent,false);
        }
      }
    }finally{await client.close()}
  }
});
test('review separates image payloads from metadata and never supplies unauthorised or stale media',async()=>{
  let t=16000;
  const p=createPerception({now:()=>t,continuous:false,compare:async (a,b,o)=>({region:o.region,dx:8})});
  push(p,1,15000);push(p,2,16000);
  assert.equal((await p.review({isOwnedLive:()=>false})).isError,true);
  const reply=await p.review(camera,{audio:true});
  assert.equal(reply.content.length,3);
  assert.deepEqual(reply.structuredContent.audio,[]);
  assert.ok(!JSON.stringify(reply.structuredContent).includes('base64'));
  assert.equal(reply.structuredContent.frames[0].data,undefined);
  assert.equal((await p.review(camera,{measure:true})).structuredContent.dx,8);
  t+=2500;assert.equal((await p.review(camera)).isError,true);p.memory.clear();
});
test('diagnostics preserve stop feedback and discard an observation on loss of ownership',async()=>{
  let t=100000;
  const p=createPerception({now:()=>t,continuous:false,compare:async()=>({pixels:1})});
  const raw={content:[{type:'text',text:'reported'}],structuredContent:{drive:{attempted:true,stopResponses:2}}};
  for(const lost of [false,true]){
    push(p,3,t-300);
    const b=p.evidence();b.onDispatch();t+=700;push(p,4,t);
    if(lost)p.memory.clear();
    const r=await b.finalize(raw,camera);
    assert.equal(r.structuredContent.drive.stopResponses,2);
    assert.equal(r.content.length,lost?1:4);
    if(!lost)assert.equal(r.structuredContent.observation.change.pixels,1);
    p.memory.clear();
  }
});
test('slow background work never queues or survives a cleared session',async()=>{
  let count=0,t=10000,go;
  const p=createPerception({now:()=>t,compare:async()=>{count++;await new Promise(r=>go=r);return {dx:10}}});
  push(p,1,t-100);push(p,2,t);await next();assert.equal(count,1);
  t+=1600;push(p,3,t);await next();assert.equal(count,1);
  p.memory.clear();go();await next();
  push(p,4,t);assert.equal((await p.review(camera)).structuredContent.latestMotion,null);
  p.memory.clear();
});
