import {createRequire} from 'node:module';
import {X509Certificate} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {runtime} from './runtime.mjs';
import {loadClient, matchDevice, SafeFailure, withSignal} from './stock.mjs';
import {permitDurations,tapDurations,videoMessage} from './x1-video.mjs';

const sdk=runtime('ecovacs-deebot/library/command');
const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;

// Optional, fingerprint-pinned vendor public CA. No Android installation required.
// Use it for this SDK MQTT instance only. Do not change HTTPS or OS trust.
export function verifyReportBroker(device) {
  const session=validate(device);
  const host='mq-na.ecouser.net';
  const endpoint='mqtts://'+host+':8883';
  if(session.serverAddress!==host || session.protocol!=='mqtts' ||
      Number(session.serverPort)!==8883 || session.client)
    throw new SafeFailure('Unexpected X1 report endpoint.');
  const provider=session.mqtt;
  session.mqtt={connect(url,options){
    if(url!==endpoint||options.rejectUnauthorized!==true)
      throw new SafeFailure('Unverified report connection refused.');
    const path=join(process.env.LOCALAPPDATA,'BratbotMCP','vendor-public.pem');
    const root=existsSync(path)?new X509Certificate(readFileSync(path)):null;
    if(root&&root.fingerprint256.replaceAll(':','').toLowerCase()!=='5fbdadfb97457e60f9ac6b4982c3a998d5d292043bcd7d832ed7897497fc49ac')
      throw new SafeFailure('ECOVACS root did not match the reviewed certificate.');
    return provider.connect(url,{...options,ca:root?.toString(),servername:host,
      rejectUnauthorized:true,reconnectPeriod:0,connectTimeout:9000});
  }};
}

// Never include service strings or object dumps in console results.
function disposition(data) {
  if(data==null || data==='')return 'empty';
  if(typeof data!=='object')return 'unrecognized';
  const marker=data.ret??data.result??data.success??data.status;
  if(marker==='ok'||marker===true||marker==='success')return 'success marker';
  const reason=String(data.error??data.message??data.msg??'').toLowerCase();
  if(/auth|login|denied|permission/.test(reason))return 'access rejected';
  if(/parameter|argument|invalid|unsupported|not support|unknown|type error/.test(reason))return 'unsupported request';
  if(/timeout|time out/.test(reason))return 'timed out';
  if(marker===false||['fail','failed','error'].includes(marker))return 'failure marker';
  return 'unrecognized';
}

function validate(device) {
  const session=device?.ecovacs;
  if(!session?.vacuum || session.rejectUnauthorized!==true ||
      matchDevice([session.vacuum]).class!==device.deviceClass || device.getPlatformType()!=='X1')
    throw new SafeFailure('Expected the verified Bratbot X1 client.');
  return session;
}

// The Android cloud's ct=m and the SDK portal's td=m are DIFFERENT routes.
// This checks the latter with a getter. Do not infer delivery from HTTP status.
function oneBatteryRead(session,td) {
  return readOnce(session,new sdk.GetBatteryState(),td);
}

const getters=new Set(['getBattery','getChargeState','getCleanInfo_V2','getPos','getRelocationState','getWorkState','getError','getLiveLaunchPwdState','getVolume']);

export async function readSpeakerLevel(device){
  return readOnce(validate(device),new sdk.GetVolume());
}
// Compare before changing. Use only the reported X1 ten-step volume control.
// Never repeat a write if the response was lost. Read the actual level back.
export async function setSpeakerLevel(device,expected,target){
  const session=validate(device);
  const valid=n=>Number.isInteger(n)&&n>=0&&n<=10;
  if(!valid(expected)||!valid(target)||Math.abs(expected-target)>2)
    throw new SafeFailure('Expected a change of at most two levels on a ten-step volume scale.');
  const level=reply=>reply.accepted===true&&reply.deviceCode===0&&reply.versionMatch===true&&
    reply.total===10&&valid(reply.volume)?reply.volume:null;
  const before=level(await readSpeakerLevel(device));
  if(before!==expected||before===target)return {attempted:false,before};
  const command=new sdk.SetVolume(target),params=sdk.getRequestObject(session,command);
  const fields=params.payload?.body?.data;
  if(params.cmdName!=='setVolume'||params.td!=='q'||fields?.volume!==target||
      Object.keys(fields).some(key=>!['volume','id'].includes(key)))
    throw new SafeFailure('Unexpected volume request.');
  const sent=await postOnce(session,command,params);
  await wait(600);
  const after=level(await readSpeakerLevel(device));
  return {attempted:true,before,after,verified:after===target,acknowledged:sent.accepted===true&&sent.deviceCode===0};
}
const flag=value=>[1,'1',true,'true','on'].includes(value)?true:
  [0,'0',false,'false','off'].includes(value)?false:null;

