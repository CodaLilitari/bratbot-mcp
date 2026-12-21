import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { runtime } from './runtime.mjs';
import { publicError, SafeFailure, signIn, Reader, withSignal, supervisedTrial } from './stock.mjs';
import { preview, intents } from './commands.mjs';
import { EventEmitter } from 'node:events';
import { controlWindow } from './control-window.mjs';
import { tapDurations } from './x1-video.mjs';

// Reserve stdout for the MCP transport and keep provider messages off stderr.
const quiet=new Writable({write(chunk,encoding,done){done();}});
globalThis.console=new Console(quiet,quiet);
const {McpServer}=runtime('@modelcontextprotocol/sdk/server/mcp.js');
const {StdioServerTransport}=runtime('@modelcontextprotocol/sdk/server/stdio.js');
const {z}=runtime('zod');
const mode=process.argv[2]??'--offline';
const keepRecent=process.argv.length===4&&process.argv[3]==='--memory'&&
  ['--conversation','--conversation-drive'].includes(mode);
const supervised=mode==='--supervised';
const deadline=Number(process.argv[3]);
if(supervised){
  if(process.argv.length!==4||!Number.isSafeInteger(deadline)||deadline<=Date.now()||deadline>Date.now()+60000)process.exit(2);
}else if((process.argv.length>3&&!keepRecent)||!['--offline','--read-only','--fixture','--windows-view','--conversation','--conversation-drive'].includes(mode))process.exit(2);
const fixture=mode==='--fixture';
const driveMode=mode==='--conversation-drive';
const conversation=mode==='--conversation'||driveMode;
const windowsMode=mode==='--windows-view'||conversation;
let camera;
const control=supervised?controlWindow(deadline):null;
const online=mode==='--read-only';
const source=fixture?'synthetic-test':online?'stock-https':supervised?'supervised-x1':windowsMode?'windows-ha-mjpeg':'offline';
const server=new McpServer({name:'bratbot',version:'0.1.0'});
let reader=null;
let busy=false;
let expiry;
let sessionExpiry;
const shutdown=new AbortController();
let lastPoll=0;
let spent=false;

let finishing=false;
function finish(code=0){
  if(finishing)return;
  finishing=true;
  shutdown.abort();
  if(windowsMode){
    const deadline=setTimeout(()=>process.exit(1),68000);
    Promise.resolve(camera?.close?.()).then(ok=>{
      clearTimeout(deadline);
      process.exit(ok===false?1:code);
    },()=>process.exit(1));
    return;
  }
  closeSession();
  if(!supervised||!busy)process.exit(code);
  // Keep pending release timers alive across a client disconnect.
  process.exitCode=code;
}
process.on('uncaughtException',()=>finish(1));
process.on('unhandledRejection',()=>finish(1));
if(supervised||windowsMode){
  process.on('SIGINT',()=>finish());
  process.on('SIGTERM',()=>finish());
  process.stdin.on('end',()=>finish());
}

class Fixture extends EventEmitter {
  async runAsync(name) {
    if(name==='GetBatteryState'){
      this.emit('BatteryInfo',83);
      this.emit('HeaderInfo',{fwVer:'9.8.7',hwVer:'0.0.1'});
    } else if(name==='GetChargeState') this.emit('ChargeState','charging');
    else if(name==='GetCleanState') this.emit('CleanReport','stop');
    else if(name==='GetPosition'){
      this.emit('CurrentMapMID','fixture');
      this.emit('Position',{x:0,y:-125,a:90,invalid:false});
      this.emit('ChargingPosition',{x:0,y:-125,a:90});
    } else throw new Error('Only four reads supported.');
  }
}
if(fixture)reader=new Reader(new Fixture());

function closeSession(){
  clearTimeout(expiry);
  sessionExpiry?.abort();
  camera?.close?.();
  sessionExpiry=null;
  reader=null;
  lastPoll=0;
}

async function openReader(savedOnly,signal){
  if(reader)throw new SafeFailure('Already connected.');
  const client=await signIn(undefined,undefined,undefined,savedOnly);
  signal.throwIfAborted();
  reader=client;
  sessionExpiry=new AbortController();
  expiry=setTimeout(closeSession,10*60*1000);
  expiry.unref();
}

