import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {runtime} from './runtime.mjs';
import {EventEmitter} from 'node:events';
import {loadClient,httpPolicy,withSignal,Reader} from './stock.mjs';
import {buttonFeedback,checkBatteryDelivery,observeReports,verifyReportBroker,readDriveStatus,observeDriveStop,supervisedTap,idleComparison,returnHome} from './x1-portal.mjs';
import {setTimeout as wait} from 'node:timers/promises';
import {readVideoSettings,readSpeakerLevel,setSpeakerLevel} from './x1-portal.mjs';

test('X1 video settings are one fixed query and reveal only flags',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  const requests=[];
  let body={code:0,data:{state:1,hasPwd:'1',other:'hidden'}};
  axios.defaults.adapter=async cfg=>{
    const req=JSON.parse(cfg.data);
    requests.push([req.cmdName,req.td,new URL(cfg.url).searchParams.get('td')]);
    return {config:cfg,status:200,data:{ret:'ok',resp:{body}}};
  };
  await assert.rejects(readVideoSettings(fixture('another')));
  assert.deepEqual(await readVideoSettings(fixture()),{reported:true,launchFlag:true,pinConfigured:true,versionMatch:null});
  assert.deepEqual(requests,[['getLiveLaunchPwdState','q','q']]);
  body={code:0,data:{state:'unexpected',hasPwd:false}};
  assert.deepEqual(await readVideoSettings(fixture()),{reported:true,launchFlag:null,pinConfigured:false,versionMatch:null});
  body.code=3;
  assert.deepEqual(await readVideoSettings(fixture()),{reported:false,launchFlag:null,pinConfigured:null,versionMatch:null});
});

function fixture(nick='Bratbot') {
  const {EcovacsDevice}=loadClient();
  return new EcovacsDevice('mock','ecouser.net','local','fixture',
    {did:'test-device',class:'1b23du',nick,resource:'dummy'},'na','US','','',{rejectUnauthorized:true});
}

test('one authenticated X1 reader serializes camera metadata and drive status',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  const names=[];
  axios.defaults.adapter=async cfg=>{
    const {cmdName,td}=JSON.parse(cfg.data);
    names.push([cmdName,td]);
    const data=cmdName==='getLiveLaunchPwdState'?{state:1,hasPwd:1}:{};
    return {config:cfg,status:200,data:{ret:'ok',resp:{body:{code:0,data}}}};
  };
  const owner=new Reader(fixture());
  const first=owner.videoSettings();
  await assert.rejects(owner.driveStatus(),/already running/);
  assert.equal((await first).reported,true);
  assert.equal(Object.keys((await owner.driveStatus()).results).length,5);
  assert.equal((await owner.videoSettings()).pinConfigured,true);
  assert.deepEqual(names.map(([n])=>n),['getLiveLaunchPwdState','getChargeState','getCleanInfo_V2',
    'getPos','getRelocationState','getError','getLiveLaunchPwdState']);
  assert.ok(names.every(([,mode])=>mode==='q'));
  await assert.rejects(withSignal(AbortSignal.abort(),()=>owner.videoSettings()));
  assert.equal(names.length,7);
});

test('battery-only transport compares SDK portal modes with no retries or raw output',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  const seen=[];
  axios.defaults.adapter=async cfg=>{
    const req=JSON.parse(cfg.data);
    seen.push([req.cmdName,req.td,new URL(cfg.url).searchParams.get('td')]);
    if(req.td==='m')throw Object.assign(Error('private'),{response:{status:502}});
    return {config:cfg,status:200,data:{ret:'ok',resp:{body:{code:0,data:{value:87,private:'hidden'}}}}};
  };
  await assert.rejects(checkBatteryDelivery(fixture('another')));
  const result=await checkBatteryDelivery(fixture());
  assert.deepEqual(seen,[['getBattery','q','q'],['getBattery','m','m']]);
  assert.equal(result.query.battery,87);
  assert.equal(result.message.http,502);
  assert.equal(result.message.accepted,false);
  assert.doesNotMatch(JSON.stringify(result),/private|hidden|fixture|test-device/);
  axios.defaults.adapter=async cfg=>({config:cfg,status:200,data:{ret:'ok'}});
  assert.equal((await checkBatteryDelivery(fixture())).message,null);
});

test('a shorter send timeout survives a longer connection deadline',async()=>{
  const outer=new AbortController();
  const inner=new AbortController();
  await withSignal(outer.signal,async()=>{
    const {signal}=httpPolicy({url:'https://portal-na.ecouser.net/api',signal:inner.signal});
    inner.abort();
    assert.equal(signal.aborted,true);
    assert.equal(outer.signal.aborted,false);
  });
});