// SDK metadata only. Neither flag is a grant to watch a video stream.
export async function readVideoSettings(device) {
  const result=await readOnce(validate(device),new sdk.GetLiveLaunchPwdState());
  const reported=result.accepted===true&&result.deviceCode===0;
  return {reported,launchFlag:reported?result.launchFlag:null,pinConfigured:reported?result.pinConfigured:null,
    versionMatch:result.versionMatch??null};
}
const validLabel=value=>Number.isSafeInteger(value)||typeof value==='boolean'||
  ['0','1','true','false','idle','move','pause','paused','working','clean','stop','charging','goCharging','returning',
   'goCharging-washing','goCharging-ae','goCharging-aew','washing','drying',
   'ok','fail','failed','success','required','relocating','moving','localizing','start','end'].includes(value)
  ? value : value==null?null:'other';

function summarize(name,data){
  switch(name){
    case 'getVolume':return {volume:Number.isInteger(data?.volume)?data.volume:null,
      total:Number.isInteger(data?.total)?data.total:null};
    case 'getLiveLaunchPwdState':return {launchFlag:flag(data?.state),pinConfigured:flag(data?.hasPwd)};
    case 'getError': {
      const codes=Array.isArray(data?.code)?data.code:[data?.code];
      // The X1 SDK defines an empty error-code array as no current errors, and 0 or 100
      // as an operational robot. An absent code, in contrast, supplies no evidence.
      const faults=codes.filter(code=>![0,'0',100,'100'].includes(code));
      return {faultFree:!faults.length,reportedCodes:codes.length,
        faultCodes:faults.map(Number).filter(Number.isSafeInteger)};
    }
    case 'getBattery':
      return {battery:Number.isInteger(data?.value)&&data.value>=0&&data.value<=100?data.value:null};
    case 'getChargeState':return {isCharging:validLabel(data?.isCharging)};
    case 'getCleanInfo_V2':return {state:validLabel(data?.state),motionState:validLabel(data?.cleanState?.motionState)};
    case 'getPos': {
      const p=data?.deebotPos;
      return {present:p!=null,invalid:validLabel(p?.invalid),numericXY:[p?.x,p?.y].every(Number.isFinite),
        numericHeading:Number.isFinite(p?.a)};
    }
    case 'getWorkState':return {robot:validLabel(data?.robotState?.state),paused:validLabel(data?.paused)};
    case 'getRelocationState':return {
      state:data?.state==='break'?'break':validLabel(data?.state),
      method:['lift','manu','appoint','slot','recover','goCharging','auto'].includes(data?.mode)?data.mode:null,
      hasMap:[0,1,false,true].includes(data?.isHasMap)?Boolean(data.isHasMap):null};
  }
}

async function readOnce(session, command, td='q', positionSample) {
  const params=sdk.getRequestObject(session,command);
  if(!getters.has(params.cmdName)||params.td!=='q'||(td!=='q'&&!(td==='m'&&params.cmdName==='getBattery')))
    throw new SafeFailure('Unexpected status request.');
  params.td=td;
  return postOnce(session,command,params,positionSample);
}