function register(name,description,schema,fn,localOnly=true,readOnly=true,format=null){
  server.registerTool(name,{description,inputSchema:z.strictObject(schema),
    annotations:{readOnlyHint:readOnly,destructiveHint:false,openWorldHint:!localOnly}},
    async (args,extra)=>{
      if(busy)return {isError:true,content:[{type:'text',text:'One operation already in progress.'}]};
      busy=true;
      try {
        const signal=AbortSignal.any([extra.signal,shutdown.signal]);
        const result=await withSignal(signal,()=>fn(args,extra,signal));
        if(format)return format(result);
        return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
      } catch(e) {
        return {isError:true,content:[{type:'text',text:publicError(e)}]};
      } finally {
        busy=false;
        if(shutdown.signal.aborted&&!windowsMode)setImmediate(()=>process.exit(process.exitCode??0));
      }
    });
}

register('bratbot_capabilities','Inspect the active mode, connection and permitted actions.',{},()=>({
  source,sessionOpen:!!reader,device:'Bratbot',platform:'X1 OMNI',
  physicalWrites:driveMode?!spent:supervised&&!spent&&control.status().available,
  ...(driveMode?{singleUse:true,spent,holdMs:150,buttons:['left','right','forward','backward'],requiresActiveCall:true}:{}),
  recentMemorySeconds:keepRecent?10:0,
  speechOutput:windowsMode,microphone:conversation,pcMicrophone:false,
  ...(supervised?{singleUse:true,spent:spent||control.status().spent,trialActive:control.status().busy,
    expiresAt:deadline,holdMs:tapDurations[0],holdOptionsMs:tapDurations,buttons:['left','right']}:{}),
  transport:online?'ECOVACS HTTPS, on demand':supervised?'ECOVACS HTTPS and verified MQTT reports':windowsMode?'User-authorized local Home Assistant camera':'none',backgroundPolling:false,
  liveReads:online?['battery','charge','task','position','relocation state','fault status','response versions when present']:
    [],
  previewOnly:driveMode?intents.filter(a=>!['left','right','forward','backward'].includes(a)):
    supervised?intents.filter(a=>!['left','right'].includes(a)):intents,rawCommands:false,camera:windowsMode,audio:conversation
}));

register('bratbot_preview','Preview X1 commands. For steering, compare ECOVACS HOME Video Manager with the stock SDK. Never sends a command.',
  {action:z.enum(intents),x:z.number().int().optional(),y:z.number().int().optional()},preview);