test('live call checks at dispatch and sends one bounded pulse with independent stops for all four buttons',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  for(const direction of ['forward','backward','right','left','expired']){
    const d=fixture(),reader=new Reader(d),loss=new AbortController();
    const drive={signal:loss.signal,canDispatch:()=>!loss.signal.aborted};
    d.connect=()=>{
      d.ecovacs.client=Object.assign(new EventEmitter(),{connected:true,options:{},end(){}});
      queueMicrotask(()=>d.ecovacs.emit('ready'));
    };
    const sent=[];
    axios.defaults.adapter=async config=>{
      const req=JSON.parse(config.data);
      if(req.cmdName==='move'){
        const data=req.payload.body.data;
        sent.push([req.td,data.act,data.a]);
        loss.abort();
        if(sent.length===3)setImmediate(()=>d.ecovacs.client.emit('close'));
        return {config,status:200,data:''};
      }
      const replies={getBattery:{value:87},getChargeState:{isCharging:0},
        getPos:{deebotPos:{x:0,y:0,a:0,invalid:0}},getError:{code:0},getRelocationState:{state:'ok'},
        getCleanInfo_V2:{state:'idle'}};
      if(req.cmdName==='getCleanInfo_V2'&&direction==='expired')loss.abort();
      return {config,status:200,data:{ret:'ok',resp:{
        header:{fwVer:'2.3.9',hwVer:'0.1.1'},body:{code:0,data:replies[req.cmdName]}}}};
    };
    const signal=AbortSignal.timeout(4000);
    const record=await withSignal(signal,()=>supervisedTap(Date.now()+10000,drive)(d,reader,signal,direction==='expired'?'left':direction,150));
    if(direction==='expired'){
      assert.deepEqual(sent,[]);
      assert.equal(record.delivery.attempted,false);
    }else{
      const act=({left:'turnLeft',right:'turnRight'})[direction]??direction;
      const stop=['m','stop',undefined];
      assert.deepEqual(sent,[['m',act,act.startsWith('turn')?90:0],stop,stop]);
      assert.equal(record.delivery.physicalStopConfirmed,false);
    }
  }
});

test('a permit from the PC window allows longer moves and any reported location, and its loss releases early',{timeout:30000},async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  const lifted={state:'break',mode:'lift',isHasMap:0};
  for(const [name,direction,relocation,permit,holdMs] of [['long','forward',{state:'ok'},{},300],['lifted','backward',lifted,{},150],
      ['stopped','forward',lifted,{},300],['call','forward',lifted,undefined,150],['mapped','left',{...lifted,isHasMap:1},{},150],
      ['locating','right',{state:'start'},{},600],['longest','forward',{state:'ok'},{},1000],['cut','forward',{state:'ok'},{},1000]]){
    const d=fixture(),reader=new Reader(d),loss=new AbortController(),sent=[];
    d.connect=()=>{
      d.ecovacs.client=Object.assign(new EventEmitter(),{connected:true,options:{},end(){}});
      queueMicrotask(()=>d.ecovacs.emit('ready'));
    };
    axios.defaults.adapter=async config=>{
      const req=JSON.parse(config.data);
      if(req.cmdName==='move'){
        sent.push([req.payload.body.data.act,performance.now()]);
        if(['stopped','cut'].includes(name)&&sent.length===1)setTimeout(()=>loss.abort(),40);
        if(sent.length===3)setImmediate(()=>d.ecovacs.client.emit('close'));
        return {config,status:200,data:''};
      }
      const replies={getBattery:{value:87},getChargeState:{isCharging:0},getPos:{deebotPos:{x:0,y:0,a:0,invalid:0}},
        getError:{code:0},getRelocationState:relocation,getCleanInfo_V2:{state:'idle'}};
      return {config,status:200,data:{ret:'ok',resp:{
        header:{fwVer:'2.3.9',hwVer:'0.1.1'},body:{code:0,data:replies[req.cmdName]}}}};
    };
    const signal=AbortSignal.timeout(4000);
    const gate={signal:loss.signal,canDispatch:()=>!loss.signal.aborted,permit};
    const {delivery}=await withSignal(signal,()=>supervisedTap(Date.now()+10000,gate)(d,reader,signal,direction,holdMs));
    if(name==='call'){
      assert.deepEqual([delivery.attempted,sent],[false,[]],name);
      continue;
    }
    const wire={left:'turnLeft',right:'turnRight'}[direction]??direction;
    assert.deepEqual(sent.map(([act])=>act),[wire,'stop','stop'],name);
    const release=sent[1][1]-sent[0][1],backup=sent[2][1]-sent[0][1];
    assert.ok(['stopped','cut'].includes(name)?release<150:release>=holdMs-15&&release<holdMs+150,name+' released after '+release);
    // A long move that was cut does not wait for its full time before the backup.
    assert.ok(name==='cut'?backup>=300&&backup<600:backup>=Math.max(600,holdMs+300)-15,name+' backup after '+backup);
  }
  const open={signal:new AbortController().signal,canDispatch:()=>true};
  assert.throws(()=>supervisedTap(Date.now()+10000,open)(fixture(),null,undefined,'forward',300),/No active drive call/);
  for(const ms of [450,601,1001,2000])
    assert.throws(()=>supervisedTap(Date.now()+10000,{...open,permit:{}})(fixture(),null,undefined,'forward',ms),/duration/);
});