async function postOnce(session,command,params,positionSample) {
  const td=params.td;
  const url=sdk.getRequestUrl(session,command,params);
  const target=new URL(url);
  if(!target.pathname.endsWith('/iot/devmanager.do') || target.searchParams.get('td')!==td)
    throw new SafeFailure('Unexpected SDK device-manager route.');
  const headers=sdk.getRequestHeaders(session,params);
  const start=performance.now();
  let outcome;
  try {
    const {data,status}=await axios.post(url,params,{headers,signal:AbortSignal.timeout(params.cmdName==='move'?2000:6500)});
    // This portal returns an empty 200 even for a command that changes the
    // task. Represent the lack of an acknowledgement separately from failure.
    const responseType=disposition(data);
    const accepted=responseType==='empty'?null:(data?.ret==='ok'||data?.result==='ok');
    const {code,data:reply}=data?.resp?.body??{};
    const fields=accepted && code===0?summarize(params.cmdName,reply):{};
    if(positionSample && params.cmdName==='getPos' && fields.present)
      positionSample(reply.deebotPos);
    const header=data?.resp?.header;
    const versionMatch=header?.fwVer==='2.3.9' && header?.hwVer==='0.1.1';
    const serviceCode=data?.errno??data?.code??data?.errCode??data?.statusCode;
    outcome={http:status,accepted,disposition:responseType,deviceCode:Number.isSafeInteger(code)?code:null,...fields,
      ...(header?{versionMatch}:{}),
      serviceCode:/^-?\d{1,8}$/.test(String(serviceCode))?Number(serviceCode):null};
  }catch(e){
    const http=e?.response?.status;
    outcome={accepted:false,http:Number.isInteger(http)?http:null,
      error:['ERR_CANCELED','ECONNRESET','ETIMEDOUT','ENOTFOUND','ECONNABORTED'].includes(e?.code)?e.code:'request failed'};
  }
  return {mode:td,ms:Math.round(performance.now()-start),...outcome};
}

// Deliberately distinct from the normal reader. No action parameter, no retry.
const stopOnly=Symbol('stop-only');
const supervisedLeft=Symbol('supervised-left');
const supervisedRight=Symbol('supervised-right');
const supervisedCall=Symbol('supervised-call');
const isTap=kind=>kind===supervisedLeft||kind===supervisedRight||kind===supervisedCall;
const directions=['left','right','forward','backward'];
export async function observeDriveStop(device,reader,signal) {
  return observeReports(device,reader,35,signal,stopOnly);
}

// One operator-present tap. Accept a confirmed localized pose or the specific
// lifted, mapless setup observed on this X1. Neither authorizes navigation.
export function supervisedTap(until,voice=null) {
  const created=Date.now();
  let consumed=false;
  return (device,reader,signal,direction='left',holdMs=tapDurations[0])=>{
    if(voice){
      if(!directions.includes(direction)||!voice.permit&&holdMs!==150||!(voice.signal instanceof AbortSignal)||!voice.canDispatch())
        throw new SafeFailure('No active drive call.');
    }else if(!['left','right'].includes(direction))throw new SafeFailure('Expected left or right.');
    if(!(voice?.permit?permitDurations:tapDurations).includes(holdMs))throw new SafeFailure('Unknown tap duration.');
    if(consumed||!Number.isSafeInteger(until)||until-created>60000||Date.now()>=until||Date.now()<created)
      throw new SafeFailure('One-time joystick window closed.');
    consumed=true;
    const expiry=AbortSignal.timeout(Math.max(0,until-Date.now()));
    const kind=voice?supervisedCall:direction==='left'?supervisedLeft:supervisedRight;
    return observeReports(device,reader,24,signal?AbortSignal.any([signal,expiry]):expiry,kind,{created,until,holdMs,voice,direction});
  };
}

function driveSubmission(session,action) {
  const isStop=action==='stop_drive';
  if(!isStop && !directions.includes(action))throw new SafeFailure('Unexpected drive action.');
  const message=videoMessage(action);
  const command=new sdk.Move(message.payload.body.data.act);
  const params=sdk.getCommandRequestObject(session,command,message.payload);
  params.td='m';
  const body=params.payload?.body?.data;
  if(params.cmdName!=='move'||(isStop ?
     body?.act!=='stop'||Object.hasOwn(body,'a') :
     ['left','right'].includes(action)?body?.act!==(action==='left'?'turnLeft':'turnRight')||body.a!==90:
     body?.act!==action||body.a!==0))
    throw new SafeFailure('Unexpected X1 steering message.');
  return ()=>postOnce(session,command,params);
}

