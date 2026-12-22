import {homeTrip,publicError,SafeFailure,signIn,supervisedTrial,withSignal} from '../stock.mjs';

// A quick screen before asking for browser approval. The live preflight always
// reads the robot again and checks more conditions immediately before the tap.
// With a person's window on the PC the robot may leave its dock, forward only.
export function checkSetup(battery,charging,idle,mayLeave=false){
  const blockers=[];
  if(!Number.isFinite(battery))blockers.push('battery_unknown');
  else if(battery<25)blockers.push('below_25_percent');
  if(charging!==false&&!(charging&&mayLeave))blockers.push(charging?'charging':'off_dock_unconfirmed');
  if(idle!==true)blockers.push('idle_unconfirmed');
  return {batteryPercent:battery??null,charging:charging??null,idle:idle??null,
    ...(charging&&mayLeave?{forwardOnly:true}:{}),blockers,setupClear:blockers.length===0,physicalCommandSent:false};
}

export async function driveSetup(signal,open=signIn,mayLeave=false){
  const stop=AbortSignal.any([signal,AbortSignal.timeout(25000)]);
  return withSignal(stop,async()=>{
    const reader=await open(undefined,undefined,undefined,true);
    const {results,battery,charge,clean}=await reader.poll();
    return checkSetup(results.GetBatteryState==='response'?battery:null,
      results.GetChargeState!=='response'?null:charge==='charging'?true:charge==='idle'?false:null,
      results.GetCleanState==='response'&&clean!=null?clean==='idle':null,mayLeave);
  });
}

// What a host sees of one tap. Two answered releases are requests, not proof of a stop.
export function tapReport(report,result){
  const d=report?.delivery;
  const attempted=d?.attempted===true||report?.feedback?.submissionAttempted===true;
  const stops=d?.stops??[];
  const dock=d?.before?.getChargeState?.isCharging;
  const task=d?.before?.getCleanInfo_V2?.state;
  const setup=checkSetup(d?.before?.getBattery?.battery,
    [0,false,'0'].includes(dock)?false:[1,true,'1'].includes(dock)?true:null,task==null?null:task==='idle',
    result.direction==='forward');
  return {...result,attempted,state:attempted?'submitted':d?.attempted===false?'declined':'unconfirmed',
    ...(d?.before?{batteryPercent:setup.batteryPercent,charging:setup.charging,blockers:setup.blockers}:{}),
    stopAttempts:stops.length,stopResponses:stops.filter(s=>s.http===200).length,
    manualModeReported:report?.feedback?.manualModeReported===true,
    idleAfterManualMs:report?.feedback?.idleReportAfterManualMs??null,
    ...(typeof d?.reason==='string'?{reason:d.reason}:{})};
}

// What a person who opened the window should also hear about: a dock left behind, a
// return that was cancelled or began, a fault, and the robot's own idea of the change.
// Its pose is in native units and only means something when both readings are valid.
function roomReport(report){
  const d=report?.delivery,f=report?.feedback,before=d?.before;
  const task=[...(report?.timeline??[])].reverse().find(e=>e.event==='CleanReport')?.state??d?.after?.at(-1)?.state;
  const contacts=(report?.timeline??[]).filter(e=>e.event==='ChargeState').at(-1)?.state;
  const docked=[1,true,'1'].includes(before?.getChargeState?.isCharging);
  return {docked,...(docked&&d?.attempted===true?{note:'It may start home by itself some 15 seconds after it leaves its charging contacts. Go on without a long pause.'}:{}),
    taskBefore:before?.getCleanInfo_V2?.state??null,taskAfter:task??null,
    ...(contacts?{chargeReport:contacts}:{}),
    ...(d?.returnCancelled===undefined?{}:{returnCancelled:d.returnCancelled}),
    ...(before?.getError?.faultCodes?.length?{faultCodes:before.getError.faultCodes}:{}),
    location:[before?.getRelocationState?.state??null,before?.getRelocationState?.method??null],
    ...(Number.isFinite(f?.idleXYDeltaNative)?{poseChange:{distance:Math.round(f.idleXYDeltaNative),
      heading:f.idleHeadingDeltaNative??null,valid:f.bothPositionsValid===true}}:{}),
    ...(typeof report?.outcome==='string'&&report.outcome!=='complete'?{reports:report.outcome}:{})};
}