test('only forward leaves the dock, only with a permit, and a return home is cancelled without a tap',{timeout:60000},async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  // name, direction, permit, what the robot is doing, expected commands
  const go=['forward','stop','stop'];
  for(const [name,direction,permit,robot,expected,reason] of [
    ['leave','forward',{},{dock:1},go],
    ['leave while it still reports charging','forward',{},{dock:1,events:[['ChargeState','charging']]},go],
    ['turn on the dock','left',{},{dock:1},[],/only go forward/],
    ['reverse on the dock','backward',{},{dock:1},[],/only go forward/],
    ['call on the dock','forward',undefined,{dock:1},[],/off-dock/],
    ['going home','forward',{},{task:'goCharging',yields:true},['clean stop'],/Look again/],
    ['going home, reported live','forward',{},{task:'goCharging',yields:true,events:[['CleanReport','returning'],['ChargeState','returning']]},['clean stop'],/Look again/],
    ['will not stop going home','left',{},{task:'goCharging'},['clean stop'],/returning to its dock/],
    ['going home on a low battery','forward',{},{task:'goCharging',yields:true,battery:20},[],/returning to its dock/],
    ['going home during a call','left',undefined,{task:'goCharging',yields:true},[],/idle/],
    ['cleaning','forward',{},{task:'clean'},[],/busy/],
    ['station at work','forward',{},{dock:1,task:'washing'},[],/busy/],
    ['fault','forward',{},{dock:1,fault:[103]},[],/fault/],
    ['no fault, new style','forward',{},{dock:1,fault:[100]},go],
    ['turns back by itself','forward',{},{dock:1,after:['CleanReport','returning']},go]
  ]){
    const d=fixture(),reader=new Reader(d),sent=[],times=[];
    let {task='idle'}=robot;
    d.connect=()=>{
      d.ecovacs.client=Object.assign(new EventEmitter(),{connected:true,options:{},end(){}});
      queueMicrotask(()=>{d.ecovacs.emit('ready');for(const [event,value] of robot.events??[])d.ecovacs.emit(event,value);});
    };
    axios.defaults.adapter=async config=>{
      const req=JSON.parse(config.data),data=req.payload?.body?.data;
      if(req.cmdName==='move'){
        sent.push(data.act);times.push(performance.now());
        if(data.act==='forward')for(const [event,value] of robot.events??[])if(event==='ChargeState'&&value==='charging')d.ecovacs.emit(event,value);
        if(data.act==='forward'&&robot.after)setTimeout(()=>d.ecovacs.emit(...robot.after),40);
        if(sent.filter(act=>act==='stop').length===2)setImmediate(()=>d.ecovacs.client.emit('close'));
        return {config,status:200,data:''};
      }
      if(req.cmdName==='clean'){
        assert.deepEqual([req.td,Object.keys(data).sort()],['q',['act','id']]);
        sent.push('clean '+data.act);
        if(robot.yields)setTimeout(()=>{task='idle';},500);
      }
      const replies={clean:{},getBattery:{value:robot.battery??87},getChargeState:{isCharging:robot.dock??0},
        getPos:{deebotPos:{x:0,y:0,a:0,invalid:1}},getError:{code:robot.fault??[]},
        getRelocationState:{state:'ok',mode:'slot',isHasMap:1},getCleanInfo_V2:{state:task,cleanState:{motionState:task==='goCharging'?'working':undefined}}};
      return {config,status:200,data:{ret:'ok',resp:{
        header:{fwVer:'2.3.9',hwVer:'0.1.1'},body:{code:0,data:replies[req.cmdName]}}}};
    };
    const signal=AbortSignal.timeout(12000);
    const gate={signal:new AbortController().signal,canDispatch:()=>true,permit};
    const {delivery,feedback}=await withSignal(signal,()=>supervisedTap(Date.now()+20000,gate)(d,reader,signal,direction,150));
    assert.deepEqual(sent,expected,name);
    // A robot that starts a task of its own ends the tap early.
    if(expected.includes('forward'))assert.equal(times[1]-times[0]<120,!!robot.after,name+' released after '+(times[1]-times[0]));
    assert.equal(delivery.attempted,expected.includes('forward'),name);
    assert.equal(feedback.submissionAttempted,expected.includes('forward'),name);
    if(reason)assert.match(delivery.reason,reason,name);
    assert.equal(delivery.returnCancelled,!expected.includes('clean stop')?undefined:robot.yields===true,name);
  }
});

