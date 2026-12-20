import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { runtime } from './runtime.mjs';
import { matchDevice, httpPolicy, Reader, loadClient, signIn, publicError, withSignal } from './stock.mjs';
import {EventEmitter} from 'node:events';

test('only a unique Bratbot X1 can be matched',()=>{
  const bot={class:'1vxt52',nick:'Bratbot'};
  assert.equal(matchDevice([{class:'1vxt52',nick:'Kitchen'},bot]),bot);
  for(const list of [[],[bot,bot],[{class:'other',nick:'Bratbot'}],[{class:'1b23du',nick:'other'}]])
    assert.throws(()=>matchDevice(list));
});
test('credential prompts do not accept arbitrary transport endpoints or redirects',()=>{
  for(const url of ['https://ecovacs.com.example.org','http://portal-na.ecouser.net',
    'https://foo.ecouser.net:8883/','https://example.org'])assert.throws(()=>httpPolicy({url}));
  assert.equal(httpPolicy({url:'https://portal-na.ecouser.net/api'}).maxRedirects,0);
  assert.ok(!publicError(new Error('must-hide')).includes('must-hide'));
});
test('sign-in error and cancellation never echo provider detail',async()=>{
  class Account {
    static getDeviceId(){return 'fixture';}
    static md5(){return 'dummy';}
    static DeviceVerificationRequired=class extends Error {};
    async connect(){throw new Error('do not print');}
  }
  await assert.rejects(signIn(async()=>({country:'US',input:'dummy'}),{EcovacsAPI:Account}),
    e=>publicError(e)==='ECOVACS sign-in failed.');
});
test('real X1 session parses synthetic HTTPS responses with no MQTT or external request',async t=>{
  const {EcovacsDevice}=loadClient();
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  const replies={getBattery:{value:87},getChargeState:{isCharging:1},getCleanInfo_V2:{state:'idle'},
    getPos:{deebotPos:{x:235,y:-20,a:78,invalid:0},chargePos:[{x:0,y:0,a:0}]}};
  const seen=[];
  axios.defaults.adapter=async config=>{
    const body=JSON.parse(config.data);
    seen.push(body.cmdName ?? body.cmd ?? Object.keys(body));
    return {config,status:200,data:{ret:'ok',resp:{header:{fwVer:'9.9.9',hwVer:'0.1.2'},
      body:{code:0,data:replies[seen.at(-1)]}}}};
  };
  const device=new EcovacsDevice('mock','ecouser.net','local','fixture',
    {did:'test-device',class:'1b23du',nick:'Bratbot',resource:'dummy'},'na','US','', '',{rejectUnauthorized:true});
  const reader=new Reader(device);
  const report=await reader.poll();
  assert.equal(!!device.ecovacs.client,false);
  assert.deepEqual(seen,['getBattery','getChargeState','getCleanInfo_V2','getPos']);
  assert.equal(report.hardware,'0.1.2');
  assert.equal(report.firmware,'9.9.9');
  assert.equal(report.battery,87);
  assert.equal(report.charge,'charging');
  assert.deepEqual(report.pose,{x:235,y:-20,angle:78});
  assert.ok(!JSON.stringify(report).includes('test-device'));
  assert.deepEqual(report.charger,{x:0,y:0,angle:0});
  replies.getPos.deebotPos.x=0;
  for(let i=0;i<2;i++)assert.deepEqual((await reader.poll()).pose,{x:0,y:-20,angle:78});
  replies.getPos.deebotPos.invalid=1;
  assert.equal((await reader.poll()).pose,null);
  assert.throws(()=>device.ecovacs.sendCommand({name:'move'},{returnPromise:true}),/Blocked/);
  assert.equal(seen.length,16);
  replies.getPos.deebotPos.invalid=0;
  const second=await reader.poll(true);
  assert.equal(second.outcome,'complete');
  assert.equal(second.poseStatus,'valid');
  assert.deepEqual(seen.slice(16),['getPos']);
  assert.equal('battery' in second,false);
});
test('cancellation stops subsequent calls, sparse headers retain prior versions',async()=>{
  const stop=new AbortController();
  const fake=new EventEmitter();
  let n=0;
  fake.runAsync=async ()=>{
    n++;
    fake.emit('HeaderInfo',{fwVer:'1.0.0',hwVer:'0.2.0'});
    fake.emit('HeaderInfo',{fwVer:'1.0.0'});
    stop.abort();
  };
  const reader=new Reader(fake);
  await assert.rejects(withSignal(stop.signal,()=>reader.poll()),/cancelled/);
  assert.equal(reader.snapshot().hardware,'0.2.0');
  assert.equal(n,1);
  assert.equal((await reader.poll()).outcome,'failed');
  fake.runAsync=async()=>fake.emit('BatteryInfo',0);
  assert.equal((await reader.poll()).outcome,'partial');
});