// No guessing based on elapsed time or the duration of a phrase. This is
// attached to a single authenticated response and cannot reopen once lost.
export function callDrive(direction,signal,trial=supervisedTrial,onDispatch){
  if(!['forward','backward','left','right'].includes(direction))throw Error('Invalid direction.');
  const loss=new AbortController();
  const active=AbortSignal.any([signal,loss.signal]);
  let last=-Infinity,deadline=-Infinity,lastAt=0,watch,task,fresh=()=>false;
  let result={direction,holdMs:150,state:'not_started',attempted:false,physicalStopConfirmed:false};
  const stop=()=>{clearTimeout(watch);loss.abort();};
  const live=()=>!active.aborted&&performance.now()-last<750&&Date.now()-lastAt<900&&
    Date.now()>=lastAt-150&&fresh();
  const canDispatch=()=>live()&&deadline-performance.now()>1500;
  function beat(event,videoFresh){
    if(active.aborted)return;
    const now=Date.now(),tick=performance.now();
    if(event?.active!==true||!Number.isSafeInteger(event.at)||!Number.isSafeInteger(event.remaining)||
       event.at<=lastAt||now-event.at>700||event.at-now>150||event.remaining<=0||event.remaining>26000||
       (task&&tick-last>=750)||!videoFresh())return stop();
    last=tick;lastAt=event.at;fresh=videoFresh;
    deadline=Math.min(deadline===-Infinity?Infinity:deadline,tick+event.remaining-Math.max(0,now-lastAt));
    if(!task&&!canDispatch())return stop();
    clearTimeout(watch);
    watch=setTimeout(stop,Math.min(750,Math.max(0,deadline-tick)));
    if(task)return;
    result.state='preflight';
    // The outer scope stays alive until both releases and report cleanup finish.
    // A normal End Call only cancels pending motion, never the observer.
    let report,finished=false;
    task=withSignal(signal,async()=>{
      report=await trial(now+45000,direction,150,{signal:active,canDispatch,onDispatch});
      finished=true;
    }).catch(error=>{
      // A disconnect can land while the releases drain. Keep what they reported.
      if(!finished)throw error;
    }).then(()=>{result=tapReport(report,result);})
      .catch(()=>{result={...result,state:'unconfirmed',attempted:null};});
  }
  return {beat,stop,async finish(){stop();await task;return result;}};
}

// One tap under the window a person opened on the PC. The permit, the picture and
// the host's own signal must all hold at the moment of dispatch. Losing any of them
// during the tap releases the button early. The controller sends its releases anyway.
export async function permittedTap(direction,holdMs,{permit,fresh,signal,trial=supervisedTrial,onDispatch}){
  const result={direction,holdMs,state:'declined',attempted:false,physicalStopConfirmed:false};
  const active=AbortSignal.any([signal,permit.signal]);
  const canDispatch=()=>!active.aborted&&permit.live()&&fresh();
  let report,finished=false,sent=false,outcome;
  try{
    if(!canDispatch())throw new SafeFailure('No fresh picture or no open window on the PC.');
    await withSignal(signal,async()=>{
      report=await trial(Date.now()+45000,direction,holdMs,
        {signal:active,canDispatch,permit,onDispatch(){sent=true;onDispatch?.();}});
      finished=true;
    });
    outcome={...tapReport(report,result),...roomReport(report)};
  }catch(error){
    // A host can leave while the releases drain. Keep what they reported.
    outcome=finished?{...tapReport(report,result),...roomReport(report)}:
      sent?{...result,state:'unconfirmed',attempted:null}:{...result,reason:publicError(error)};
  }
  permit.settle({attempted:outcome.attempted,confirmed:outcome.stopResponses>=2,last:direction,docked:outcome.docked===true});
  return outcome;
}

// Sends the robot home under the same permission. STOP on the PC ends the trip, and so
// does a window that hangs or crashes. Time running out or a disconnect does not, since
// the robot is only doing what it does by itself.
export async function sendHome({permission,signal,trip=homeTrip}){
  const permit=permission.take({direction:'home'});
  let result={state:'declined',requested:false},sent=null;
  try{
    result=await withSignal(signal,()=>trip({signal,canGo:()=>!signal.aborted&&permit.live(),onStop(cancel){
      sent=true;
      const ended=()=>{if(!['expired','disconnected'].includes(permission.status().state))void cancel();};
      if(permit.signal.aborted)ended();
      else permit.signal.addEventListener('abort',ended,{once:true});
    }}));
  }catch(error){result=sent?{state:'unconfirmed',requested:null}:{...result,reason:publicError(error)};}
  permit.settle({attempted:result.requested===false?false:true,confirmed:true,last:'home'});
  return result;
}

// Only the explicit combined operation requests progress. A legacy single JSON
// reply can still carry speech but it never triggers a movement.
export async function readCallStream(body,notify){
  let pending='',total=0,result;
  const decoder=new TextDecoder('utf-8',{fatal:true});
  try{
    for await(const bytes of body){
      total+=bytes.length;
      if(total>700000)throw Error('Call response too large');
      pending+=decoder.decode(bytes,{stream:true});
      let index;
      while((index=pending.indexOf('\n'))!==-1){
        const event=JSON.parse(pending.slice(0,index));
        pending=pending.slice(index+1);
        if(result)throw Error('Unexpected call data');
        if(event.result){
          result=event.result;
          notify({active:false});
        }else notify(event);
      }
    }
    if(!result||pending||decoder.decode())throw Error('Incomplete call response');
    return result;
  }finally{notify({active:false});}
}
