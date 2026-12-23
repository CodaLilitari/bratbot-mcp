import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {createServer,request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {fitAnswer,shrink} from './native/fit.mjs';
import {visitor} from './chatgpt.mjs';
import {chatGPTClient} from './remote-pairing.mjs';
import {callbacks,pairing} from './remote-pairing.mjs';
import {check,freePort,fromClaude,robot,share,shared,webApp} from './remote.mjs';
import {runtime} from './runtime.mjs';

const {Client}=runtime('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport}=runtime('@modelcontextprotocol/sdk/client/streamableHttp.js');
const folder=t=>{const at=mkdtempSync(join(tmpdir(),'bratbot-remote-'));t.after(()=>rmSync(at,{recursive:true,force:true}));return join(at,'remote.json');};
// Tailscale passes on the address a request came from.
const claude={'X-Forwarded-For':'160.79.104.7'},stranger={'X-Forwarded-For':'203.0.113.9'};
const form=(values,from)=>({method:'POST',redirect:'manual',headers:{...from,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(values)});

// The web side as Claude, a person's browser and a stranger would see it, on this machine only.
async function site(t,{clock={now:Date.now()},bratbot}={}){
  const calls=[],used=[],refused=[],file=folder(t);
  bratbot??={list:async()=>({tools:[{name:'bratbot_look',inputSchema:{type:'object'}}]}),
    call:async params=>{calls.push(params);return {content:[{type:'text',text:'seen'}]};}};
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();});
  const base='http://127.0.0.1:'+server.address().port+'/';
  const pair=pairing({resource:base+'mcp',file,now:()=>clock.now});
  server.on('request',webApp({base,pair,bratbot,used:tool=>used.push(tool),refused:(...who)=>refused.push(who)}));
  const get=(path,from=claude,more={})=>fetch(base+path,{redirect:'manual',...more,headers:{...from,...more.headers}});
  const browser=(path,values)=>fetch(base+path,form(values,stranger));
  const token=values=>fetch(base+'token',form(values,claude));
  const register=(uris=[callbacks[0]],from=claude)=>get('register',from,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({client_name:'Claude',redirect_uris:uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
  async function begin(extra={}){
    const verifier=randomBytes(32).toString('base64url');
    const query=new URLSearchParams({response_type:'code',client_id:'claude',redirect_uri:callbacks[0],state:'s-1',resource:base+'mcp',
      code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',...extra});
    const page=await get('authorize?'+query,stranger),html=await page.text();
    return {verifier,page,html,id:/name="id" value="([^"]+)"/.exec(html)?.[1]};
  }
  const answer=back=>new URL(back.headers.get('location')).searchParams.get('code');
  const exchange=(code,verifier,more={})=>token({grant_type:'authorization_code',client_id:'claude',code,code_verifier:verifier,redirect_uri:callbacks[0],...more});
  async function connect(){
    pair.newCode();
    const start=await begin(),code=answer(await browser('pair',{id:start.id,code:pair.view().code}));
    const reply=await exchange(code,start.verifier,{resource:base+'mcp'});
    return {code,start,status:reply.status,tokens:await reply.json()};
  }
  const refresh=value=>token({grant_type:'refresh_token',client_id:'claude',refresh_token:value});
  async function mcp(value,run,from=claude){
    const client=new Client({name:'test',version:'1'});
    await client.connect(new StreamableHTTPClientTransport(new URL(base+'mcp'),{requestInit:{headers:{...from,Authorization:'Bearer '+value}}}));
    try{return await run(client);}finally{await client.close();}
  }
  return {base,pair,file,clock,calls,used,refused,get,browser,register,begin,answer,exchange,connect,refresh,mcp};
}

test('only Claude reaches more than the two pages a person needs',async t=>{
  const s=await site(t);
  for(const path of ['mcp','register','token','.well-known/oauth-protected-resource/mcp','.well-known/oauth-authorization-server','','.env'])
    for(const method of ['GET','POST'])assert.equal((await s.get(path,stranger,{method})).status,403,method+' '+path);
  assert.deepEqual(new Set(s.refused.map(([ip])=>ip)),new Set(['203.0.113.9']));
  assert.ok(!s.refused.some(([,path])=>path==='/.env'));
  // The real tokens are worth nothing from elsewhere either.
  const {tokens}=await s.connect();
  await assert.rejects(s.mcp(tokens.access_token,c=>c.listTools(),stranger));
  assert.equal(await s.mcp(tokens.access_token,async c=>(await c.listTools()).tools.length),1);
  assert.deepEqual(['160.79.104.0','160.79.111.255','153.61.208.1','153.61.223.255','::ffff:160.79.104.1',
    '160.79.112.0','160.79.103.255','153.61.224.0','127.0.0.1','2607:6bc0::1','',undefined].map(fromClaude),
  [true,true,true,true,true,false,false,false,false,false,false,false]);
});

test('Claude without a pairing gets a sign-in and nothing else',async t=>{
  const s=await site(t);
  for(const method of ['GET','POST']){
    const blocked=await s.get('mcp',claude,{method});
    assert.equal(blocked.status,401);
    assert.match(blocked.headers.get('www-authenticate'),/resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);
  }
  const about=await (await s.get('.well-known/oauth-protected-resource/mcp')).json();
  const issuer=await (await s.get('.well-known/oauth-authorization-server')).json();
  assert.deepEqual([about.resource,about.authorization_servers,issuer.code_challenge_methods_supported,issuer.registration_endpoint],
    [s.base+'mcp',[s.base],['S256'],s.base+'register']);
  for(const Authorization of ['Bearer '+'x'.repeat(43),'Bearer','Basic eDp4'])
    assert.equal((await s.get('mcp',claude,{method:'POST',headers:{Authorization}})).status,401);
  for(const uris of [['https://example.com/cb'],[callbacks[0],'https://example.com/cb'],['http://localhost:1/cb'],[]])
    assert.equal((await s.register(uris)).status,400,uris.join());
  const client=await (await s.register()).json();
  assert.deepEqual([client.client_id,client.token_endpoint_auth_method,client.client_secret],['claude','none',undefined]);
  assert.equal((await s.begin({redirect_uri:'https://example.com/cb'})).page.status,400);
  assert.equal((await s.begin({client_id:'other'})).page.status,400);
  const broken=await s.get('register',claude,{method:'POST',headers:{'Content-Type':'application/json'},body:'{'});
  assert.equal(broken.status,400);
  assert.doesNotMatch(await broken.text(),/node_modules|\.js/);
  const {port}=new URL(s.base);
  assert.equal(await new Promise((resolve,reject)=>request({host:'127.0.0.1',port,path:'/authorize',headers:{...claude,Host:'evil.example'}},
    reply=>{reply.resume();resolve(reply.statusCode);}).on('error',reject).end()),403);
  assert.equal(s.calls.length,0);
});

test('the code from the PC pairs once, and guessing closes it',async t=>{
  const s=await site(t);
  const start=await s.begin(),say=async(id,code)=>(await s.browser('pair',{id,code})).text();
  assert.equal(start.page.status,200);
  assert.doesNotMatch(start.html,/<script|src=|href=/);
  assert.match(start.page.headers.get('content-security-policy'),/default-src 'none'/);
  assert.match(await say(start.id,'12345678'),/No code is open/);
  s.pair.newCode();
  const {code}=s.pair.view(),wrong=String((Number(code)+1)%1e8).padStart(8,'0');
  assert.match(code,/^\d{8}$/);
  for(let n=0;n<4;n++)assert.match(await say(start.id,wrong),/did not match/);
  assert.match(await say(start.id,wrong),/Too many tries/);
  assert.match(await say(start.id,code),/No code is open/);
  assert.equal(s.pair.view().code,null);
  // Neither a code nor a page outlives ten minutes.
  s.pair.newCode();
  const late=s.pair.view().code;
  s.clock.now+=10*60000+1;
  assert.equal(s.pair.view().code,null);
  assert.match(await say((await s.begin()).id,late),/No code is open/);
  s.pair.newCode();
  assert.match(await say(start.id,s.pair.view().code),/out of date/);
  // A page this server did not make, or changed on the way, is refused.
  const again=await s.begin(),[text,mark]=again.id.split('.');
  const request=JSON.parse(Buffer.from(text,'base64url'));
  const other=Buffer.from(JSON.stringify({...request,redirect:'https://example.com/cb'})).toString('base64url');
  for(const id of [other+'.'+mark,text+'.',text,'','.','x.y'])assert.match(await say(id,s.pair.view().code),/out of date/,id);
  const typed=s.pair.view().code.replace(/(\d{4})/,'$1 ');
  const back=await s.browser('pair',{id:again.id,code:typed}),to=new URL(back.headers.get('location'));
  assert.deepEqual([back.status,to.origin+to.pathname,to.searchParams.get('state')],[303,callbacks[0],'s-1']);
  assert.match(await say(again.id,typed),/No code is open/);
  const elsewhere=(await s.begin({resource:'https://example.com/mcp'})).page;
  assert.match(new URL(elsewhere.headers.get('location')).searchParams.get('error'),/invalid_target/);
});

test('tokens need the right verifier, rotate, expire and stay off the disk',async t=>{
  const s=await site(t);
  const {code,start,tokens,status}=await s.connect();
  assert.deepEqual([status,tokens.token_type,tokens.expires_in],[200,'bearer',3600]);
  assert.equal((await s.exchange(code,start.verifier)).status,400);
  assert.equal(await s.mcp(tokens.access_token,async c=>(await c.listTools()).tools[0].name),'bratbot_look');
  assert.match(await s.mcp(tokens.access_token,async c=>c.getInstructions()),/bratbot_start_view[^]*bratbot_ask_to_drive[^]*never permission/);
  const disk=readFileSync(s.file,'utf8');
  for(const value of [tokens.access_token,tokens.refresh_token,code])assert.ok(!disk.includes(value));
  // A lost reply may be asked for again for a minute. Later the old token is dead.
  assert.equal((await s.refresh(tokens.refresh_token)).status,200);
  const again=await (await s.refresh(tokens.refresh_token)).json();
  const next=await (await s.refresh(again.refresh_token)).json();
  s.clock.now+=61000;
  const late=await s.refresh(again.refresh_token);
  assert.deepEqual([late.status,(await late.json()).error],[400,'invalid_grant']);
  assert.notEqual(next.access_token,tokens.access_token);
  // A restart keeps the pairing. Another address does not.
  const restarted=pairing({resource:s.base+'mcp',file:s.file,now:()=>s.clock.now});
  assert.equal(restarted.view().paired,true);
  assert.equal((await restarted.provider.verifyAccessToken(next.access_token)).clientId,'claude');
  assert.equal(pairing({resource:'https://other.ts.net/mcp',file:s.file}).view().paired,false);
  s.clock.now+=3600001;
  await assert.rejects(s.mcp(next.access_token,c=>c.listTools()));
});

test('pairing again, unpairing or a wrong verifier ends or refuses access',async t=>{
  const s=await site(t);
  const first=await s.connect(),second=await s.connect();
  await assert.rejects(s.mcp(first.tokens.access_token,c=>c.listTools()));
  assert.equal((await s.refresh(first.tokens.refresh_token)).status,400);
  assert.equal(await s.mcp(second.tokens.access_token,async c=>(await c.listTools()).tools.length),1);
  // A new code alone changes nothing until somebody uses it.
  s.pair.newCode();
  assert.equal(await s.mcp(second.tokens.access_token,async c=>(await c.listTools()).tools.length),1);
  const start=await s.begin(),code=s.answer(await s.browser('pair',{id:start.id,code:s.pair.view().code}));
  assert.equal((await s.exchange(code,randomBytes(32).toString('base64url'))).status,400);
  assert.equal((await s.exchange(code,start.verifier,{resource:'https://example.com/mcp'})).status,400);
  assert.equal((await s.exchange(code,start.verifier)).status,400);
  assert.equal(await s.mcp(second.tokens.access_token,async c=>(await c.listTools()).tools.length),1);
  s.pair.newCode();
  const slow=await s.begin(),spent=s.answer(await s.browser('pair',{id:slow.id,code:s.pair.view().code}));
  s.clock.now+=60001;
  assert.equal((await s.exchange(spent,slow.verifier)).status,400);
  s.pair.newCode();
  const open=await s.begin(),unused=s.answer(await s.browser('pair',{id:open.id,code:s.pair.view().code}));
  s.pair.forget();
  assert.equal(s.pair.view().paired,false);
  await assert.rejects(s.mcp(second.tokens.access_token,c=>c.listTools()));
  assert.equal((await s.exchange(unused,open.verifier)).status,400);
});

test('calls reach the one Bratbot, and a dropped connection cancels its call',async t=>{
  const started=Promise.withResolvers(),cancelled=Promise.withResolvers();
  const s=await site(t,{bratbot:{list:async()=>({tools:[]}),call:(params,signal)=>new Promise((resolve,reject)=>{
    if(params.name==='bratbot_look')return resolve({content:[{type:'text',text:JSON.stringify(params.arguments)}]});
    started.resolve();
    signal.addEventListener('abort',()=>{cancelled.resolve(params.name);reject(Error('cancelled'));},{once:true});
  })}});
  const {tokens}=await s.connect();
  const reply=await s.mcp(tokens.access_token,c=>c.callTool({name:'bratbot_look',arguments:{direction:'left'}}));
  assert.equal(reply.content[0].text,'{"direction":"left"}');
  assert.deepEqual(s.used,['bratbot_look']);
  const gone=new AbortController();
  const lost=s.get('mcp',claude,{method:'POST',signal:gone.signal,headers:{Authorization:'Bearer '+tokens.access_token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'bratbot_drive',arguments:{}}})}).then(r=>r.text()).catch(()=>'dropped');
  await started.promise;
  gone.abort();
  assert.equal(await Promise.race([cancelled.promise,wait(3000,'still running')]),'bratbot_drive');
  assert.equal(await lost,'dropped');
});

test('one robot process serves every connection and comes back after a crash',async()=>{
  const opened=[],asked=[],signals=[],{signal}=new AbortController();
  const bratbot=robot({fit:async answer=>({...answer,fitted:true}),open:async()=>{
    const client={listTools:async()=>({tools:[]}),callTool:async(p,_,{signal})=>{asked.push(p.name);signals.push(signal);return {content:[]};},close:async()=>client.onclose?.()};
    opened.push(client);
    return {client};
  }});
  await bratbot.close();
  assert.equal(opened.length,0);
  const [,a]=await Promise.all([bratbot.list(),bratbot.call({name:'a'},signal),bratbot.call({name:'b'})]);
  assert.deepEqual([opened.length,a.fitted,signals[0]===signal],[1,true,true]);
  opened[0].onclose();
  await bratbot.call({name:'c'});
  assert.equal(opened.length,2);
  await bratbot.close();
  assert.deepEqual(asked,['a','b','c','bratbot_disconnect']);
});

test('a long answer gets smaller pictures and nothing else changes',async()=>{
  const picture=(length,name)=>({type:'image',mimeType:'image/jpeg',data:name.repeat(length)});
  const answer={content:[{type:'text',text:'before'},picture(90000,'a'),picture(90000,'b'),picture(90000,'c')],structuredContent:{ok:true}};
  const short={content:[picture(90000,'a')]};
  assert.equal(await fitAnswer(short,{resize:()=>assert.fail('fits already')}),short);
  assert.equal(await fitAnswer({isError:true}).then(r=>r.isError),true);
  const fitted=await fitAnswer(answer,{resize:async(pictures,budget)=>pictures.map(p=>p[0].repeat(Math.ceil(budget/3)*4))});
  assert.deepEqual(fitted.content.map(c=>c.text??c.data[0]),['before','a','b','c']);
  assert.ok(JSON.stringify(fitted).length<=140000&&JSON.stringify(fitted).length>130000);
  assert.equal(fitted.structuredContent,answer.structuredContent);
  // Without OpenCV the newest picture stays, then the oldest.
  const failing=async()=>{throw Error('no OpenCV');};
  const kept=await fitAnswer({content:[picture(70000,'a'),picture(70000,'b'),picture(60000,'c')]},{resize:failing});
  assert.deepEqual(kept.content.map(c=>c.text??c.data[0]),['a','c','1 of 3 pictures left out to fit.']);
  assert.equal((await fitAnswer({content:[picture(200000,'a')]},{resize:failing})).content[0].data.length,200000);
  await assert.rejects(fitAnswer(answer,{resize:failing,signal:AbortSignal.abort()}));
});

test('OpenCV shrinks a real JPEG to the asked size',{skip:process.env.BRATBOT_TEST_MOTION!=='1'},async()=>{
  const make=spawn(process.platform==='win32'?(await import('./native/motion.mjs')).motionPython:'python3',['-I','-c',
    'import base64,sys,cv2,numpy as np;r=np.random.default_rng(1);i=cv2.GaussianBlur(r.integers(0,255,(720,1280,3),np.uint8),(0,0),2);sys.stdout.write(base64.b64encode(cv2.imencode(".jpg",i,[1,95])[1].tobytes()).decode())']);
  let data='';
  for await(const more of make.stdout)data+=more;
  assert.ok(data.length>300000);
  const [small,same]=await shrink([data,data],40000).then(([a])=>shrink([data,a],40000));
  for(const out of [small,same]){
    const raw=Buffer.from(out,'base64');
    assert.ok(raw.length<=40000&&raw.length>10000&&raw.readUInt16BE(0)===0xffd8);
  }
  await assert.rejects(shrink(['bm90IGEganBlZw=='],40000));
});

test('it takes a port nobody else uses and can list what others share',async()=>{
  const coda={TCP:{443:{HTTPS:true},2222:{TCPForward:'127.0.0.1:22'}},Web:{'pc.tail1.ts.net:443':{Handlers:{'/':{Proxy:'http://127.0.0.1:4000'}}}},
    AllowFunnel:{'pc.tail1.ts.net:443':true},Foreground:{abc:{TCP:{8443:{HTTPS:true}}}}};
  assert.deepEqual([null,{},coda].map(s=>freePort(s)),[443,443,10000]);
  assert.throws(()=>freePort({TCP:{443:{},8443:{},10000:{}}}),/all three/);
  assert.throws(()=>freePort(coda,443),/already used/);
  assert.deepEqual(shared(coda),[{port:443,to:['/ http://127.0.0.1:4000'],internet:true},{port:2222,to:['127.0.0.1:22'],internet:false},{port:8443,to:[],internet:false}]);
  const lines=[];
  await check({name:async()=>'pc.tail1.ts.net',serving:async()=>coda},(...words)=>lines.push(words.join(' ')));
  assert.match(lines.join('\n'),/443 internet \/ http:\/\/127\.0\.0\.1:4000\n.*2222 own devices only[^]*would use https:\/\/pc\.tail1\.ts\.net:10000\/mcp/);
});

test('a pinned port check never recommends a fallback the launcher cannot use',async()=>{
  const lines=[],say=(...words)=>lines.push(words.join(' '));
  const net={name:async()=>'host.example',serving:async()=>({TCP:{443:{HTTPS:true}}})};
  await assert.rejects(check(net,say,443),/443 is already used/);
  assert.ok(!lines.some(line=>line.includes('would use')));
  await check(net,say,10000);
  assert.ok(lines.includes('Bratbot would use https://host.example:10000/mcp'));
});

// The window and Tailscale as separate processes that only speak their protocols.
const speak=code=>()=>spawn(process.execPath,['-e',code],{stdio:['pipe','pipe','pipe','ipc']});
const address=port=>`process.stdout.write('Available on the internet:\\n\\nhttps://pc.tail1.ts.net${port}/\\n|-- proxy http://127.0.0.1:18787\\n\\nPress Ctrl+C to exit.\\n');`;
const stay='setInterval(()=>{},1000);';
function desk(){
  const seen=[],box={seen};
  box.show=()=>{
    box.child=speak(`const say=w=>process.stdout.write(w+'\\r\\n');const i=require('node:readline').createInterface({input:process.stdin});
      i.on('line',l=>process.stderr.write(l+'\\n'));i.on('close',()=>process.exit(0));process.on('message',w=>{say(w);if(w==='closed')process.exit(0);});`)();
    let text='';
    box.child.stderr.setEncoding('utf8').on('data',more=>{text+=more;const lines=text.split('\n');text=lines.pop();for(const line of lines)if(line.startsWith('{'))seen.push(JSON.parse(line));});
    return box.child;
  };
  box.until=async what=>{for(let n=0;n<250;n++){const hit=seen.find(what);if(hit)return hit;await wait(20);}assert.fail('never shown: '+JSON.stringify(seen.at(-1)));};
  return box;
}
const quiet=(order=[])=>({list:async()=>({tools:[]}),call:async()=>({content:[]}),close:async()=>{order.push('robot released');}});

test('a ChatGPT visit needs the right chat, its postcard and a local button, then ends with the window',async t=>{
  // The HTTPS proxy and the PC are stand-ins. Everything below stays on loopback.
  const pc=desk(),file=folder(t),order=[],domain='pc.tail1.ts.net',base='https://'+domain+'/';
  const net={name:async()=>domain,serving:async()=>null,funnel:speak(address('')+stay)};
  const device={...quiet(order),call:async params=>{order.push(params.name);return {content:[{type:'text',text:'ok'}]};}};
  const bratbot=visitor({device});
  const done=share({show:pc.show,net,file,chatGPT:true,from:ip=>ip==='192.0.2.42',say:()=>{},bratbot});
  t.after(async()=>{if(pc.child.connected)pc.child.send('closed');await done;});
  const initial=await pc.until(line=>line.state==='on'&&line.code);
  assert.equal(initial.chatGPT,true);
  const get=(route,method='GET',body,headers={})=>new Promise((resolve,reject)=>{
    const q=request('http://127.0.0.1:18787/'+route,{method,headers:{Host:domain,'X-Forwarded-For':'192.0.2.42',...headers}},res=>{
      let data='';res.setEncoding('utf8');res.on('data',s=>data+=s);
      res.on('end',()=>resolve({data,location:res.headers.location,status:res.statusCode}));
    });
    q.on('error',reject);q.end(body);
  });
  const post=(route,body)=>get(route,'POST',new URLSearchParams(body).toString(),{'content-type':'application/x-www-form-urlencoded'});
  const verifier=randomBytes(32).toString('base64url'),params={client_id:chatGPTClient.client_id,
    redirect_uri:chatGPTClient.redirect_uris[0],resource:base+'mcp'};
  const page=await get('authorize?'+new URLSearchParams({...params,response_type:'code',scope:'bratbot',
    code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')}));
  const back=await post('pair',{id:/name="id" value="([^"]+)"/.exec(page.data)[1],code:initial.code});
  const token=await post('token',{...params,grant_type:'authorization_code',code_verifier:verifier,code:new URL(back.location).searchParams.get('code')});
  const bearer=JSON.parse(token.data).access_token;
  assert.ok(bearer);
  await pc.until(line=>line.paired);
  const call=async(name,chat='test-chat')=>{
    const reply=await get('mcp','POST',JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,
      params:{name,arguments:{},_meta:{'openai/session':chat}}}),{'Content-Type':'application/json',
      Accept:'application/json, text/event-stream',Authorization:'Bearer '+bearer});
    assert.equal(reply.status,200);
    return JSON.parse(reply.data).result;
  };
  pc.child.send('visit');
  assert.equal((await call('bratbot_look')).isError,true);
  const card=await call('bratbot_postcard');
  const mailed=await pc.until(line=>line.stamp);
  assert.ok(card.content[0].text.includes(mailed.stamp));
  assert.equal((await call('bratbot_start_view')).isError,true);
  assert.deepEqual(order,[]);
  pc.child.send('visit');
  await pc.until(line=>line.live);
  assert.equal((await call('bratbot_look','different')).isError,true);
  assert.equal((await call('bratbot_look')).content[0].text,'ok');
  pc.child.send('closed');
  await done;
  assert.deepEqual(order,['bratbot_look','robot released']);
});

test('sharing lasts exactly as long as the window',async t=>{
  const pc=desk(),order=[],ports=[];
  const net={name:async()=>'pc.tail1.ts.net',serving:async()=>({TCP:{443:{HTTPS:true}}}),funnel:port=>{
    const child=speak(address(':'+port)+stay)();
    child.on('close',()=>order.push('address closed'));
    ports.push(port);
    return child;
  }};
  const file=folder(t),done=share({show:pc.show,net,file,say:()=>{},bratbot:quiet(order)});
  const on=await pc.until(line=>line.state==='on'&&line.code);
  assert.deepEqual([on.address,ports],['https://pc.tail1.ts.net:8443/mcp',[8443]]);
  const page=await fetch('http://127.0.0.1:18787/mcp',{headers:claude});
  assert.equal(page.status,403,'another host name');
  // Tailscale keeps idle connections for 90 seconds. This side has to outlast that.
  assert.ok(Number(/timeout=(\d+)/.exec(page.headers.get('keep-alive'))?.[1])>90,page.headers.get('keep-alive'));
  pc.child.send('code');
  const second=await pc.until(line=>line.code&&line.code!==on.code);
  assert.equal(second.state,'on');
  pc.child.send('closed');
  await done;
  await wait(100);
  assert.deepEqual(order.sort(),['address closed','robot released']);
  await assert.rejects(fetch('http://127.0.0.1:18787/mcp'));
});

test('trouble with Tailscale turns everything off and stays on the screen',async t=>{
  const failing=async(net,expected)=>{
    const pc=desk(),order=[];
    let finished=false;
    const done=share({show:pc.show,net:{name:async()=>'pc.tail1.ts.net',serving:async()=>null,...net},file:folder(t),say:()=>{},bratbot:quiet(order)}).then(()=>{finished=true;});
    const off=await pc.until(line=>line.state==='off');
    assert.match(off.note,expected);
    assert.deepEqual([off.code??null,off.address??null],[null,null]);
    await wait(500);
    assert.deepEqual([finished,order],[false,['robot released']]);
    pc.child.send('closed');
    await done;
  };
  await failing({serving:async()=>({TCP:{443:{},8443:{},10000:{}}})},/all three/);
  await failing({funnel:speak(`process.stderr.write('error: Funnel is not available\\n');process.exit(1);`)},/Funnel is not available/);
  await failing({funnel:speak(address('')+`setTimeout(()=>process.exit(0),400);`)},/closed the public address/);
});

test('the first use leads a person to the page where Tailscale asks',async t=>{
  const pc=desk();
  const done=share({show:pc.show,net:{name:async()=>'pc.tail1.ts.net',serving:async()=>null,
    funnel:speak(`process.stdout.write('To enable, visit:\\n\\n\\thttps://login.tailscale.com/f/funnel?node=abc\\n');setTimeout(()=>{${address('')}},300);${stay}`)},file:folder(t),say:()=>{},bratbot:quiet()});
  assert.equal((await pc.until(line=>line.state==='waiting')).link,'https://login.tailscale.com/f/funnel?node=abc');
  const on=await pc.until(line=>line.state==='on');
  assert.deepEqual([on.link,on.address],[null,'https://pc.tail1.ts.net/mcp']);
  pc.child.send('closed');
  await done;
});

test('the sharing window loads in Windows PowerShell',{skip:process.platform!=='win32',timeout:30000},async()=>{
  const child=spawn(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Sta','-File',fileURLToPath(new URL('./remote-window.ps1',import.meta.url)),'-Check'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  child.stdin.end();
  assert.equal(await new Promise(resolve=>child.on('close',resolve)),0);
});

// Windows ends the Tailscale process with this one, however this one ends.
test('a crash takes the public address with it',{skip:process.platform!=='win32',timeout:30000},async()=>{
  const parent=spawn(process.execPath,['-e',`const c=require('node:child_process').spawn(process.execPath,['-e','${stay}'],{windowsHide:true,stdio:['ignore','pipe','pipe']});console.log(c.pid);${stay}`],{stdio:['ignore','pipe','ignore']});
  const pid=Number(await new Promise(resolve=>parent.stdout.once('data',resolve)));
  assert.equal(process.kill(pid,0),true);
  parent.kill('SIGKILL');
  await new Promise(resolve=>parent.once('close',resolve));
  await wait(500);
  assert.throws(()=>process.kill(pid,0));
});
