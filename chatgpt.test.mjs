import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chatGPTClient,callbacks,pairing} from './remote-pairing.mjs';
import {checkHost,connectorFilter,postcard,visitor} from './chatgpt.mjs';
import {webApp} from './remote.mjs';
import {runtime} from './runtime.mjs';

const {Client}=runtime('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport}=runtime('@modelcontextprotocol/sdk/client/streamableHttp.js');
const prefixes=[{ipv4Prefix:'192.0.2.0/24'},{ipv6Prefix:'2001:db8::/48'}];
const from=connectorFilter({prefixes});
const headers={'X-Forwarded-For':'192.0.2.2'};
const _meta={'openai/session':'test-visit-1'};
const folder=t=>{
  const dir=mkdtempSync(join(tmpdir(),'bratbot-gpt-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'pair.json');
};
test('address filters require the OpenAI connector feed and the pinned ChatGPT client',async()=>{
  assert.ok(from('192.0.2.8')&&from('2001:db8::1'));
  for(const ip of ['203.0.113.8','160.79.104.2','127.0.0.1',undefined])assert.equal(from(ip),false);
  for(const bad of [[],[{}],[{ipv4Prefix:'0.0.0.0/0'}],[{ipv6Prefix:'::/0'}]])assert.throws(()=>connectorFilter({prefixes:bad}));
  const serve=doc=>async url=>({ok:true,json:()=>url===chatGPTClient.client_id?doc:{prefixes}});
  const good={...chatGPTClient,token_endpoint_auth_methods_supported:['none']};
  assert.ok((await checkHost(serve(good)))('192.0.2.1'));
  await assert.rejects(checkHost(serve({...good,redirect_uris:callbacks})));
  await assert.rejects(checkHost(async()=>{throw Error('offline');}));
});
test('the test card is synthetic, locks every real tool and never discloses its side as text',async()=>{
  let time=10;
  const seen=[];
  const device={call:async params=>seen.push(params),close:async options=>seen.push(options)};
  const card=postcard('left','teststamp'),v=visitor({device,card,now:()=>time});
  const call=(name,args={})=>v.call({name:'bratbot_'+name,arguments:args,_meta});
  assert.throws(()=>v.openVisit());
  assert.equal((await v.call({name:'bratbot_postcard'})).isError,true);
  assert.equal(v.invitation(),null);
  assert.notEqual(card.data,postcard('right','teststamp').data);
  const {content}=await call('postcard');
  assert.match(content[0].text,/Test only.*teststamp/);
  assert.doesNotMatch(content[0].text,/left|right/i);
  assert.equal(content[1].mimeType,'image/png');
  for(const op of ['drive_setup','look','start_view','speak','listen','ask_to_drive','drive','send_home','disconnect','openVisit'])
    assert.equal((await call(op)).isError,true);
  assert.deepEqual(seen,[]);
  const until=v.openVisit();
  assert.equal(v.invitation(),'teststamp');
  for(const name of ['bratbot_postcard','bratbot_start_view','bratbot_look','bratbot_drive']){
    assert.equal((await v.call({name,_meta:{'openai/session':'another'}})).isError,true);
    assert.equal((await v.call({name})).isError,true);
  }
  assert.throws(()=>v.openVisit());
  assert.match((await call('postcard')).content[0].text,/Live visit/);
  await call('speak',{voice:'red',text:'Hello'});
  await call('ask_to_drive',{name:'fake'});
  assert.equal((await call('connect')).isError,true);
  time=until;
  assert.equal((await call('drive')).isError,true);
  await v.close();
  assert.deepEqual(seen,[{name:'bratbot_speak',arguments:{text:'Hello',voice:'lily'}},
    {name:'bratbot_ask_to_drive',arguments:{name:'Lily (ChatGPT)'}},{disconnect:true}]);
});

test('ChatGPT OAuth, a real local MCP client and a dry run with no device calls',async t=>{
  const server=createServer(),file=folder(t),bratbot=visitor();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{server.close();server.closeAllConnections();await bratbot.close();});
  const base='http://127.0.0.1:'+server.address().port+'/',resource=base+'mcp';
  const pair=pairing({resource,file,chatGPT:true});
  server.on('request',webApp({base,pair,bratbot,from}));
  const get=(path,init={})=>fetch(base+path,{headers,redirect:'manual',...init});
  const post=(path,body,via=headers)=>get(path,{method:'POST',headers:via,body:new URLSearchParams(body)});
  const client_id=chatGPTClient.client_id,redirect_uri=chatGPTClient.redirect_uris[0];
  assert.equal((await get('mcp',{headers:{'X-Forwarded-For':'160.79.104.2'}})).status,403);
  assert.equal((await get('mcp',{method:'POST'})).status,401);
  const info=await (await get('.well-known/oauth-authorization-server')).json();
  assert.equal(info.issuer,base);
  assert.equal(info.registration_endpoint,undefined);
  assert.equal(info.client_id_metadata_document_supported,true);
  assert.equal(info.authorization_response_iss_parameter_supported,true);
  assert.deepEqual(info.token_endpoint_auth_methods_supported,['none']);
  const verifier=randomBytes(32).toString('base64url');
  const begin=(extra={})=>get('authorize?'+new URLSearchParams({client_id,redirect_uri,resource,
    response_type:'code',state:'state',scope:'bratbot',code_challenge_method:'S256',
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),...extra}),{headers:{}});
  assert.equal((await begin({client_id:'claude'})).status,400);
  assert.equal((await begin({redirect_uri:callbacks[0]})).status,400);
  const refused=await begin({resource:'https://example.org/mcp'});
  assert.equal(new URL(refused.headers.get('location')).searchParams.get('iss'),base);
  const html=await (await begin()).text();
  assert.match(html,/ChatGPT/);
  const id=/name="id" value="([^"]+)"/.exec(html)[1];
  pair.newCode();
  const back=await post('pair',{id,code:pair.view().code},{});
  const dest=new URL(back.headers.get('location'));
  assert.equal(dest.origin+dest.pathname,redirect_uri);
  assert.equal(dest.searchParams.get('iss'),base);
  assert.equal(dest.searchParams.get('state'),'state');
  const exchange=code_verifier=>post('token',{grant_type:'authorization_code',client_id,redirect_uri,
    resource,code:dest.searchParams.get('code'),code_verifier});
  const tokens=await (await exchange(verifier)).json();
  assert.ok(tokens.access_token);
  assert.equal((await exchange(verifier)).status,400);
  assert.equal(pairing({file,resource}).view().paired,false);
  assert.equal(pairing({file,resource,chatGPT:true}).view().paired,true);
  const client=new Client({name:'dry-test',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(resource),
    {requestInit:{headers:{...headers,Authorization:'Bearer '+tokens.access_token}}}));
  try{
    const {tools}=await client.listTools();
    assert.ok(tools.some(tool=>tool.name==='bratbot_ask_to_drive'));
    assert.deepEqual(tools.find(tool=>tool.name==='bratbot_ask_to_drive').inputSchema.properties,{});
    assert.deepEqual(tools.find(tool=>tool.name==='bratbot_drive').inputSchema.properties.holdMs.enum,[150,300,600,1000]);
    assert.ok(tools.every(tool=>tool.inputSchema.properties.voice===undefined));
    assert.ok(tools.every(tool=>tool.title&&!tool.execution&&!tool.inputSchema.$schema));
    assert.ok(tools.every(tool=>tool._meta?.securitySchemes?.[0].type==='oauth2'));
    assert.deepEqual((await client.callTool({name:'bratbot_postcard',arguments:{},_meta})).content.map(c=>c.type),['text','image']);
    assert.equal((await client.callTool({name:'bratbot_look',arguments:{}})).isError,true);
    const fresh=await post('token',{grant_type:'refresh_token',client_id,resource,refresh_token:tokens.refresh_token});
    assert.equal(fresh.status,200);
    pair.forget();
    assert.equal((await get('mcp',{method:'POST',headers:{...headers,Authorization:'Bearer '+tokens.access_token}})).status,401);
  }finally{await client.close();}
});
