import test from 'node:test';
import assert from 'node:assert/strict';
import {launch} from './client.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {runtime} from './runtime.mjs';

for (const mode of ['--offline','--fixture','--read-only','--windows-view']){
  test('MCP end-to-end '+mode, {timeout:15000},async t=>{
    const {client,call}=await launch(mode);
    t.after(()=>client.close());
    const {tools}=await client.listTools();
    const names=tools.map(t=>t.name);
    const camera=['--windows-view'].includes(mode);
    const ownerMode=mode==='--read-only';
    assert.equal(names.includes('bratbot_connect'),ownerMode);
    assert.equal(names.includes('bratbot_read'),mode==='--fixture'||mode==='--read-only');
    assert.equal(names.length,mode==='--offline'?2:mode==='--fixture'?6:mode==='--windows-view'?7:8);
    assert.equal(names.includes('bratbot_speak'),mode==='--windows-view');
    assert.equal(names.includes('bratbot_listen'),false);
    assert.equal(names.includes('bratbot_start_view'),mode==='--windows-view');
    if(mode==='--windows-view'){
      const speech=tools.find(t=>t.name==='bratbot_speak');
      assert.equal(speech.annotations.readOnlyHint,false);
      assert.equal(speech.annotations.openWorldHint,true);
      const {properties,required}=speech.inputSchema;
      assert.deepEqual(Object.keys(properties),['text','speechGainDb','voice']);
      assert.deepEqual(required,['text']);
      assert.deepEqual(properties.voice.enum,['coda','lily','red','zira']);
      assert.match(properties.voice.description,/Default Coda when installed/);
      assert.equal(properties.speechGainDb.minimum,-12);
      assert.equal(properties.speechGainDb.maximum,3);
      assert.ok((await call('bratbot_speak',{text:'private',url:'other'})).isError);
      assert.ok((await call('bratbot_speak',{text:'a'.repeat(241)})).isError);
      const offline=await call('bratbot_speak',{text:'private'});
      assert.equal(offline.isError,true);
      assert.equal(offline.structuredContent.state,'not_live');
      assert.doesNotMatch(JSON.stringify(offline),/private/);
      const start=tools.find(t=>t.name==='bratbot_start_view');
      assert.equal(start.annotations.readOnlyHint,false);
      assert.deepEqual(start.inputSchema.properties,{});
      assert.ok((await call('bratbot_start_view',{entity_id:'another'})).isError);
      assert.equal((await call('bratbot_disconnect')).structuredContent.sessionOpen,false);
    }
    assert.equal(names.includes('bratbot_look'),camera);
    assert.equal(names.includes('bratbot_camera_status'),camera);
    assert.equal(names.includes('bratbot_turn'),false);
    assert.equal(names.includes('bratbot_drive_status'),ownerMode);
    assert.equal(names.includes('bratbot_rehearse_turn'),mode==='--fixture');
    const caps=(await call('bratbot_capabilities')).structuredContent;
    assert.equal(caps.physicalWrites,false);
    assert.equal(caps.camera,camera);
    assert.equal(caps.audio,false);
    assert.equal(caps.microphone,false);
    assert.equal(caps.speechOutput,mode==='--windows-view');
    assert.equal(caps.sessionOpen,mode==='--fixture');
    const plan=await call('bratbot_preview',{action:'left'});
    assert.equal(plan.structuredContent.physicalCommandSent,false);
    assert.deepEqual(plan.structuredContent.dispatch.body,{act:'turnLeft',a:90});
    assert.equal(plan.structuredContent.sdkDispatch.body.act,'SpinLeft');
    assert.equal(plan.structuredContent.ct,'m');
    assert.equal(plan.structuredContent.liveTransportVerified,false);
    assert.ok((await call('bratbot_preview',{action:'left',send:true})).isError);
    assert.ok((await call('bratbot_preview',{action:'navigate'})).isError);
    assert.ok((await call('bratbot_preview',{action:'unsafe'})).isError);
    const stopDrive=await call('bratbot_preview',{action:'stop_drive'});
    const stopTask=await call('bratbot_preview',{action:'stop_task'});
    assert.equal(stopDrive.structuredContent.dispatch.name,'move');
    assert.deepEqual(stopDrive.structuredContent.dispatch.body,{act:'stop'});
    assert.equal(stopTask.structuredContent.dispatch.name,'clean');
    if(camera){
      const view=tools.find(t=>t.name==='bratbot_look');
      assert.equal(view.annotations.readOnlyHint,true);
      assert.equal(view.inputSchema.additionalProperties,false);
      assert.deepEqual(view.inputSchema.properties,{});
      assert.ok((await call('bratbot_look',{serial:'other'})).isError);
      assert.ok((await call('bratbot_camera_status',{url:'other'})).isError);
    }
    if(mode==='--fixture'){
      for(const [scenario,angle] of [['stop',1.8],['obstacle',1.8],['disconnect',4.5]]){
        const turn=(await call('bratbot_rehearse_turn',{direction:'left',scenario})).structuredContent;
        assert.equal(turn.turnDegrees,angle);
        assert.equal(turn.moving,false);
        assert.equal(turn.physicalCommandSent,false);
        assert.equal(turn.displacementMm,0);
      }
      assert.equal((await call('bratbot_position')).structuredContent.available,false);
      const state=(await call('bratbot_read')).structuredContent;
      assert.equal(state.source,'synthetic-test');
      assert.equal(state.simulated,true);
      assert.equal(state.hardware,'0.0.1');
      assert.equal(state.charge,'charging');
      assert.equal((await call('bratbot_position')).structuredContent.pose.x,0);
      assert.equal((await call('bratbot_snapshot')).structuredContent.battery,83);
      const next=(await call('bratbot_read',{positionOnly:true})).structuredContent;
      assert.deepEqual(next.results,{GetPosition:'response'});
      assert.equal(next.outcome,'complete');
      assert.equal(next.pose.x,0);
      assert.ok((await call('bratbot_read',{positionOnly:true,drive:true})).isError);
    }
    if(mode==='--read-only'){
      assert.ok((await call('bratbot_drive_status')).isError);
      assert.ok((await call('bratbot_connect',{savedOnly:'no'})).isError);
      assert.ok((await call('bratbot_read')).isError);
      assert.ok((await call('bratbot_connect',{unexpected:true})).isError);
      assert.equal((await call('bratbot_disconnect')).structuredContent.sessionOpen,false);
    }
  });
}

