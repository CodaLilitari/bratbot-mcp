import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {Console} from 'node:console';
import {Writable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {reasons,managedLive,viewerFailure} from './native/desktop-live.mjs';
import {setupCamera} from './native/ha-setup.mjs';
import {windowViewer} from './native/ha-viewer.mjs';
import {demoSource} from './native/demo.mjs';

const messages={
  registration:'Checking the local Home Assistant service…',
  settings:'Checking whether steering is available…',
  authorize:'Approve the local Home Assistant connection in your browser.',
  checking:'Checking whether a camera session is already active…',
  starting:'Starting Live View through Home Assistant…',
  waiting:'Waiting for the robot to send video…',
  frames:'Home Assistant received video. Opening the stream…',
  advancing:'Checking for a fresh frame…'
};

async function tap(direction,signal){
  const {supervisedTrial,withSignal}=await import('./stock.mjs');
  signal.throwIfAborted();
  return withSignal(signal,()=>supervisedTrial(Date.now()+30000,direction,150));
}

// The GUI receives only sanitized state and video. The command pipe never
// accepts account information, arbitrary network destinations or robot IDs.
export function panel({demo,inSight=false,emit,open,setup=setupCamera,
    turn=tap,now=()=>performance.now()}){
  if(inSight&&demo)throw Error('Choose one viewer mode.');
  const viewer=!demo&&!inSight&&!open?windowViewer():null;
  open??=demo?demoSource:(signal,options)=>managedLive(signal,{...options,viewer:viewer.open});
  let stream,closed=false,spent=false,pending,cleaning,failedStop=false;
  const state=(state,detail,canTurn=false)=>emit({kind:'state',state,detail,canTurn});
  const fresh=s=>!!s&&s===stream&&!s.cancel.signal.aborted&&s.sequence>0&&
    now()-s.last<2000&&Date.now()-s.wall<2000&&Date.now()>=s.wall;
  const finish=s=>{
    if(!s||s!==stream)return cleaning??Promise.resolve(!failedStop);
    stream=null;
    clearInterval(s.watch);
    s.cancel.abort();
    if(!s.source&&!s.opening)return Promise.resolve(!failedStop);
    const release=async()=>{
      try{
        const view=s.source??await s.opening;
        if(await view?.close?.()===false)failedStop=true;
      }catch(e){if(s.source||e?.code==='STOP_UNCONFIRMED')failedStop=true;}
      return !failedStop;
    };
    cleaning=release().finally(()=>{cleaning=null;});
    return cleaning;
  };
  async function start(configure=false){
    if(stream||closed||pending||cleaning)return;
    if(failedStop){state('error',reasons.STOP_UNCONFIRMED);return;}
    const s=stream={cancel:new AbortController(),sequence:0,prev:0};
    const signal=s.cancel.signal;
    if(configure){
      try{
        const result=await setup(signal);
        if(signal.aborted)return;
        stream=null;
        state('setup',result==='linked'?'Camera linked. Press Start live view.':
          'Finish ECOVACS Live View in your browser, then press Start live view.');
      }catch{
        if(!signal.aborted){stream=null;state('error',reasons.NOT_RUNNING);}
      }
      return;
    }
    if(inSight){
      if(spent){finish(s);state('idle','This session has used its tap.');return;}
      s.wall=Date.now();s.last=now();
      s.watch=setInterval(()=>{
        if(!pending&&(now()-s.last>30000||Date.now()-s.wall>30000||Date.now()<s.wall)){
          finish(s);state('idle','The 30-second window expired. No tap sent.');
        }
      },200);
      state('sighted','Watch the robot directly. Keep the AUTO pause button within reach.',true);
      return;
    }
    state('opening',demo?'Starting the local synthetic test feed ...':'Opening the private Windows viewer ...');
    try{
      s.opening=open(AbortSignal.any([signal,AbortSignal.timeout(490000)]),{
        progress:step=>{if(s===stream&&messages[step])state('opening',messages[step]);}
      });
      s.source=await s.opening;
      if(signal.aborted)return;
      s.allowed=!demo&&s.source.canTurn===true;
      s.watch=setInterval(()=>{
        if(s===stream&&s.sequence&&!fresh(s)){
          state('stopping','Video stalled. Ending the camera session.');
          void finish(s).then(ok=>{if(!closed)state('error',ok?'Video stalled. Steering is off. Check Bratbot directly.':reasons.STOP_UNCONFIRMED);});
        }
      },200);
      while(!signal.aborted) {
        const f=await s.source.next(signal);
        if(signal.aborted)return;
        const age=Date.now()-Date.parse(f.capturedAt);
        const png=f.frame?.mimeType==='image/png'&&f.frame.data?.startsWith('iVBORw0KGgo');
        const jpeg=f.frame?.mimeType==='image/jpeg'&&f.frame.data?.startsWith('/9j/');
        if(!Number.isSafeInteger(f.sequence)||f.sequence<=s.prev||!Number.isFinite(age)||age< -250||age>1700||
          !(png||jpeg)||f.frame.data.length>3500000)
          throw Error('Invalid or stale frame');
        s.prev=f.sequence;s.last=now()-Math.max(0,age);s.wall=Date.now()-Math.max(0,age);
        if(!s.sequence)state('streaming',demo?'Simulated feed on this PC. No robot connected.':
          s.allowed?'Keep Bratbot in sight. Cloud stops can lag.':
          'View only. The Windows client could not confirm the X1 settings.',s.allowed&&!spent);
        await emit({kind:'frame',sequence:++s.sequence,[png?'png':'jpeg']:f.frame.data});
        await delay(45,null,{signal});
      }
    } catch(e) {
      if(signal.aborted)return;
      const ok=await finish(s);
      if(closed)return;
      state(e?.code==='NOT_LINKED'?'setup':'error',!ok?reasons.STOP_UNCONFIRMED:demo?'The Windows synthetic test source did not start.':
        viewerFailure(e).detail);
    }
  }
  function input(op){
    if(closed)return;
    if(op==='setup'&&!inSight&&!demo)return start(true);
    if(op==='start')return start();
    if(op==='stop'||op==='close'){
      closed=op==='close';
      if(!closed)state('stopping','Ending the viewing session…');
      return Promise.all([finish(stream),pending]).then(async ([ok])=>{
        if(closed)await viewer?.close();
        if(!closed&&!stream)state(ok?'idle':'error',ok?'Viewer off.':reasons.STOP_UNCONFIRMED);
        return ok;
      });
    }
    if(demo||spent||pending||!['left','right'].includes(op)||!stream)return;
    if(inSight){
      if(now()-stream.last>=30000||Date.now()-stream.wall>=30000||Date.now()<stream.wall)return;
    }else if(!stream.allowed||!fresh(stream))return;
    const s=stream;
    spent=true;
    state('turning','Checking X1 for one short tap. Keep clear and watch the robot.');
    pending=(async()=>{
      try{
        const result=await turn(op,s.cancel.signal);
        const report=result?.delivery?.attempted===false?
          'Preflight declined the tap. No direction sent.':'Tap check finished. Inspect the robot to confirm it stopped.';
        if(inSight&&s===stream){finish(s);state('idle',report);}
        else if(fresh(s))state('streaming',report);
      }catch{
        if(inSight&&s===stream){finish(s);state('idle','Tap unconfirmed. Check Bratbot directly.');}
        else if(fresh(s))state('streaming','Tap unconfirmed. Check Bratbot directly.');
      }finally{pending=null;}
    })();
    return pending;
  }
  state('idle',demo?'Demo only. No robot or account access.':inSight?
    'Camera off. Use only beside Bratbot on an open, level floor.':'Viewer off. No camera stream or movement.');
  return input;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.length!==3||!['--demo','--live','--in-sight'].includes(process.argv[2]))process.exit(2);
  const quiet=new Writable({write(chunk,encoding,done){done();}});
  globalThis.console=new Console(quiet,quiet);
  const line=createInterface({input:process.stdin,crlfDelay:Infinity});
  let gone=false;
  function emit(event){
    if(gone)return;
    if(!process.stdout.write(JSON.stringify(event)+'\n')&&event.kind==='frame')
      return once(process.stdout,'drain');
  }
  const input=panel({demo:process.argv[2]==='--demo',inSight:process.argv[2]==='--in-sight',emit});
  const close=()=>{
    if(gone)return;
    gone=true;
    void Promise.resolve(input('close')).then(ok=>{if(ok===false)process.exitCode=1;},()=>{process.exitCode=1;});
    line.close();process.stdin.destroy();
  };
  process.stdout.on('error',close);
  process.once('SIGINT',close);process.once('SIGTERM',close);
  line.on('close',close);
  line.on('line',str=>{
    try {
      if(str.length>60)return;
      const msg=JSON.parse(str);
      if(msg&&Object.keys(msg).length===1&&typeof msg.op==='string'){
        if(msg.op==='close')close();else input(msg.op);
      }
    }catch{}
  });
}