test('a one-shot turn schedules the release independently, covers late delivery, and never retries a turn', {timeout:12000},async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  const attempted=['normal','late','cancel','disconnect','lostStops'];
  for(const mode of [...attempted,'busy','charging','unknown','obsolete','noFeed','fault','conflict','abortEarly','invalid','missing','contradiction','feedError']){
    const d=fixture(),reader=new Reader(d);
    const abort=new AbortController();
    d.connect=()=>{
      d.ecovacs.client=Object.assign(new EventEmitter(),{connected:mode!=='noFeed',options:{},end(){}});
      queueMicrotask(()=>{
        if(mode==='feedError'){
          d.ecovacs.client.emit('error',new Error('test broker failure'));
          d.ecovacs.client.emit('error',new Error('second failure'));
        }
        d.ecovacs.emit('ready');
      });
    };
    const events=[];
    let stops=0;
    axios.defaults.adapter=async config=>{
      const req=JSON.parse(config.data);
      if(req.cmdName==='move'){
        events.push([req.td,req.payload.body.data.act,req.payload.body.data.a]);
        if(req.payload.body.data.act==='turnLeft'){
          if(mode==='cancel')abort.abort();
          if(mode==='disconnect')d.ecovacs.client.emit('close');
          if(mode==='late'){
            await wait(780);
            events.push('late reply');
            throw Object.assign(Error('no retry'),{response:{status:502}});
          }
        }else{
          if(++stops===2 && !['late','disconnect','cancel'].includes(mode))setImmediate(()=>abort.abort());
          if(mode==='late'&&stops===3)setImmediate(()=>abort.abort());
          if(mode==='lostStops')throw Error('simulated stop failure');
        }
        return {config,status:200,data:''};
      }
      if(mode==='conflict'&&req.cmdName==='getBattery')d.ecovacs.emit('ChargeState','charging');
      if(mode==='abortEarly'&&req.cmdName==='getBattery')abort.abort();
      const replies={getBattery:{value:87},getChargeState:mode==='unknown'?{}:{isCharging:mode==='charging'?1:0},
        getPos:mode==='missing'?{}:{deebotPos:{x:2345,y:1234,a:57,invalid:mode==='invalid'?1:0}},
        getError:{code:mode==='fault'?[0,8]:0},getRelocationState:{state:'ok'},
        getCleanInfo_V2:{state:mode==='busy'?'clean':'idle',cleanState:mode==='contradiction'?{motionState:'moving'}:undefined}};
      if(req.cmdName==='getCleanInfo_V2'&&!attempted.includes(mode))
        setImmediate(()=>abort.abort());
      return {config,status:200,data:{ret:'ok',resp:{
        header:{fwVer:'2.3.9',hwVer:req.cmdName==='getCleanInfo_V2'&&mode==='obsolete'?'1.2.3':'0.1.1'},
        body:{code:0,data:replies[req.cmdName]}}}};
    };
    let record;
    const result=withSignal(abort.signal,async()=>{record=await supervisedTap(Date.now()+18000)(d,reader,abort.signal);});
    if(['disconnect','conflict','feedError'].includes(mode))await result;
    else await assert.rejects(result,/cancelled/);
    const {delivery}=record;
    if(mode==='feedError'){
      assert.equal(record.outcome,'connection error');
      assert.equal(record.readyMs,null);
      assert.equal(delivery,undefined);
      assert.deepEqual(events,[]);
    }else if(attempted.includes(mode)){
      const stop=['m','stop',undefined];
      assert.deepEqual(events,[['m','turnLeft',90],stop,stop,...(mode==='late'?['late reply',stop]:[])]);
      assert.equal(delivery.physicalStopConfirmed,false);
      if(mode==='lostStops')assert.ok(delivery.stops.every(r=>r.error));
      assert.equal(delivery.turn.http,mode==='late'?502:['cancel','disconnect'].includes(mode)?null:200,mode);
      if(mode==='cancel')assert.ok(delivery.stops.every(r=>r.http===200));
    }else{
      assert.deepEqual(events,[]);
      assert.ok(delivery.attempted===false||delivery.interrupted);
    }
  }
});