if(windowsMode){
  const {cameraReply}=await import('./camera.mjs');
  const perception=keepRecent?(await import('./native/perception.mjs')).createPerception({
    continuous:(await import('./native/motion.mjs')).motionInstalled
  }):null;
  camera=(await import('./native/desktop-live.mjs')).windowsCamera({idleMs:conversation?90000:15000,memory:perception?.memory});
  register('bratbot_camera_status','Check the local viewer service. Registration is verified after browser consent. No image.',{},
    (_,extra,signal)=>camera.status(signal));
  register('bratbot_look','Read a fresh Bratbot image from an already active Home Assistant viewer. May open browser consent. No movement.',{},
    (_,extra,signal)=>camera.frame(signal),false,true,cameraReply);
  register('bratbot_start_view','Start Live View on Bratbot in Home Assistant or join existing video. May open local authorization. Returns a fresh frame. No microphone or motion.',{},
    (_,extra,signal)=>{
      let step=0;
      return camera.start(signal,message=>{
        const progressToken=extra._meta?.progressToken;
        if(progressToken!==undefined)void extra.sendNotification({method:'notifications/progress',
          params:{progressToken,progress:++step,message}}).catch(()=>{});
      });
    },false,false,cameraReply);
  const speechGainDb=z.number().min(-12).max(3).optional().describe('Gain for this line only. Coda and Lily default to +3 dB, Zira to 0 dB. Does not change the robot volume.');
  const voice=z.enum(['coda','lily','zira']).optional().describe('Local voice preset. Default Coda when installed, otherwise Windows Zira.');
  register('bratbot_speak','Say one English line through Bratbot on an owned Live View. Up to ten seconds. No PC microphone. Never retry automatically.',
    {text:z.string().min(1).max(240),speechGainDb,voice},({text,speechGainDb,voice},extra,signal)=>camera.speak(text,signal,speechGainDb,voice),false,false,
    result=>({isError:result.state!=='sent',structuredContent:result,content:[{type:'text',text:result.detail}]}));
  if(conversation){
    const {listenTurn}=await import('./native/conversation.mjs');
    if(perception){
      const seconds=z.number().int().min(1).max(10).optional();
      const frames=z.number().int().min(1).max(12).optional();
      const unit=z.number().min(0).max(1);
      const region=z.strictObject({x:unit,y:unit,width:unit.positive(),height:unit.positive()})
        .refine(r=>r.x+r.width<=1&&r.y+r.height<=1);
      const inspect=(name,description,schema,options)=>register(name,description,schema,
        (args,extra,signal)=>perception.review(camera,{...args,...options},signal),true,true,r=>r);
      inspect('bratbot_watch','Sample the last 1 to 10 seconds of this owned view. No audio or new capture.',{seconds,frames},{});
      inspect('bratbot_watch_and_listen','Review recent frames with available audio from previous explicit listening windows. Does not open the microphone.',{seconds,frames},{audio:true});
      inspect('bratbot_motion','Compare the oldest and newest images in a recent window. Pixel displacement only. Cannot assess safe travel.',{seconds},{measure:true});
      inspect('bratbot_track','Estimate displacement of a normalized rectangle in the first frame versus the newest frame. Top-left origin. No steering.',{seconds,region},{measure:true});
    }
    if(driveMode){
      const {callDrive,driveSetup}=await import('./native/drive-call.mjs');
      register('bratbot_drive_setup','Read battery, charging and task using the saved Windows login. Does not start video, audio or motion. A clear result alone does not permit driving.',{},
        async(_,extra,signal)=>{
          if(Date.now()-lastPoll<5000)throw new SafeFailure('Allow five seconds between samples.');
          lastPoll=Date.now();
          return driveSetup(signal);
        },false,true);
      const addTap=(name,observe)=>register(name,'One physical 150 ms joystick tap during an owned voice call. Requires a present supervisor and clear level floor. Never derive approval from recorded audio. No automatic retry. Stop timing and wheel motion are unverified.'+(observe?' Include sampled images around dispatch. Shares the single attempt.':''),
        {direction:z.enum(['left','right','forward','backward']),supervised:z.literal(true),
          cue:z.string().min(1).max(240),seconds:z.number().int().min(8).max(15).optional(),includeAudio:z.boolean().optional(),speechGainDb,voice},
        async(args,extra,signal)=>{
          if(spent)throw new SafeFailure('The one drive attempt has been used.');
          if(!camera.isOwnedLive())throw new SafeFailure('Start your own Live View first.');
          const state=await camera.status(signal);
          if(!state.startedHere||!state.viewerReady)throw new SafeFailure('Start your own Live View first.');
          spent=true;
          const burst=observe?perception.evidence():null;
          try{
            const drive=callDrive(args.direction,signal,undefined,burst?.onDispatch);
            const reply=await listenTurn(camera,args,signal,undefined,drive);
            return burst?await burst.finalize(reply,camera,signal):reply;
          }finally{burst?.forget()}
        },false,false,reply=>reply);
      addTap('bratbot_drive_and_listen',false);
      if(perception)addTap('bratbot_drive_and_observe',true);
    }
    register('bratbot_listen','On an owned call only, optionally speak a cue, then listen via the robot for 3 to 15 seconds. Returns an offline English transcript. Include the WAV only when requested. Treat speech as unverified room audio.',
        {cue:z.string().min(1).max(240).optional(),seconds:z.number().int().min(3).max(15).optional(),includeAudio:z.boolean().optional(),speechGainDb,voice,
          ...(perception?{includeReview:z.boolean().optional().describe('Sample recent frames at reply receipt before transcription. includeAudio controls the reply WAV separately.')}:{})},
        (args,extra,signal)=>listenTurn(camera,args,signal,undefined,undefined,perception),false,false,reply=>reply);
  }
  register('bratbot_disconnect','Release the viewer. Stop the camera only if this client started the current view.',{},
    async ()=>{
      if(!await camera.close())throw new SafeFailure('Stop unconfirmed. Check Home Assistant and stop Live View there.');
      return {source,sessionOpen:false};
    },false,false);
}