async function runPulse(session,signal,mark,direction,holdMs) {
  const submitTurn=driveSubmission(session,direction);
  const start=performance.now();
  // Cancelling a gesture releases it. A release has its own short deadline.
  const release=async()=>{
    mark('stop submitted');
    try {
      return await withSignal(AbortSignal.timeout(2300),driveSubmission(session,'stop_drive'));
    } catch {return {error:'unconfirmed release'};}
  };
  signal.throwIfAborted();
  // The backup goes out at 600 ms. A longer hold gets it 300 ms after its release is
  // due, or 300 ms after someone cuts it short.
  const due=Math.max(600,holdMs+300);
  const cut=new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  const first=wait(holdMs,null,{signal}).catch(()=>{}).then(release);
  const backup=(due===600?wait(due):Promise.race([wait(due),cut.then(()=>wait(300))])).then(release);
  mark(direction+' submitted');
  const turn=await withSignal(signal,submitTurn).catch(()=>({error:'unconfirmed turn',http:null}));
  const stops=[first,backup];
  if(performance.now()-start>=due)stops.push(release());
  return {turn,stops:await Promise.all(stops),turnAttempted:true,direction,holdMs};
}

// A robot that loses its charging contacts can start back to its station by itself.
// Under a person's permission, end that task. One send, no retry.
async function cancelReturn(session,signal) {
  const command=new sdk.Stop();
  const params=sdk.getRequestObject(session,command);
  const {act,id,...extra}=params.payload?.body?.data??{};
  if(params.cmdName!=='clean'||params.td!=='q'||act!=='stop'||Object.keys(extra).length)
    throw new SafeFailure('Unexpected task stop.');
  await postOnce(session,command,params);
  for(let n=0;n<8;n++){
    await wait(400,null,{signal});
    const task=await readOnce(session,new sdk.GetCleanState_V2());
    if(task.accepted&&task.deviceCode===0&&task.state==='idle')return true;
  }
  return false;
}