test('the separate operator-present MCP exposes a one-use button only for an explicit launch window',async t=>{
  await assert.rejects(launch('--supervised'),/expiry/);
  const end=Date.now()+50000;
  const {client,call}=await launch('--supervised',end);
  t.after(()=>client.close());
  const {tools}=await client.listTools();
  const tap=tools.find(tool=>tool.name==='bratbot_turn');
  assert.equal(tap.annotations.readOnlyHint,false);
  assert.deepEqual(tap.inputSchema.properties.direction.enum,['left','right']);
  assert.equal(tap.inputSchema.additionalProperties,false);
  const caps=(await call('bratbot_capabilities')).structuredContent;
  assert.equal(caps.expiresAt,end);
  assert.equal(caps.singleUse,true);
  assert.equal(caps.camera,false);
  assert.equal(caps.spent,false);
  assert.equal(caps.sessionOpen,false);
  assert.equal(caps.holdMs,150);
  assert.deepEqual(caps.holdOptionsMs,[150,300]);
  assert.deepEqual(tap.inputSchema.required,['direction']);
  assert.deepEqual(tap.inputSchema.properties.holdMs.anyOf.map(option=>option.const),caps.holdOptionsMs);
  const right=(await call('bratbot_preview',{action:'right'})).structuredContent;
  assert.deepEqual(right.dispatch.body,{act:'turnRight',a:90});
  assert.equal(right.physicalCommandSent,false);
});

test('the server refuses unknown, repeated and misplaced options before it opens a connection',{timeout:30000},async()=>{
  const server=fileURLToPath(new URL('./server.mjs',import.meta.url));
  for(const args of [['--fixture','--memory'],['--offline','--saved-only'],['--read-only','--memory'],
    ['--windows-view','--memory'],['--windows-view','--transcript-only'],['--conversation','--memory','--memory'],
    ['--conversation','--drive'],['--conversation','--voice=other'],['--conversation','--voice'],
    ['--windows-view','--voice=red','--voice=coda'],['--read-only','--voice=red'],['--conversation','--saved-only','extra'],['--supervised','1'],['--other']])
    await assert.rejects(promisify(execFile)(process.execPath,[server,...args],{timeout:15000,windowsHide:true}),
      {code:2},args.join(' '));
  for(const options of [{memory:true},{transcriptOnly:true}])
    await assert.rejects(launch('--windows-view',undefined,options),/conversation mode/);
});

test('a saved-only telemetry host cannot ask for a sign-in window',async t=>{
  const {client,call}=await launch('--read-only',undefined,{savedOnly:true});
  t.after(()=>client.close());
  const connect=(await client.listTools()).tools.find(tool=>tool.name==='bratbot_connect');
  assert.deepEqual(connect.inputSchema.properties,{});
  assert.match(connect.description,/Never opens a sign-in window/);
  assert.ok((await call('bratbot_connect',{savedOnly:false})).isError);
});

test('observation client prints changes without home coordinates',async()=>{
  const probe=fileURLToPath(new URL('./probe.mjs',import.meta.url));
  const {stdout}=await promisify(execFile)(process.execPath,[probe,'--fixture','--observe'],
    {timeout:15000,windowsHide:true});
  const events=stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.equal(events.length,8);
  assert.ok(events.every(e=>e.source==='synthetic-test'&&e.simulated));
  assert.ok(events.slice(1,-1).every(e=>e.samePose&&!e.coordinatesChanged&&!e.headingChanged));
  assert.equal(events.at(-1).outcome,'complete');
  assert.doesNotMatch(stdout,/"(?:x|y|angle|pose|charger|account|token|uid)"\s*:/);
});

test('every Codex example starts with exactly the options it lists',async()=>{
  const {Client}=runtime('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport}=runtime('@modelcontextprotocol/sdk/client/stdio.js');
  const text=readFileSync(new URL('./codex.example.toml',import.meta.url),'utf8');
  const entries=[...text.matchAll(/^\[mcp_servers\.(\w+)\]\n(?:\w.*\n)*?args = \[(.*)\]\n(?:\w.*\n)*?enabled = (\w+)$/gm)];
  assert.deepEqual(entries.map(([,name,,enabled])=>[name,enabled]),[['bratbot_demo','false'],['bratbot_status','false'],['bratbot','false']]);
  const expected={bratbot_demo:'bratbot_rehearse_turn',bratbot_status:'bratbot_connect',bratbot:'bratbot_ask_to_drive'};
  for(const [,name,args] of entries){
    const [,...options]=[...args.matchAll(/'([^']*)'/g)].map(([,option])=>option);
    const client=new Client({name:'test',version:'1'});
    await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./server.mjs',import.meta.url)),...options],
      env:{LOCALAPPDATA:process.env.LOCALAPPDATA,SystemRoot:process.env.SystemRoot??''},stderr:'ignore'}));
    try{assert.ok((await client.listTools()).tools.some(tool=>tool.name===expected[name]),name);}
    finally{await client.close();}
  }
});