test('stop check requires live reports and fresh off-dock idle state, sends at most one stop',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  for(const mode of ['docked','busy','unconfirmed','older','blank','502','disconnected']){
    const d=fixture();
    const reader=new Reader(d);
    const mock=Object.assign(new EventEmitter(),{options:{},connected:mode!=='disconnected',end(){}});
    const abort=new AbortController();
    d.connect=()=>{
      d.ecovacs.client=mock;
      queueMicrotask(()=>d.ecovacs.emit('ready'));
    };
    const posts=[];
    axios.defaults.adapter=async config=>{
      const body=JSON.parse(config.data);
      posts.push(body);
      const name=body.cmdName;
      const replies={getBattery:{value:88},getChargeState:mode==='unconfirmed'?{}:{isCharging:mode==='docked'?1:0},
        getPos:{deebotPos:{x:1,y:-2,a:90,invalid:1}},getError:{code:[]},
        getRelocationState:{state:'break',mode:'lift',isHasMap:false},
        getCleanInfo_V2:{state:mode==='busy'?'clean':'idle'}};
      if(name==='getCleanInfo_V2')setImmediate(()=>abort.abort());
      if(name==='move'){
        if(mode==='502')throw Object.assign(Error('bad gateway'),{response:{status:502}});
        return {config,status:200,data:''};
      }
      return {config,status:200,data:{ret:'ok',resp:{
        header:{fwVer:'2.3.9',hwVer:mode==='older'&&name==='getCleanInfo_V2'?'0.0.1':'0.1.1'},
        body:{code:0,data:replies[name]}}}};
    };
    const {delivery}=await observeDriveStop(d,reader,abort.signal);
    if(['blank','502'].includes(mode)){
      assert.equal(posts.length,7);
      const post=posts[6];
      assert.equal(post.cmdName,'move');
      assert.equal(post.td,'m');
      assert.equal(post.payload.header.pri,2);
      assert.deepEqual(Object.keys(post.payload.body.data).sort(),['act','bdTaskID']);
      assert.equal(post.payload.body.data.act,'stop');
      assert.equal(delivery.stop.http,mode==='502'?502:200);
      if(mode==='blank'){
        assert.equal(delivery.stop.accepted,null);
        assert.equal(delivery.stop.disposition,'empty');
        assert.equal(delivery.stop.deviceCode,null);
      }
      assert.equal(delivery.turnSent,false);
      assert.equal(delivery.physicalStopConfirmed,false);
    }else{
      assert.equal(delivery.attempted,false);
      assert.equal(posts.length,6);
    }
    assert.deepEqual(posts.slice(0,6).map(p=>p.cmdName),
      ['getBattery','getChargeState','getPos','getRelocationState','getError','getCleanInfo_V2']);
  }
});

test('operator-present test matches the exact mapless setup once and rejects stale or changed setup',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  assert.throws(()=>supervisedTap(Date.now()-1)(fixture(),null),/closed/);
  assert.throws(()=>supervisedTap(Date.now()+3600000)(fixture(),null),/closed/);
  for(const ms of [0,'150',151,299,301,600,2000,Infinity,null]){
    assert.throws(()=>supervisedTap(Date.now()+15000)(fixture(),null,undefined,'right',ms),/duration/);
  }
  for(const mode of ['eligible','right','mapChanged','fault','missingHeading','charging','task','badLocation','wrongRobot']){
    const eligible=['eligible','right'].includes(mode);
    const tap=supervisedTap(Date.now()+15000);
    const d=fixture(),reader=new Reader(d),abort=new AbortController();
    d.connect=()=>{
      d.ecovacs.client=Object.assign(new EventEmitter(),{connected:true,options:{},end(){}});
      queueMicrotask(()=>{d.ecovacs.emit('ready');d.ecovacs.emit('ready');});
    };
    const moves=[];
    axios.defaults.adapter=async cfg=>{
      const body=JSON.parse(cfg.data);
      const replies={getBattery:{value:82},getChargeState:{isCharging:mode==='charging'?1:0},
        getPos:{deebotPos:{x:3,y:2,a:mode==='missingHeading'?null:1,invalid:1}},
        getRelocationState:{state:'break',mode:mode==='badLocation'?'auto':'lift',isHasMap:mode==='mapChanged'?1:0},
        getError:{code:mode==='fault'?[11]:[]},getCleanInfo_V2:{state:mode==='task'?'clean':'idle'}};
      if(body.cmdName==='move'){
        moves.push([body.td,body.payload.body.data.act,body.payload.body.data.a]);
        if(moves.length===3)setImmediate(()=>abort.abort());
        return {config:cfg,status:200,data:''};
      }
      if(body.cmdName==='getCleanInfo_V2'&&!eligible)setImmediate(()=>abort.abort());
      return {config:cfg,status:200,data:{ret:'ok',resp:{
        header:{fwVer:'2.3.9',hwVer:mode==='wrongRobot'&&body.cmdName==='getCleanInfo_V2'?'0.1.2':'0.1.1'},
        body:{code:0,data:replies[body.cmdName]}}}};
    };
    const result=await tap(d,reader,abort.signal,mode==='right'?'right':'left',mode==='right'?300:undefined);
    assert.deepEqual(moves,eligible?[['m',mode==='right'?'turnRight':'turnLeft',90],['m','stop',undefined],['m','stop',undefined]]:[]);
    assert.equal(result.delivery.attempted,eligible);
    if(eligible){
      const times=result.timeline.filter(event=>event.event.endsWith('submitted')).map(event=>event.ms);
      assert.equal(result.delivery.holdMs,mode==='right'?300:150);
      assert.ok(times[1]-times[0]>=result.delivery.holdMs-10);
      assert.ok(times[2]-times[0]>=590);
    }
    assert.throws(()=>tap(fixture(),null),/closed/);
  }
});