async function driveTrial(session,signal,mark,kind,window) {
  const before={};
  const permit=window?.voice?.permit;
  const started=performance.now();
  let baseline,returnCancelled;
  const turning=isTap(kind);
  // Use the same baseline for the stop-only comparison as for the side buttons.
  const checks=[sdk.GetBatteryState,sdk.GetChargeState,sdk.GetPosition,sdk.GetRelocationState,
    sdk.GetError,sdk.GetCleanState_V2];
  const readAll=async()=>{
    for(const Getter of checks){
      signal.throwIfAborted();
      const command=new Getter();
      const reply=await readOnce(session,command,'q',p=>{baseline=p;});
      before[command.name]=reply;
      if(!reply.accepted||reply.deviceCode!==0||!reply.versionMatch)return false;
    }
    return true;
  };
  const refuse=reason=>({before,attempted:false,reason,...(returnCancelled===undefined?{}:{returnCancelled})});
  if(!await readAll())return refuse('Missing fresh matching robot response');
  if(permit&&before.getCleanInfo_V2.state==='goCharging'&&before.getError.faultFree&&before.getBattery.battery>=25){
    if(!window.voice.canDispatch())return refuse('Call or video no longer fresh at dispatch');
    // It turned to go home, so the picture this move was based on is out of date.
    returnCancelled=await cancelReturn(session,signal);
    return refuse(returnCancelled?'The robot had started home and may have turned. That is cancelled. Look again before the next move':
      'The robot is returning to its dock and did not stop');
  }
  // From its dock the robot can only go forward, and only while a person watches it
  // through the window on the PC. Every other move needs it off the dock.
  const dock=before.getChargeState.isCharging;
  const docked=[1,'1',true].includes(dock);
  const task=before.getCleanInfo_V2;
  if(permit&&docked&&window.direction!=='forward')return refuse('On its dock the robot can only go forward');
  if(permit&&task.state==='goCharging')return refuse('The robot is returning to its dock');
  if(!(before.getBattery.battery>=25)||!([0,'0',false].includes(dock)||permit&&docked)||
     task.state!=='idle'||![null,'idle','stop'].includes(task.motionState)||
     performance.now()-started>4500||!session.client?.connected)
    return refuse(permit?'Battery under 25 percent, busy, or no quick answer and live reports':
      'No fresh, idle, off-dock baseline with live reports connection');
  const {getError:fault,getPos:position,getRelocationState:location}=before;
  const localized=[0,false].includes(position.invalid) && location.state==='ok';
  const lifted=location.hasMap===false && location.state==='break' && location.method==='lift';
  // A pose matters for navigation. With a person watching through the window on the PC
  // nothing is steered by it, so it is reported and never required.
  const matchesSetup=!!permit || position.numericXY && position.numericHeading &&
    (localized || lifted && position.invalid===1);
  if(!fault.faultFree)return refuse('The robot reports a fault');
  if(!matchesSetup||Object.values(before).some(read=>read.ms>1000))
    return refuse('Slow response or position inconsistent with this test');
  signal.throwIfAborted();
  let submission;
  if(turning){
    if(!window || Date.now()<window.created || Date.now()>=window.until)
      return refuse('Joystick window expired before dispatch');
    if(kind===supervisedCall){
      const {voice,direction}=window;
      if(!voice?.canDispatch()||voice.signal.aborted||!session.client?.connected)
        return refuse('Call or video no longer fresh at dispatch');
      // Losing voice or video releases the button. Keep the report listener alive
      // independently so we can still observe the return to idle.
      const pulse=runPulse(session,AbortSignal.any([signal,voice.signal]),mark,direction,window.holdMs);
      // Observe only after runPulse has scheduled both releases. Diagnostics
      // never await inference on the steering or release path.
      try{voice.onDispatch?.();}catch{}
      submission=await pulse;
    }else{
      submission=await runPulse(session,signal,mark,kind===supervisedRight?'right':'left',window.holdMs);
    }
  } else {
    mark('stop submitted');
    submission={stop:await driveSubmission(session,'stop_drive')(),turnSent:false};
  }
  const after=[];
  for(const delay of (turning?[100,5900]:[700,5900])){
    if(signal.aborted || [401,403,429].includes((submission.stop??submission.turn).http))break;
    try {await wait(delay,null,{signal});} catch {break;}
    mark('read task');
    const observation=await readOnce(session,new sdk.GetCleanState_V2());
    after.push(observation);
    if(!observation.accepted || observation.deviceCode!==0 || !observation.versionMatch)break;
    if(!signal.aborted){
      mark('read position');
      const sample=await readOnce(session,new sdk.GetPosition(),'q',p=>{
        const measured=[baseline?.a,p.a].every(Number.isFinite);
        // No absolute home coordinates, no assumed angular units or wrapping.
        // Only compare in the same validity state on the same firmware.
        const sameFlag=baseline?.invalid===p.invalid;
        const xy=[baseline?.x,baseline?.y,p.x,p.y].every(Number.isFinite);
        observation.headingChanged=measured&&sameFlag ? baseline.a!==p.a : null;
        observation.validBoth=measured && xy && [baseline?.invalid,p.invalid].every(flag=>flag===0||flag===false);
        observation.headingDeltaNative=measured&&sameFlag ? p.a-baseline.a : null;
        observation.xyDeltaNative=xy&&sameFlag ? Math.hypot(p.x-baseline.x,p.y-baseline.y) : null;
      });
      observation.position=sample;
      if(!sample.accepted||sample.deviceCode!==0||!sample.versionMatch){
        observation.headingChanged=observation.headingDeltaNative=observation.xyDeltaNative=null;
        observation.validBoth=false;
        break;
      }
    }
  }
  return {before,attempted:true,...submission,after,...(returnCancelled===undefined?{}:{returnCancelled}),physicalStopConfirmed:false};
}