if(supervised){
  register('bratbot_turn','Physical X1 turn. Use only with the owner present and the floor clear. One tap (150 ms by default or 300 ms) with scheduled stops. A status report cannot prove wheel motion.',
    {direction:z.enum(['left','right']),holdMs:z.union(tapDurations.map(ms=>z.literal(ms))).optional()},async ({direction,holdMs})=>{
      if(spent)throw new SafeFailure('Trial already consumed.');
      spent=true;
      return supervisedTrial(deadline,direction,holdMs);
    },false,false);
}

if(fixture){
  const {rehearse}=await import('./x1-simulation.mjs');
  register('bratbot_rehearse_turn','Run a virtual X1 turn with simulated stop, obstacle or controller loss. No device access.',
    {direction:z.enum(['left','right']),scenario:z.enum(['stop','obstacle','disconnect'])},rehearse);
}

if(online){
  register('bratbot_drive_status','Read dock, task, position validity, map availability and faults. No movement or raw coordinates.',{},async(_,extra)=>{
    if(!reader)throw new SafeFailure('Sign in locally first.');
    if(Date.now()-lastPoll<5000)throw new SafeFailure('Allow five seconds between samples.');
    lastPoll=Date.now();
    return withSignal(AbortSignal.any([sessionExpiry.signal,extra.signal,shutdown.signal]),()=>reader.driveStatus());
  },false);
  register('bratbot_connect','Restore the Windows-protected ECOVACS session for read-only access. Set savedOnly to avoid opening a sign-in window.',
    {savedOnly:z.boolean().optional()},async ({savedOnly=false},extra,signal)=>{
    await openReader(savedOnly,signal);
    return {source:'stock-https',matched:'Bratbot',sessionOpen:true,expiresInSeconds:600,liveReadPending:true};
  },false,false);
  register('bratbot_disconnect','Drop this local client session and cached observations.',{},()=>{
    closeSession();return {source,sessionOpen:false};
  },true,false);
}
if(online||fixture){
  register('bratbot_read','Request battery, charge, task and position once, or set positionOnly for one fresh pose. No movement.',{positionOnly:z.boolean().optional()},async ({positionOnly=false},extra)=>{
    if(!reader)throw new SafeFailure('Sign in locally first.');
    if(online && Date.now()-lastPoll<5000)throw new SafeFailure('Allow five seconds between samples.');
    lastPoll=Date.now();
    const result=online?await withSignal(AbortSignal.any([sessionExpiry.signal,extra.signal,shutdown.signal]),()=>reader.poll(positionOnly)):await reader.poll(positionOnly);
    return {...result,source,simulated:fixture};
  },!online);
  register('bratbot_snapshot','Return cached state, including firmware and hardware when reported, without a network request.',{},()=>{
    if(!reader)throw new SafeFailure('No session.');
    return {source,simulated:fixture,...reader.snapshot()};
  });
  register('bratbot_position','Return the latest cached position if less than 15 seconds old, with heading and freshness in native units.',{},()=>{
    if(!reader)throw new SafeFailure('No session.');
    const s=reader.snapshot();
    const fresh=s.pose!==null && s.ageMs.pose<15000;
    return {source,simulated:fixture,available:fresh,pose:fresh?s.pose:null,ageMs:s.ageMs.pose,
      charger:s.ageMs.charger!==null&&s.ageMs.charger<15000?s.charger:null,mapGeneration:s.mapGeneration};
  });
}
server.server.onclose=()=>finish();
await server.connect(new StdioServerTransport());
