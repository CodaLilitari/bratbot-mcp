import test from 'node:test';
import assert from 'node:assert/strict';
import {launch} from './client.mjs';

test('conversation explicitly advertises robot audio and rejects invalid durations, targets and unowned calls',async t=>{
  const {call,client}=await launch('--conversation');
  t.after(()=>client.close());
  const {tools}=await client.listTools();
  const names=tools.map(t=>t.name);
  for(const n of ['bratbot_start_view','bratbot_speak','bratbot_listen','bratbot_look','bratbot_disconnect'])assert.ok(names.includes(n));
  assert.equal(names.includes('bratbot_turn'),false);
  const caps=(await call('bratbot_capabilities')).structuredContent;
  assert.equal(caps.microphone,true);
  assert.equal(caps.pcMicrophone,false);
  for(const args of [{seconds:0},{seconds:100},{seconds:4.5},{device:'elsewhere'},{includeAudio:'yes'}]){
    const response=await call('bratbot_listen',args);
    assert.equal(response.isError,true);
    assert.equal(response.structuredContent,undefined);
  }
  const reply=await call('bratbot_listen',{seconds:4,includeAudio:true});
  assert.equal(reply.isError,true);
  assert.equal(reply.structuredContent.state,'not_live');
  assert.equal(reply.content.some(c=>c.type==='audio'),false);
  await call('bratbot_disconnect');
});
