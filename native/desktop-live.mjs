import {SafeFailure,signIn,withSignal} from '../stock.mjs';
import {localService,homeVideo,notifyMemory,viewerIdle} from './ha-viewer.mjs';
import {synthesize,localVoices,renderLimitMs} from './synthesize.mjs';

const speechDetails={
  heard:'Received a short clip from the X1 microphone. Speech content is unverified.',
  no_receive_audio:'The X1 did not negotiate incoming audio.',
  no_audio:'No usable audio arrived during this turn.',
  decode_failed:'The incoming audio could not be converted.',
  sent:'WebRTC sent outgoing audio. Physical playback is unverified.',
  unconfirmed:'Audio delivery uncertain. Do not automatically repeat the line.',
  not_live:'Start a fresh Live View from this client first.',
  not_owned:'Speech requires a call started by this client.',
  busy:'Another operation is in progress.',
  interrupted:'Audio stopped early. Some words may have played.',
  sender_timeout:'The audio sender timed out. Some words may have played.',
  invalid_audio:'Invalid local audio format.',
  no_send_audio:'This call did not negotiate outbound audio.',
  call_in_use:'Another voice call is in progress. No speech sent.',
  call_status_unknown:'The X1 did not confirm its initial voice-call state. No speech sent.',
  call_start_failed:'The X1 did not acknowledge Start Call. No speech sent.',
  call_not_active:'The X1 did not report an active voice call. No speech sent.',
  call_stop_unconfirmed:'Voice call stop unconfirmed. Close Live View and verify the call ended.',
  unavailable:'The local Live View speech extension is unavailable.',
  admin_required:'The local speech extension requires a Home Assistant administrator.',
  sign_in:'Home Assistant authorization expired.',
  invalid_text:'Use one plain text line up to 240 characters.',
  too_long:'Shorten the line to ten seconds or less.',
  synthesis_failed:'Windows could not render the speech.',
  synthesis_slow:'The PC was too busy to prepare the speech in time. Nothing was said. Try again or use a shorter line.'
};
function speechResult(result,seconds){
  const state=typeof result?.state==='string'&&Object.hasOwn(speechDetails,result.state)?result.state:'unconfirmed';
  const safe={state,detail:speechDetails[state],microphone:false,playbackVerified:false};
  if(typeof result?.callActive==='boolean')safe.callActive=result.callActive;
  if(typeof result?.callClosed==='boolean')safe.callClosed=result.callClosed;
  if(Number.isSafeInteger(result?.callCode)&&Math.abs(result.callCode)<1000000)safe.callCode=result.callCode;
  if(state==='sent'||state==='heard'){
    const {packets,bytes,duration_ms}=result;
    if(![packets,bytes,duration_ms].every(v=>Number.isSafeInteger(v)&&v>0)||duration_ms>10000||bytes<=packets*3)
      return speechResult(null);
    Object.assign(safe,{packets,bytes,durationMs:duration_ms});
    if(!safe.callActive)return speechResult(null);
  }
  if(safe.callClosed===false||(['sent','heard'].includes(state)&&!safe.callClosed)){
    safe.state='call_stop_unconfirmed';
    safe.detail=speechDetails[safe.state];
  }else if(state==='heard'){
    if(!Number.isInteger(seconds)||seconds<3||seconds>15||typeof result.reply!=='string'||
       result.reply.length>4*Math.ceil(32000*seconds/3))return speechResult(null);
    const pcm=Buffer.from(result.reply,'base64');
    if(pcm.length<16000||pcm.length>32000*seconds||pcm.length%2||pcm.toString('base64')!==result.reply)
      return speechResult(null);
    let peak=0,power=0;
    for(let i=0;i<pcm.length;i+=2){
      const value=pcm.readInt16LE(i);
      peak=Math.max(peak,Math.abs(value));
      power+=value*value;
    }
    const wav=Buffer.alloc(44+pcm.length);
    wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
    wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);
    wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(pcm.length,40);pcm.copy(wav,44);
    Object.assign(safe,{replyMs:Math.round(pcm.length/32),peak,rms:Math.round(Math.sqrt(power/(pcm.length/2))),
      audioBlock:{type:'audio',mimeType:'audio/wav',data:wav.toString('base64')}});
  }
  return safe;
}