test('feedback requires an ordered report sequence and never turns idle into proof of braking',()=>{
  const start={event:'right submitted',ms:1500};
  const manual={event:'CleanReport',state:'move',ms:1800};
  const idle={event:'CleanReport',state:'idle',ms:6500};
  const previous={event:'CleanReport',state:'idle',ms:1000};
  const read={state:'idle',motionState:null,versionMatch:true,position:{versionMatch:true,deviceCode:0},
    headingDeltaNative:-10,xyDeltaNative:0,validBoth:false};
  const result=buttonFeedback([previous,start,manual,idle],{after:[read]});
  assert.deepEqual(result,{submissionAttempted:true,manualModeReported:true,idleReportAfterManualMs:5000,
    idleHeadingDeltaNative:-10,idleXYDeltaNative:0,bothPositionsValid:false,
    wheelMotionConfirmed:false,physicalStopConfirmed:false});
  assert.equal(buttonFeedback([previous,start,manual]).idleReportAfterManualMs,null);
  assert.equal(buttonFeedback([start,idle]).idleReportAfterManualMs,null);
  assert.equal(buttonFeedback([manual,idle]).manualModeReported,false);
  assert.equal(buttonFeedback([]).submissionAttempted,false);
  for(const missing of [{state:'move'},{versionMatch:false},{position:null},{motionState:'working'}]){
    const partial=buttonFeedback([start,manual,idle],{after:[read,{...read,...missing}]});
    assert.equal(partial.idleHeadingDeltaNative,null);
    assert.equal(partial.idleXYDeltaNative,null);
    assert.equal(partial.bothPositionsValid,null);
  }
});

test('replay a synthetic mode and invalid heading through the controller without inferring motion', {timeout:16000},async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  const d=fixture(), reader=new Reader(d);
  const fakeBroker=Object.assign(new EventEmitter(),{options:{},connected:true,end:t.mock.fn()});
  d.connect=()=>{
    d.ecovacs.client=fakeBroker;
    queueMicrotask(()=>d.ecovacs.emit('ready'));
  };
  let taskCount=0,positionCount=0;
  const actions=[];
  const controller=new AbortController();
  axios.defaults.adapter=async config=>{
    const request=JSON.parse(config.data);
    const name=request.cmdName;
    if(name==='move'){
      actions.push(request.payload.body.data.act);
      return {config,status:200,data:''};
    }
    if(name==='getCleanInfo_V2'){
      taskCount++;
      if(taskCount===2)d.ecovacs.emit('CleanReport','move');
      if(taskCount===3)d.ecovacs.emit('CleanReport','idle');
    }
    if(name==='getPos')positionCount++;
    const replies={getBattery:{value:84},getChargeState:{isCharging:0},
      getCleanInfo_V2:{state:taskCount===2?'move':'idle'},
      getPos:{deebotPos:{x:11021,y:11122,a:positionCount===1?98:97,invalid:1}},
      getRelocationState:{state:'break',mode:'lift',isHasMap:false},getError:{code:[]}};
    if(name==='getPos'&&positionCount===3)setImmediate(()=>controller.abort());
    return {config,status:200,data:{ret:'ok',resp:{
      header:{fwVer:'2.3.9',hwVer:'0.1.1'},body:{code:0,data:replies[name]}}}};
  };
  const trial=await supervisedTap(Date.now()+13500)(d,reader,controller.signal,'left');
  assert.deepEqual(actions,['turnLeft','stop','stop']);
  assert.deepEqual(trial.timeline.filter(e=>e.event==='CleanReport').map(e=>e.state),['move','idle']);
  assert.deepEqual(trial.delivery.after.map(e=>[e.state,e.headingChanged,e.validBoth]),
    [['move',true,false],['idle',true,false]]);
  assert.deepEqual(trial.delivery.after.map(e=>[e.headingDeltaNative,e.xyDeltaNative]),[[-1,0],[-1,0]]);
  for(const response of [trial.delivery.turn,...trial.delivery.stops]){
    assert.equal(response.http,200);
    assert.equal(response.accepted,null);
    assert.equal(response.deviceCode,null);
  }
  assert.equal(trial.delivery.physicalStopConfirmed,false);
  assert.equal(trial.feedback.idleHeadingDeltaNative,-1);
  assert.equal(trial.feedback.bothPositionsValid,false);
  assert.equal(trial.feedback.wheelMotionConfirmed,false);
  assert.equal(trial.validPose,false);
  assert.equal(trial.clean,'idle');
  assert.equal(fakeBroker.end.mock.callCount(),1);
  assert.doesNotMatch(JSON.stringify(trial),/11021|11122|test-device/);
});

