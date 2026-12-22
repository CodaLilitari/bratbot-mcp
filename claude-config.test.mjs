import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {configure,entries,findConfig,listed,readiness} from './claude-config.mjs';
import {runtime} from './runtime.mjs';
import {localVoices} from './native/synthesize.mjs';

const name='claude_desktop_config.json';
async function folder(t){
  const path=await mkdtemp(join(tmpdir(),'bratbot-claude-'));
  t.after(()=>rm(path,{recursive:true,force:true}));
  return path;
}

test('install and remove touch only Bratbot entries and keep the previous file',async t=>{
  const path=join(await folder(t),name);
  const other={command:'node',args:['other.mjs'],env:{KEY:'PRIVATE'}};
  const original='\uFEFF'+JSON.stringify({mcpServers:{other},preferences:{theme:'dark'}});
  await writeFile(path,original);
  assert.deepEqual(await listed(path),{bratbot:[],others:['other'],drive:false});
  const first=await configure(path,'install',{node:'node.exe'});
  assert.equal(first.changed,true);
  assert.equal(await readFile(first.backup,'utf8'),original);
  const saved=JSON.parse(await readFile(path,'utf8'));
  assert.deepEqual(saved,{mcpServers:{other,...entries(false,'node.exe')},preferences:{theme:'dark'}});
  assert.deepEqual(await listed(path),{bratbot:['bratbot'],others:['other'],drive:false});
  assert.equal((await configure(path,'install',{node:'node.exe'})).changed,false);
  await configure(path,'install',{node:'node.exe',status:true});
  assert.deepEqual((await listed(path)).bratbot,['bratbot','bratbot-status']);
  // Driving is a separate choice. Only the talking entry can ask, and a plain install turns it off again.
  await configure(path,'install',{node:'node.exe',status:true,drive:true});
  assert.equal((await listed(path)).drive,true);
  const {bratbot,'bratbot-status':reader}=JSON.parse(await readFile(path,'utf8')).mcpServers;
  assert.deepEqual([bratbot.args.filter(arg=>/drive|supervised/.test(arg)),reader.args.some(arg=>/drive/.test(arg))],[['--ask-to-drive'],false]);
  await configure(path,'install',{node:'node.exe'});
  assert.equal((await listed(path)).drive,false);
  await configure(path,'remove');
  assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{mcpServers:{other},preferences:{theme:'dark'}});
  assert.deepEqual((await readdir(dirname(path))).sort(),[name,name+'.previous']);
});

test('a file that cannot be understood is left exactly as it was',async t=>{
  const path=join(await folder(t),name);
  for(const text of ['{"mcpServers": {','[]','null','{"mcpServers":[]}','{"mcpServers":"x"}']){
    await writeFile(path,text);
    await assert.rejects(configure(path,'install'),/Nothing was changed/);
    assert.equal(await readFile(path,'utf8'),text);
  }
  await assert.rejects(configure(path,'drive'),/Unknown action/);
  assert.deepEqual(await readdir(dirname(path)),[name]);
});

test('the file Claude Desktop reads is found in every known place',async t=>{
  const root=await folder(t);
  const env={APPDATA:join(root,'Roaming'),LOCALAPPDATA:join(root,'Local')};
  const classic=join(env.APPDATA,'Claude');
  const packaged=join(env.LOCALAPPDATA,'Packages','Claude_pzs8sxrjxfjjc','LocalCache','Roaming','Claude');
  const current=join(env.LOCALAPPDATA,'Claude-Data','claude_pzs8sxrjxfjjc');
  assert.equal(await findConfig(env),null);
  assert.equal(await findConfig({}),null);
  await mkdir(classic,{recursive:true});
  assert.equal(await findConfig(env),join(classic,name));
  await writeFile(join(classic,name),'');
  await mkdir(packaged,{recursive:true});
  assert.equal(await findConfig(env),join(classic,name));
  await writeFile(join(packaged,name),'{}');
  assert.equal(await findConfig(env),join(packaged,name));
  // Data left behind by another build does not count, and the current folder wins while it is empty.
  await mkdir(join(env.LOCALAPPDATA,'Claude-Data','claude_other'),{recursive:true});
  await mkdir(join(env.LOCALAPPDATA,'Packages','ClaudeTools_abc'),{recursive:true});
  assert.equal(await findConfig(env),join(packaged,name));
  await mkdir(current);
  assert.equal(await findConfig(env),join(current,name));
  assert.equal(await findConfig({LOCALAPPDATA:env.LOCALAPPDATA}),join(current,name));
});

test('an empty or missing file is a fresh start',async t=>{
  const root=await folder(t);
  const empty=join(root,name);
  await writeFile(empty,'');
  assert.equal((await configure(empty,'install')).changed,true);
  const created=await configure(join(root,'new.json'),'install');
  assert.deepEqual([created.changed,created.backup],[true,null]);
  assert.deepEqual(await listed(join(root,'new.json')),{bratbot:['bratbot'],others:[],drive:false});
  assert.ok((await readiness(true,{LOCALAPPDATA:root,USERPROFILE:root},async()=>false)).every(([,ok])=>ok===false));
});

// Start exactly what the file tells Claude Desktop to start, from another folder
// and with only the variables an MCP host passes on.
test('the written entries start servers that cannot move the robot, open a prompt or return sound',{timeout:20000},async t=>{
  const {Client}=runtime('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport}=runtime('@modelcontextprotocol/sdk/client/stdio.js');
  const {LOCALAPPDATA,SystemRoot,USERPROFILE,APPDATA}=process.env;
  const env=Object.fromEntries(Object.entries({LOCALAPPDATA,SystemRoot,USERPROFILE,APPDATA}).filter(([,v])=>v));
  for(const [server,{command,args}] of Object.entries(entries(true))){
    assert.doesNotMatch(args.join(' '),/drive|supervised/);
    const client=new Client({name:'config-check',version:'0.1.0'});
    await client.connect(new StdioClientTransport({command,args,env,cwd:tmpdir(),stderr:'ignore'}));
    t.after(()=>client.close());
    const {tools}=await client.listTools();
    const caps=(await client.callTool({name:'bratbot_capabilities',arguments:{}})).structuredContent;
    assert.equal(caps.physicalWrites,false);
    assert.equal(tools.some(tool=>/drive_and|turn/.test(tool.name)),false);
    if(server==='bratbot'){
      assert.equal(caps.browserSignIn,false);
      assert.equal(caps.audioReplies,false);
      assert.equal(caps.defaultVoice,localVoices?'red':'zira');
      assert.match(tools.find(tool=>tool.name==='bratbot_speak').inputSchema.properties.voice.description,/Default Red when installed/);
      assert.equal(caps.recentMemorySeconds,10);
      assert.equal(tools.some(tool=>tool.name==='bratbot_watch_and_listen'),false);
      const listen=tools.find(tool=>tool.name==='bratbot_listen');
      assert.equal('includeAudio' in listen.inputSchema.properties,false);
      assert.match(tools.find(tool=>tool.name==='bratbot_start_view').description,/never opens a browser/);
    }else{
      assert.deepEqual(tools.find(tool=>tool.name==='bratbot_connect').inputSchema.properties,{});
    }
  }
});