// Send the robot back to its station. It drives itself, as it does from the app. A
// person's window on the PC must be open, and STOP there ends the trip, even after this
// has returned. One request, no retry. Reaching the charging contacts is the only success.
export async function returnHome(device,{canGo,onStop,signal,watchMs=100000,pollMs=2000}) {
  loadClient();
  const session=validate(device);
  const read=async Getters=>{
    const seen={};
    for(const Getter of Getters){
      signal.throwIfAborted();
      const command=new Getter(),reply=await readOnce(session,command);
      if(!reply.accepted||reply.deviceCode!==0||!reply.versionMatch)return null;
      seen[command.name]=reply;
    }
    return seen;
  };
  const docked=seen=>[1,'1',true].includes(seen.getChargeState.isCharging);
  const first=await read([sdk.GetBatteryState,sdk.GetChargeState,sdk.GetError,sdk.GetCleanState_V2]);
  const report=(state,more={})=>({state,requested:false,batteryPercent:first?.getBattery.battery??null,...more});
  if(!first)return report('declined',{reason:'Missing fresh matching robot response'});
  if(docked(first))return report('docked');
  const task=first.getCleanInfo_V2.state;
  if(!first.getError.faultFree)return report('declined',{reason:'The robot reports a fault',faultCodes:first.getError.faultCodes});
  if(!['idle','goCharging'].includes(task))return report('declined',{reason:'The robot is busy with a task'});
  if(!canGo())return report('declined',{reason:'No open window on the PC'});
  const requested=task==='idle',began=performance.now();
  const after=(state,more={})=>report(state,{requested,seconds:Math.round((performance.now()-began)/1000),...more});
  const {promise:stopped,resolve:stop}=Promise.withResolvers();
  let ending=null;
  onStop(()=>{
    ending??=withSignal(AbortSignal.timeout(9000),()=>cancelReturn(session,AbortSignal.timeout(8000))).catch(()=>false);
    stop();
    return ending;
  });
  if(requested){
    const command=new sdk.Charge();
    const params=sdk.getRequestObject(session,command);
    const {act,id,...extra}=params.payload?.body?.data??{};
    if(params.cmdName!=='charge'||params.td!=='q'||act!=='go'||Object.keys(extra).length)
      throw new SafeFailure('Unexpected return request.');
    await postOnce(session,command,params);
  }
  let resting=0;
  while(performance.now()-began<watchMs){
    await Promise.race([wait(pollMs,null,{signal}),stopped]);
    if(ending)return after('stopped',{stopConfirmed:await ending});
    const now=await read([sdk.GetChargeState,sdk.GetCleanState_V2]);
    if(!now)continue;
    if(docked(now))return after('docked');
    // Give the request a moment to turn into a task before calling it a refusal.
    resting=now.getCleanInfo_V2.state==='idle'?resting+1:0;
    if(resting>=4)return after('not_docked',{reason:'The robot stopped before it reached its charging contacts'});
  }
  return after('returning');
}

export async function readDriveStatus(device,{includeWorkState=false}={}) {
  loadClient();
  const session=validate(device);
  const results={};
  const commands=[sdk.GetChargeState,sdk.GetCleanState_V2,sdk.GetPosition,sdk.GetRelocationState,sdk.GetError];
  if(includeWorkState)commands.push(sdk.GetWorkState);
  for(const Getter of commands){
    const cmd=new Getter();
    const reply=await readOnce(session,cmd);
    results[cmd.name]=reply;
    if(!reply.accepted || reply.deviceCode!==0)break;
  }
  return results;
}

