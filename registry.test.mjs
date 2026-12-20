import test from 'node:test';
import assert from 'node:assert/strict';
import {checkRegistry,camera,sensor,start,stop} from './native/registry.mjs';
import {demoSource} from './native/demo.mjs';

function mock(change=()=>{}){
  const seen=[];
  let closed=false;
  class Socket{
    constructor(url){
      assert.equal(url,'ws://127.0.0.1:18123/api/websocket');
      this.reply({type:'auth_required'});
    }
    reply(value){queueMicrotask(()=>this.onmessage?.({data:JSON.stringify(value)}));}
    send(payload){
      const msg=JSON.parse(payload);
      if(msg.type==='auth'){
        assert.equal(msg.access_token,'example');
        this.reply({type:'auth_ok'});
        return;
      }
      assert.equal(msg.type,'config/entity_registry/get');
      seen.push(msg.entity_id);
      const result={entity_id:msg.entity_id,platform:'ecovacs_live',disabled_by:null,
        device_id:'robot',config_entry_id:'entry'};
      if(msg.id===2)change(result);
      this.reply({type:'result',id:msg.id,success:true,result});
    }
    close(){closed=true;}
  }
  return {Socket,seen,closed:()=>closed};
}
test('authorized registry reads only four exact entities on one device and entry',async()=>{
  const m=mock();
  assert.equal(await checkRegistry('example',AbortSignal.timeout(1000),m.Socket),true);
  assert.deepEqual(m.seen,[camera,sensor,start,stop]);
  assert.ok(m.closed());
});
test('reject mismatched, disabled and missing entities before opening video',async()=>{
  for(const field of ['platform','device_id','config_entry_id','disabled_by','entity_id']){
    const m=mock(row=>{row[field]='other';});
    assert.equal(await checkRegistry('example',AbortSignal.timeout(1000),m.Socket),false);
    assert.equal(m.seen.length,2);
    assert.ok(m.closed());
  }
});
test('the local demo advances and closes without a robot or camera provider',async()=>{
  const signal=AbortSignal.timeout(2000);
  const view=await demoSource(signal);
  const first=await view.next(signal),second=await view.next(signal);
  assert.equal(view.canTurn,false);
  assert.equal(first.frame.mimeType,'image/png');
  assert.notEqual(first.frame.data,second.frame.data);
  assert.equal(view.close(),true);
  await assert.rejects(view.next(signal),{name:'AbortError'});
});