test('a trip home sends one request, only arriving counts, and STOP ends it even after the call returned',{timeout:60000},async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  for(const [name,robot,expected,state,requested] of [
    ['arrives',{arrives:5},['charge go'],'docked',true],
    ['already home',{dock:1},[],'docked',false],
    ['already on its way',{task:'goCharging',arrives:5},[],'docked',false],
    ['busy',{task:'clean'},[],'declined',false],
    ['fault',{fault:[103]},[],'declined',false],
    ['no window',{shut:true},[],'declined',false],
    ['gives up',{gives:3},['charge go'],'not_docked',true],
    ['ignores the request',{ignores:true},['charge go'],'not_docked',true],
    ['stopped on the way',{stopAt:3},['charge go','clean stop'],'stopped',true],
    ['stopped, but it goes on',{stopAt:3,stubborn:true},['charge go','clean stop'],'stopped',true],
    ['still going',{},['charge go'],'returning',true]
  ]){
    const sent=[];
    let {task='idle',dock=0}=robot,reads=0,cancel;
    axios.defaults.adapter=async config=>{
      const req=JSON.parse(config.data),data=req.payload?.body?.data;
      if(['charge','clean'].includes(req.cmdName)){
        assert.deepEqual([req.td,Object.keys(data).sort()],['q',['act','id']]);
        sent.push(req.cmdName+' '+data.act);
        if(req.cmdName==='charge'&&!robot.ignores)task='goCharging';
        if(req.cmdName==='clean'&&!robot.stubborn)task='idle';
      }
      if(req.cmdName==='getChargeState'&&sent.length+(robot.task?1:0)>0){
        reads++;
        if(reads===robot.arrives){dock=1;task='idle';}
        if(reads===robot.gives)task='idle';
        if(reads===robot.stopAt)void cancel();
      }
      const replies={charge:{},clean:{},getBattery:{value:99},getChargeState:{isCharging:dock},getError:{code:robot.fault??[]},
        getCleanInfo_V2:{state:task,cleanState:{motionState:task==='goCharging'?'working':undefined}}};
      return {config,status:200,data:{ret:'ok',resp:{header:{fwVer:'2.3.9',hwVer:'0.1.1'},body:{code:0,data:replies[req.cmdName]}}}};
    };
    const signal=AbortSignal.timeout(12000);
    const result=await withSignal(signal,()=>returnHome(fixture(),{signal,canGo:()=>!robot.shut,onStop:fn=>{cancel=fn;},watchMs:700,pollMs:25}));
    assert.deepEqual([sent,result.state,result.requested],[expected,state,requested],name);
    if(state==='stopped')assert.equal(result.stopConfirmed,!robot.stubborn,name);
    if(name==='still going'){
      // Outside the call, as a person pressing STOP later would.
      assert.equal(await cancel(),true);
      await cancel();
      assert.deepEqual(sent,['charge go','clean stop']);
    }
  }
});

test('status takes only getters, omits coordinates and stops on a refusal',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  const seen=[];
  const replies={getChargeState:{isCharging:0},getCleanInfo_V2:{state:'idle'},
    getPos:{deebotPos:{x:11223,y:11324,a:354,invalid:1}},getRelocationState:{state:'required'},
    getError:{code:[0]},getWorkState:{robotState:{state:'idle'},paused:false}};
  axios.defaults.adapter=async config=>{
    const {cmdName,td}=JSON.parse(config.data);
    seen.push([cmdName,td]);
    return {config,status:200,data:{ret:'ok',resp:{body:{code:0,data:replies[cmdName]}}}};
  };
  const results=await readDriveStatus(fixture(),{includeWorkState:true});
  assert.deepEqual(seen,Object.keys(replies).map(name=>[name,'q']));
  assert.equal(results.getPos.invalid,1);
  assert.equal(results.getPos.numericHeading,true);
  assert.equal(results.getChargeState.isCharging,0);
  assert.equal(results.getWorkState.paused,false);
  assert.doesNotMatch(JSON.stringify(results),/11223|11324/);
  axios.defaults.adapter=async config=>({config,status:200,data:{ret:'fail',error:'permission denied'}});
  const failed=await readDriveStatus(fixture());
  assert.deepEqual(Object.keys(failed),['getChargeState']);
  assert.equal(failed.getChargeState.disposition,'access rejected');
});

test('reports are bounded and private, never reconnect, and require verified TLS',async t=>{
  const d=fixture();
  const reader=new Reader(d);
  const mock=Object.assign(new EventEmitter(),{options:{},end:t.mock.fn()});
  const abort=new AbortController();
  d.connect=()=>{
    d.ecovacs.client=mock;
    queueMicrotask(()=>{
      d.ecovacs.emit('ready');
      d.ecovacs.emit('Position',{x:11425,y:11526,a:1,invalid:0});
      d.ecovacs.emit('CleanReport','idle');
      d.ecovacs.emit('BatteryInfo',83);
      abort.abort();
    });
  };
  d.ecovacs.rejectUnauthorized=false;
  await assert.rejects(observeReports(d,reader,2),/verified/);
  d.ecovacs.rejectUnauthorized=true;
  const r=await observeReports(d,reader,3,abort.signal);
  assert.equal(r.outcome,'cancelled');
  assert.equal(r.clean,'idle');
  assert.equal(r.battery,83);
  assert.deepEqual(r.counts,{Position:1,CleanReport:1,BatteryInfo:1});
  assert.equal(mock.options.reconnectPeriod,0);
  assert.equal(mock.end.mock.callCount(),1);
  assert.equal(mock.end.mock.calls[0].arguments[0],true);
  assert.doesNotMatch(JSON.stringify(r),/11425|11526/);
});