// Invalid localization makes a sample unusable for navigation. Compare only
// for idle jitter, keeping the original coordinates and heading in memory.
export function idleComparison(device) {
  loadClient();
  const session=validate(device);
  let baseline=null;
  let busy=false;
  return async function sample() {
    if(busy)throw new SafeFailure('Comparison in progress.');
    busy=true;
    try{
      const state=await readOnce(session,new sdk.GetCleanState_V2());
      if(!state.versionMatch||state.state!=='idle'||![null,'idle','stop'].includes(state.motionState))
        return {available:false,reason:'No verified idle state'};
      let sample;
      const result=await readOnce(session,new sdk.GetPosition(),'q',p=>{
        sample={x:p.x,y:p.y,a:p.a,invalid:p.invalid};
      });
      if(!result.versionMatch||!result.numericHeading||!result.numericXY||!sample)
        return {available:false,reason:'No fresh numeric sample'};
      const first=baseline===null;
      baseline??=sample;
      return {available:true,baseline:first,positionValid:sample.invalid===0||sample.invalid===false,
        flagChanged:sample.invalid!==baseline.invalid,headingChanged:sample.a!==baseline.a,
        xyChanged:sample.x!==baseline.x||sample.y!==baseline.y,ms:result.ms};
    }finally{busy=false;}
  };
}

export async function checkBatteryDelivery(device) {
  loadClient();
  const session=validate(device);
  const query=await oneBatteryRead(session,'q');
  if(query.battery==null)return {query,message:null};
  const message=await oneBatteryRead(session,'m');
  return {query,message};
}

// Report only what the separate channels actually showed. In particular an
// idle event before a submission, or before manual mode, cannot confirm a return.
export function buttonFeedback(timeline,delivery) {
  const start=timeline.findIndex(e=>['left submitted','right submitted','forward submitted','backward submitted','stop submitted'].includes(e.event));
  const subsequent=start<0?[]:timeline.slice(start+1);
  const manual=subsequent.findIndex(e=>e.event==='CleanReport'&&e.state==='move');
  const idle=manual<0?null:subsequent.slice(manual+1).find(e=>e.event==='CleanReport'&&e.state==='idle');
  const latest=delivery?.after?.at(-1);
  const verifiedIdle=latest?.state==='idle'&&[null,'idle','stop'].includes(latest.motionState)&&
    latest.versionMatch&&latest.position?.versionMatch&&latest.position.deviceCode===0;
  return {
    submissionAttempted:start>=0,
    manualModeReported:manual>=0,
    idleReportAfterManualMs:idle?idle.ms-timeline[start].ms:null,
    idleHeadingDeltaNative:verifiedIdle?latest.headingDeltaNative??null:null,
    idleXYDeltaNative:verifiedIdle?latest.xyDeltaNative??null:null,
    bothPositionsValid:verifiedIdle?latest.validBoth??null:null,
    wheelMotionConfirmed:false,physicalStopConfirmed:false
  };
}