export const reasons={
  NOT_LINKED:'Use Set up camera to link Bratbot in Home Assistant, then try Start live view.',
  NOT_RUNNING:'The local Live View service is unavailable.',
  SIGN_IN:'Live View sign-in was not completed.',
  NO_GRANT:'Viewer access is not remembered on this PC. Run node viewer-login.mjs remember there and approve it once, then try again.',
  NOT_READY:'No active video. Start Bratbot Live View and wait for fresh frames.',
  BUSY:'Live View is changing state. Wait for it to finish, then try again.',
  START_FAILED:'Home Assistant could not start Live View.',
  STOP_UNCONFIRMED:'Camera stop unconfirmed. Check Home Assistant and press Stop live view there.',
  SETTINGS:'No matching X1 camera settings. Check Bratbot and the saved Windows login.',
  INTERRUPTED:'No fresh X1 video. The viewer closed and steering is off.'
};
const failed=code=>Object.assign(new Error(reasons[code]),{code});
export function viewerFailure(error){
  const code=Object.hasOwn(reasons,error?.code)?error.code:'INTERRUPTED';
  const safe=code==='START_FAILED'?error.diagnostic:null;
  if(!safe)return {code,detail:reasons[code]};
  const labels={discovery:'Service discovery failed.',video_request:'The video session request failed.',
    webrtc:'WebRTC could not connect.',signaling:'The video channel could not connect.',
    media_runtime:'The video decoder failed.',tls:'The secure connection failed.',
    connection:'Could not connect.',timeout:'Connection timed out.',media_timeout:'No video arrived in time.'};
  const hints={pin_or_password:'Check the Live View PIN.',offline:'Robot offline.',busy:'Camera busy.',
    authorization:'Access declined.',unsupported:'Unsupported request.',parameters:'Parameter error.',
    incomplete_response:'Incomplete response.',dependency:'Missing media component.'};
  const label=Object.hasOwn(labels,safe.stage)?labels[safe.stage]:reasons.START_FAILED;
  const hint=Object.hasOwn(hints,safe.reason)?hints[safe.reason]:'';
  const number=/^-?[0-9]{1,8}$/.test(safe.code)?'Code '+safe.code+'.':
    /^[1-5][0-9]{2}$/.test(safe.http)?'HTTP '+safe.http+'.':'';
  return {code,detail:[label,number,hint].filter(Boolean).join(' ')};
}

async function savedSettings(signal){
  return withSignal(signal,async()=>{
    const reader=await signIn(undefined,undefined,undefined,true);
    signal.throwIfAborted();
    return reader.videoSettings();
  });
}
function valid(settings){
  return settings?.reported===true&&settings.versionMatch===true&&
    settings.launchFlag===true&&settings.pinConfigured===true;
}
export async function desktopLive(signal,{settings=savedSettings,viewer=homeVideo}={}){
  let result;
  try{result=await settings(signal);}catch{throw failed('SETTINGS');}
  signal.throwIfAborted();
  if(!valid(result))throw failed('SETTINGS');
  return viewer(signal);
}

// Camera authorization belongs to the integration. The separate stock SDK
// settings check gates steering only. It cannot grant or revoke video access.
export async function managedLive(signal,{settings=savedSettings,linked=localService,
    viewer=homeVideo,progress=()=>{}}={}){
  progress('registration');
  if(!await linked(signal))throw failed(linked===localService?'NOT_RUNNING':'NOT_LINKED');
  signal.throwIfAborted();
  progress('settings');
  const check=AbortSignal.any([signal,AbortSignal.timeout(8500)]);
  let canTurn=false;
  try{canTurn=valid(await withSignal(check,()=>settings(check)));}catch{}
  signal.throwIfAborted();
  const source=await viewer(signal,{activate:true,linked,progress});
  return {canTurn,owned:source.owned,next:cancel=>source.next(cancel),close:()=>source.close()};
}

