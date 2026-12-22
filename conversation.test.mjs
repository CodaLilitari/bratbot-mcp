import test from 'node:test';
import assert from 'node:assert/strict';
import {launch} from './client.mjs';
import {listenTurn} from './native/conversation.mjs';
import {createPerception} from './native/perception.mjs';

test('conversation explicitly advertises robot audio and rejects invalid durations, targets and unowned calls',async t=>{
  const {call,client}=await launch('--conversation');
  t.after(()=>client.close());
  const {tools}=await client.listTools();
  const names=tools.map(t=>t.name);
  for(const n of ['bratbot_start_view','bratbot_speak','bratbot_listen','bratbot_look','bratbot_disconnect'])assert.ok(names.includes(n));
  assert.match(tools.find(tool=>tool.name==='bratbot_start_view').description,/browser consent on the PC/);
  assert.equal(names.includes('bratbot_turn'),false);
  const caps=(await call('bratbot_capabilities')).structuredContent;
  assert.equal(caps.microphone,true);
  assert.equal(caps.pcMicrophone,false);
  assert.deepEqual([caps.browserSignIn,caps.audioReplies,caps.inProgress],[true,true,null]);
  for(const args of [{seconds:0},{seconds:100},{seconds:4.5},{device:'elsewhere'},{includeAudio:'yes'},
    {voice:'unknown'},{speechGainDb:3.5},{speechGainDb:-13},{includeReview:true}]){
    const response=await call('bratbot_listen',args);
    assert.equal(response.isError,true);
    assert.equal(response.structuredContent,undefined);
  }
  const reply=await call('bratbot_listen',{seconds:4,includeAudio:true});
  assert.equal(reply.isError,true);
  assert.equal(reply.structuredContent.state,'not_live');
  assert.equal(reply.content.some(c=>c.type==='audio'),false);
  // Models often reach for text, the name that bratbot_speak uses.
  assert.equal((await call('bratbot_listen',{text:'Hello?',seconds:4})).structuredContent.state,'not_live');
  assert.match((await call('bratbot_listen',{text:'One.',cue:'Two.'})).content[0].text,/line once/);
  assert.ok((await call('bratbot_disconnect',{now:'yes'})).isError);
  assert.deepEqual((await call('bratbot_disconnect',{now:true})).structuredContent,
    {source:'windows-ha-mjpeg',sessionOpen:false});
});

test('a transcript-only host is never offered a recording and still gets a cancelled turn without one',async t=>{
  const {call,client}=await launch('--conversation',undefined,{memory:true,savedOnly:true,transcriptOnly:true});
  t.after(()=>client.close());
  const {tools}=await client.listTools();
  assert.equal(tools.some(tool=>tool.name==='bratbot_watch_and_listen'),false);
  assert.equal(tools.some(tool=>'includeAudio' in tool.inputSchema.properties),false);
  assert.ok((await call('bratbot_listen',{includeAudio:true})).isError);
  const caps=(await call('bratbot_capabilities')).structuredContent;
  assert.deepEqual([caps.browserSignIn,caps.audioReplies,caps.microphone],[false,false,true]);
  const stop=new AbortController();
  const audioBlock={type:'audio',mimeType:'audio/wav',data:Buffer.alloc(3244).toString('base64')};
  const camera={isOwnedLive:()=>true,listen:async()=>({state:'heard',callClosed:true,audioBlock})};
  await assert.rejects(listenTurn(camera,{seconds:3,includeAudio:true},stop.signal,async()=>{
    stop.abort();throw Error('PRIVATE');
  }),{name:'AbortError'});
});

test('one explicit turn keeps its frame sample through slow transcription while the ring expires',async()=>{
  for(const [includeReview,includeAudio,drop] of [[true,true,false],[true,false,false],[true,true,true],[false,false,false]]){
    let time=20000,owned=true;
    const p=createPerception({now:()=>time,continuous:false});
    const frame={data:'/9j/2Q==',mimeType:'image/jpeg',width:864,height:480};
    for(let n=1;n<=3;n++)p.memory.pushFrame({sequence:n,capturedAt:time-3000+1000*n,frame});
    const audioBlock={type:'audio',mimeType:'audio/wav',data:Buffer.alloc(96044).toString('base64')};
    const camera={isOwnedLive:()=>owned,listen:async()=>({state:'heard',callClosed:true,replyMs:3000,
      replyTiming:'after_hangup',replyEndMs:time,audioBlock})};
    const result=await listenTurn(camera,{seconds:3,includeReview,includeAudio},new AbortController().signal,async()=>{
      time+=12500;
      if(drop){owned=false;p.memory.clear()}
      return 'hello';
    },undefined,p);
    assert.equal(result.content.filter(c=>c.type==='image').length,includeReview&&!drop?3:0);
    assert.equal(result.content.filter(c=>c.type==='audio').length,includeAudio&&!drop?1:0);
    assert.equal(result.structuredContent.review?.audio.length??0,includeAudio&&!drop?1:0);
    assert.doesNotMatch(JSON.stringify(result.structuredContent),/\/9j|AAAA/);
    assert.equal((await p.review(camera,{audio:true})).isError,true);
    p.memory.clear();
  }
});