// The SDK receives this account device's reports. The default is passive.
// No topic arguments, MQTT publishing or raw payload logging.
export async function observeReports(device,reader,seconds,signal,compare=false,window=null) {
  verifyReportBroker(device);
  const session=validate(device);
  if(!Number.isInteger(seconds)||seconds<1||seconds>120)
    throw new SafeFailure('Invalid report duration.');
  signal?.throwIfAborted();
  const counts={};
  const timeline=[];
  const closedSignal=new AbortController();
  const scope=signal?AbortSignal.any([signal,closedSignal.signal]):closedSignal.signal;
  let comparison;
  let reports=0;
  const categories={};
  const count=topic=>{
    reports++;
    const type=String(topic).split('/')[2];
    const name=/^(?:on|report)(?:Battery|ChargeState|WorkState|CleanInfo(?:_V2)?|Speed|Pos|RelocationState|Move|MoveState|MotionState|DrivingWheel|Stats|Error)$/.test(type)?type:'other';
    categories[name]=(categories[name]??0)+1;
  };
  const allowed=['CleanReport','ChargeState','Position','WorkState','BatteryInfo','RelocationState','ErrorCode'];
  let submitted=false;
  // Under a person's permission the robot may start on its dock, or just have left it and
  // turned back. The reads right before a tap decide that. Once the tap is out, a robot
  // that starts any task of its own still ends it.
  const permit=window?.voice?.permit,leaving=!!permit&&window.direction==='forward';
  const unexpected=(name,value)=>{
    switch(name){
      case 'CleanReport':return value!=='idle'&&!(submitted?value==='move':permit&&['returning','paused','move'].includes(value));
      case 'ChargeState':return value!=='idle'&&!(leaving&&value==='charging')&&!(permit&&!submitted&&value==='returning');
      case 'BatteryInfo':return !Number.isFinite(value)||value<25;
      case 'ErrorCode':return ![0,'0',100,'100'].includes(value);
      case 'RelocationState':return !permit&&!['ok','break'].includes(value);
    }
  };
  const started=performance.now();
  let readyMs=null, timer,client;
  const {promise,resolve}=Promise.withResolvers();
  const abort=()=>resolve('cancelled');
  signal?.addEventListener('abort',abort,{once:true});
  const listeners=allowed.map(name=>{
    const fn=value=>{
      counts[name]=(counts[name]??0)+1;
      if(timeline.length<24)timeline.push({event:name,ms:Math.round(performance.now()-started),
        ...(['CleanReport','ChargeState','RelocationState'].includes(name)?{state:validLabel(value)}:{})});
      if((isTap(compare)||compare===stopOnly)&&unexpected(name,value)){
        closedSignal.abort();
        resolve('conflicting report');
      }
    };
    session.on(name,fn);
    return [name,fn];
  });
  const connected=()=>{
    if(readyMs!==null||scope.aborted)return;
    readyMs=Math.round(performance.now()-started);
    clearTimeout(timer);
    timer=setTimeout(()=>resolve('complete'),seconds*1000);
    if(compare===stopOnly||isTap(compare)){
      const mark=event=>{
        if(directions.some(d=>event===d+' submitted')||(event==='stop submitted'&&compare===stopOnly))submitted=true;
        timeline.push({event,ms:Math.round(performance.now()-started)});
      };
      comparison=driveTrial(session,scope,mark,compare,window).catch(()=>({interrupted:true,physicalStopConfirmed:false}));
      if(compare===supervisedCall)void comparison.then(()=>resolve('complete'));
    }
    if(compare===true){
      comparison=(async()=>{
        await wait(3000,null,{signal:scope});
        timeline.push({event:'query sent',ms:Math.round(performance.now()-started)});
        const query=await oneBatteryRead(session,'q');
        if(query.battery==null)return {query,message:null};
        await wait(5500,null,{signal:scope});
        timeline.push({event:'one-way read sent',ms:Math.round(performance.now()-started)});
        return {query,message:await oneBatteryRead(session,'m')};
      })().catch(()=>({interrupted:true}));
    }
  };
  const error=e=>{
    closedSignal.abort();
    const code=String(e?.code);
    resolve(['ENOTFOUND','ECONNREFUSED','ETIMEDOUT','ECONNRESET','EHOSTUNREACH',
      'ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','SELF_SIGNED_CERT_IN_CHAIN'].includes(code)?code:'connection error');
  };
  const closed=()=>{closedSignal.abort();resolve('disconnected');};
  try {
    timer=setTimeout(()=>resolve('connect timeout'),10000);
    session.once('ready',connected);
    device.connect();
    client=session.client;
    client.options.reconnectPeriod=0;
    client.on('message',count);
    client.on('error',error);
    client.once('close',closed);
    const outcome=await promise;
    closedSignal.abort();
    const delivery=await comparison;
    const {battery,charge,clean,pose}=reader.snapshot();
    return {outcome,readyMs,elapsedMs:Math.round(performance.now()-started),
      ...(isTap(compare)||compare===stopOnly?{feedback:buttonFeedback(timeline,delivery)}:{}),
      reports,categories,counts,timeline,delivery,battery,charge,clean,validPose:!!pose};
  }finally{
    closedSignal.abort();
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
    for(const [name,fn] of listeners)session.off(name,fn);
    session.off('ready',connected);
    client?.off('message',count);
    client?.off('error',error);
    client?.off('close',closed);
    client?.end(true);
  }
}