// Explicit start is separate from reading. No movement, desktop captures or
// emulator. The caller never supplies a PIN, account, URL or camera ID.
export function windowsCamera({linked=localService,open=homeVideo,idleMs=15000,render=synthesize,memory,
    savedOnly=false,recheck=open===homeVideo?viewerIdle:null,voice:preferred='coda',keepOpen=()=>false}={}){
  const usual=localVoices?preferred:'zira';
  let current,opening,timer,ending,activeRequest,warning=false,ready=false;
  const source='windows-ha-mjpeg';
  const info=(state,detail)=>({state,detail,source,viewerReady:state==='ready',audio:false,physicalWrites:false});
  const stuck=()=>info('STOP_UNCONFIRMED',reasons.STOP_UNCONFIRMED+' Then call bratbot_disconnect to check again.');
  const isOwnedLive=()=>!!(ready&&!ending&&!warning&&current?.owned&&!current.closed);
  const forget=()=>notifyMemory(memory,'clear');
  // Draining can continue while a cancelled call finishes its drive cleanup.
  // Block new frames immediately, even before the viewer itself is released.
  const observer=memory&&{
    pushFrame:sample=>{if(!ending&&!warning)return memory.pushFrame(sample);},
    clear:forget
  };
  const release=async()=>{
    clearTimeout(timer);
    const view=current;
    current=null;ready=false;forget();
    if(view){
      try{if(await view.close()===false)warning=true;}catch{warning=true;}
    }
    return !warning;
  };
  // A process can outlive one bad Stop. A later disconnect asks Home Assistant
  // again and clears the warning only if the stream is reported as ended.
  async function verifyStopped(){
    try{if(await recheck?.(AbortSignal.timeout(20000))===true)warning=false;}catch{}
    return !warning;
  }
  function close(){
    if(ending)return ending;
    opening?.abort();
    const earlier=warning;
    ending=Promise.resolve(activeRequest).then(release)
      .then(ok=>ok||!earlier?ok:verifyStopped()).finally(()=>{ending=null;});
    forget();
    return ending;
  }
  // Someone at the PC is watching while driving is allowed, so do not close on a slow host.
  function armIdle(){
    timer=setTimeout(()=>{if(keepOpen())armIdle();else close();},idleMs);
    timer.unref();
  }
  // Run one tap beside this view. Closing the view cancels the tap and waits for its releases.
  async function attend(work,signal){
    clearTimeout(timer);
    opening=new AbortController();
    const view=current;
    try{return await work(AbortSignal.any([signal,opening.signal]),()=>isOwnedLive()&&current===view&&view.fresh===true);}
    finally{
      opening=null;
      if(!ending&&current)armIdle();
    }
  }
  async function request(signal,activate,onProgress){
    if(opening||ending)return info('BUSY',reasons.BUSY);
    if(warning)return stuck();
    clearTimeout(timer);
    opening=new AbortController();
    // Without a browser prompt to wait for, answer before a host gives up at four minutes.
    const stop=AbortSignal.any([signal,opening.signal,AbortSignal.timeout(savedOnly?200000:475000)]);
    let stage='registration';
    const progress=value=>{stage=value;onProgress?.(value);};
    try{
      if(current?.closed&&!await release())throw failed('STOP_UNCONFIRMED');
      current??=await open(stop,{activate,linked,progress,savedOnly,...(observer?{memory:observer}:{})});
      stop.throwIfAborted();
      const sample=await current.next(stop);
      stop.throwIfAborted();
      ready=true;
      armIdle();
      return {...info('ready','Fresh frame from the local Live View integration.'),
        startedHere:!!current.owned,...sample};
    }catch(e){
      if(e?.code==='STOP_UNCONFIRMED')warning=true;
      if(!await release())return {...stuck(),stage};
      const {code,detail}=viewerFailure(e);
      return {...info(code,detail),stage};
    }finally{opening=null;}
  }
  async function speak(text,signal,seconds,drive,gainDb,voice=usual){
    gainDb??=voice==='zira'?0:3;
    if(seconds!==undefined&&(!Number.isInteger(seconds)||seconds<3||seconds>15))return speechResult(null);
    if(!current||current.closed||warning)return speechResult({state:'not_live'});
    if(!current.owned)return speechResult({state:'not_owned'});
    clearTimeout(timer);
    opening=new AbortController();
    // Rendering, then the call. A tap that shares the call keeps its shorter time.
    const stop=AbortSignal.any([signal,opening.signal,AbortSignal.timeout((drive?53000:renderLimitMs+41000)+(seconds||0)*1000)]);
    let pcm;
    try{
      try{pcm=seconds&&text===undefined?Buffer.alloc(960):await render(text,stop,gainDb,voice);}
      catch(e){
        return speechResult({state:stop.aborted?'interrupted':e instanceof RangeError?'too_long':
          e instanceof TypeError?'invalid_text':e?.name==='TimeoutError'?'synthesis_slow':'synthesis_failed'});
      }
      stop.throwIfAborted();
      await current.next(stop);
      stop.throwIfAborted();
      if(current.closed)return speechResult({state:'not_live'});
      const started=Date.now();
      const raw=await current.speak(pcm,stop,seconds,drive);
      const received=Date.now();
      const outcome=speechResult(raw,seconds);
      if(text!==undefined)outcome.voice=voice;
      if(text!==undefined)outcome.speechGainDb=gainDb;
      if(outcome.state==='call_stop_unconfirmed'||
         (memory&&['not_owned','not_live','sign_in','admin_required'].includes(outcome.state)))await release();
      else if(memory){
        if(stop.aborted||!isOwnedLive()||!['sent','heard'].includes(outcome.state))forget();
        else if(seconds&&outcome.state==='heard'&&outcome.audioBlock){
          const {data,mimeType}=outcome.audioBlock;
          // Older HA bridges only give us the post-hangup reply arrival.
          const at=raw.reply_end_ms;
          const stamped=Number.isSafeInteger(at)&&at>=started&&at<=received;
          const endMs=stamped?at:received;
          outcome.replyEndMs=endMs;
          outcome.replyTiming=stamped?'last_packet':'after_hangup';
          notifyMemory(memory,'pushAudio',{data,mimeType},endMs);
        }
      }
      return outcome;
    }catch{
      forget();
      return speechResult({state:stop.aborted?'interrupted':'unconfirmed'});
    }finally{
      pcm?.fill(0);
      if(drive)await drive.finish();
      opening=null;
      if(!ending&&current)armIdle();
    }
  }
  const track=operation=>{
    activeRequest=operation;
    const done=activeRequest;
    const clear=()=>{if(activeRequest===done)activeRequest=null;};
    void done.then(clear,clear);
    return done;
  };
  const begin=(signal,activate,onProgress)=>{
    if(opening||ending)return Promise.resolve(info('BUSY',reasons.BUSY));
    return track(request(signal,activate,onProgress));
  };
  return {
    get open(){return !!(ready&&current&&!current.closed&&!ending);},
    close,isOwnedLive,defaultVoice:usual,
    speak:(text,signal,gainDb,voice)=>opening||ending?Promise.resolve(speechResult({state:'busy'})):track(speak(text,signal,undefined,undefined,gainDb,voice)),
    listen:(cue,seconds,signal,drive,gainDb,voice)=>opening||ending?Promise.resolve(speechResult({state:'busy'})):track(speak(cue,signal,seconds,drive,gainDb,voice)),
    attend:(work,signal)=>opening||ending||!isOwnedLive()?Promise.reject(new SafeFailure(opening||ending?reasons.BUSY:
      'Start your own Live View first.')):track(attend(work,signal)),
    start:(signal,progress)=>begin(signal,true,progress),
    frame:signal=>begin(signal,false),
    async status(signal){
      if(warning)return stuck();
      if(current&&!current.closed)return {...info('ready','Live View open.'),registered:true,startedHere:!!current.owned};
      const registered=await linked(signal);
      if(linked===localService)return {...info(registered?'service_ready':'NOT_RUNNING',registered?
        'Local service reachable. Start Live View to authorize and verify the camera.':reasons.NOT_RUNNING),registered:null};
      return {...info(registered?'linked':'NOT_LINKED',registered?
        'Camera registered. Use bratbot_start_view to open video.':reasons.NOT_LINKED),registered};
    }
  };
}