test('report transport enforces TLS and the expected broker per instance',t=>{
  const d=fixture();
  const other=fixture();
  const original=other.ecovacs.mqtt;
  d.ecovacs.serverAddress='unexpected.local';
  assert.throws(()=>verifyReportBroker(d),/endpoint/);
  d.ecovacs.serverAddress='mq-na.ecouser.net';
  const calls=[];
  d.ecovacs.mqtt={connect:(url,opts)=>{calls.push({url,opts});}};
  verifyReportBroker(d);
  const url='mqtts://mq-na.ecouser.net:8883';
  assert.throws(()=>d.ecovacs.mqtt.connect(url,{rejectUnauthorized:false}));
  assert.throws(()=>d.ecovacs.mqtt.connect('mqtts://other.ecouser.net:8883',{rejectUnauthorized:true}));
  d.ecovacs.mqtt.connect(url,{rejectUnauthorized:true});
  assert.equal(calls.length,1);
  assert.equal(calls[0].opts.rejectUnauthorized,true);
  assert.equal(calls[0].opts.servername,'mq-na.ecouser.net');
  assert.equal(calls[0].opts.reconnectPeriod,0);
  assert.equal(calls[0].opts.ca===undefined||calls[0].opts.ca.includes('BEGIN CERTIFICATE'),true);
  assert.equal(other.ecovacs.mqtt,original);
});

test('idle comparison can measure jitter without disclosing a pose or legitimizing invalid coordinates',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  let a=49144,state='idle',motionState;
  const seen=[];
  axios.defaults.adapter=async config=>{
    const {cmdName:name}=JSON.parse(config.data);
    seen.push(name);
    const data=name==='getPos'?{deebotPos:{x:11627,y:11728,a,invalid:1}}:{state,cleanState:{motionState}};
    return {config,status:200,data:{ret:'ok',resp:{header:{fwVer:'2.3.9',hwVer:'0.1.1'},body:{code:0,data}}}};
  };
  const sample=idleComparison(fixture());
  assert.equal((await sample()).baseline,true);
  assert.equal((await sample()).headingChanged,false);
  a++;
  const result=await sample();
  assert.equal(result.headingChanged,true);
  assert.equal(result.positionValid,false);
  assert.doesNotMatch(JSON.stringify(result),/4914[45]|11627|11728/);
  state='clean';
  assert.equal((await sample()).available,false);
  state='idle';
  motionState='moving';
  assert.equal((await sample()).available,false);
  assert.deepEqual(seen,[...Array(3).fill(['getCleanInfo_V2','getPos']).flat(),'getCleanInfo_V2','getCleanInfo_V2']);
});

test('speaker control checks the initial level, firmware and range before one write with readback',async t=>{
  const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
  const original=axios.defaults.adapter;
  t.after(()=>{axios.defaults.adapter=original;});
  let volume=5,total=10,fwVer='2.3.9',drop=false;
  const sent=[];
  axios.defaults.adapter=async cfg=>{
    const req=JSON.parse(cfg.data);
    sent.push(req.cmdName);
    if(req.cmdName==='setVolume'){
      if(drop)throw Error('lost response');
      volume=req.payload.body.data.volume;
    }
    return {config:cfg,status:200,data:{ret:'ok',resp:{
      header:{fwVer,hwVer:'0.1.1'},body:{code:0,data:{total,volume,other:'hidden'}}}}};
  };
  await assert.rejects(readSpeakerLevel(fixture('wrong')));
  await assert.rejects(setSpeakerLevel(fixture(),5,8));
  await assert.rejects(setSpeakerLevel(fixture(),10,11));
  assert.deepEqual(sent,[]);
  assert.equal((await setSpeakerLevel(fixture(),4,5)).attempted,false);
  assert.equal((await setSpeakerLevel(fixture(),5,5)).attempted,false);
  total=100;
  assert.equal((await setSpeakerLevel(fixture(),5,6)).attempted,false);
  total=10;fwVer='unknown';
  assert.equal((await setSpeakerLevel(fixture(),5,6)).attempted,false);
  assert.deepEqual(sent.splice(0),Array(4).fill('getVolume'));
  fwVer='2.3.9';
  assert.deepEqual(await setSpeakerLevel(fixture(),5,7),{
    attempted:true,before:5,after:7,verified:true,acknowledged:true});
  assert.deepEqual(sent.splice(0),['getVolume','setVolume','getVolume']);
  drop=true;
  assert.equal((await setSpeakerLevel(fixture(),7,6)).verified,false);
  assert.deepEqual(sent,['getVolume','setVolume','getVolume']);
});
