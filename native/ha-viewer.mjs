// Local adapter for ECOVACS Live View 0.8.4. No Android account material.
// An explicit Start can use exactly two camera buttons on Bratbot's HA device.
// The read-only path only attaches to an already open stream.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {readCallStream} from './drive-call.mjs';
import {postForm,viewerGrants} from './viewer-login.mjs';
import {origin as HA, camera as linkedCamera, sensor as linkedSensor,
  start as startButton, stop as stopButton} from './registry.mjs';
const exec=promisify(execFile);
const exe=name=>join(process.env.SystemRoot,'System32',name);
const failure=code=>Object.assign(new Error('Viewer unavailable.'),{code});
// Never pass through a sensor error. It can contain service response fields.
export function viewerDiagnostic(st){
  const value=st?.attributes?.last_error;
  const msg=typeof value==='string'?value.slice(0,1800):'';
  const state=['idle','stopped','auto_stopped','error','requesting_session','connecting',
    'video_received','timeout_waiting_video','unavailable','connected_waiting_video'].includes(st?.state)?st.state:'unknown';
  const report={state,streaming:st?.attributes?.streaming===true};
  if(!msg)return {...report,stage:state==='timeout_waiting_video'?'media_timeout':'no_detail'};
  const stage=[
    [/service-list discovery/i,'discovery'],[/start_watch/i,'video_request'],
    [/WebRTC|peer.connection|ice.connection/i,'webrtc'],[/kinesis|^AWS /i,'signaling'],
    [/ffmpeg|codec|avcodec|libav|aiortc|frame conversion/i,'media_runtime'],
    [/certificate|SSL:/i,'tls'],[/timed out|timeout/i,'timeout'],
    [/cannot connect|connection refused|name resolution|network is unreachable/i,'connection']
  ].find(([pattern])=>pattern.test(msg))?.[1]??'unknown_error';
  const code=msg.match(/(?:^|[,( ])code=(-?[0-9]{1,8})(?=,|\)|$)/i)?.[1];
  const http=msg.match(/\bHTTP ([1-5][0-9]{2})\b/)?.[1];
  const reason=[
    [/\bpin\b|password|passcode/i,'pin_or_password'],[/not support|unsupported/i,'unsupported'],
    [/offline|not online/i,'offline'],[/busy|already in use/i,'busy'],
    [/permission|access denied|unauthori[zs]ed|forbidden/i,'authorization'],
    [/param(?:eter)? error|invalid param/i,'parameters'],[/missing required fields/i,'incomplete_response'],
    [/did not return Kinesis/i,'no_video_session'],[/no module named/i,'dependency'],
    [/invalid JSON/i,'response_format'],[/timeout|timed out/i,'timeout']
  ].find(([pattern])=>pattern.test(msg))?.[1]??'unspecified';
  return {...report,stage,reason,...(code?{code}:{}),...(http?{http}:{})};
}
export async function readViewerDiagnostic(signal){
  if(!await localService(signal))throw failure('NOT_LINKED');
  const auth=await authorize(signal);
  try{
    const st=await (await auth.get('/api/states/'+linkedSensor,signal)).json();
    if(st.entity_id!==linkedSensor)throw failure('NOT_LINKED');
    return viewerDiagnostic(st);
  }finally{await auth.close();}
}

// A service check alone never confirms a specific robot or starts the camera.
export async function localService(signal){
  try{
    const limit=AbortSignal.timeout(4500);
    const res=await fetch(HA+'/',{redirect:'error',cache:'no-store',
      signal:signal?AbortSignal.any([signal,limit]):limit});
    if(!res.ok||!res.headers.get('content-type')?.includes('text/html')){
      await res.body?.cancel();return false;
    }
    const reader=res.body.getReader();
    try{
      let head='';
      while(head.length<65536){
        const {value,done}=await reader.read();
        if(done)break;
        head+=Buffer.from(value).toString('utf8');
        if(/home-assistant|Home Assistant/i.test(head))return true;
      }
      return false;
    }finally{await reader.cancel();}
  }catch{return false;}
}

// HA's regular IndieAuth authorization-code flow with PKCE. The browser
// handles user consent. No tokens in argv, camera URLs or logs.
// Open only the fixed local authorization page via ShellExecute.
const defaultBrowser=url=>exec(exe('WindowsPowerShell\\v1.0\\powershell.exe'),['-NoProfile','-NonInteractive','-Command',
  'Start-Process -FilePath $env:BRATBOT_CONSENT_URL -ErrorAction Stop'],
  {timeout:12000,windowsHide:true,env:{...process.env,BRATBOT_CONSENT_URL:url}});
async function browserApproval(signal,open=defaultBrowser){
  const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  const server=createServer({maxHeaderSize:8192,requestTimeout:5000});
  let client;
  try{
    server.listen(0,'127.0.0.1');
    await once(server,'listening',{signal});
    client='http://127.0.0.1:'+server.address().port+'/';
    const url=HA+'/auth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:client+'complete',
      state,code_challenge:challenge,code_challenge_method:'S256',response_type:'code'});
    const flow=new Promise((resolve,reject)=>{
      server.on('request',(req,res)=>{
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('Content-Type','text/plain; charset=utf-8');
        try{
          const u=new URL(req.url,client);
          if(req.method!=='GET'||req.headers.host!==new URL(client).host||u.origin!==new URL(client).origin||
             u.pathname!=='/complete'||u.searchParams.get('state')!==state){res.writeHead(404).end();return;}
          const code=u.searchParams.get('code');
          if(!code){res.end('Sign-in canceled.');reject(failure('SIGN_IN'));return;}
          res.end('Return to Bratbot on Windows. You may close this page.');
          resolve(code);
        }catch{res.writeHead(400).end();}
      });
      signal.addEventListener('abort',()=>reject(failure('SIGN_IN')),{once:true});
      Promise.resolve(url).then(open).catch(()=>reject(failure('SIGN_IN')));
    });
    const code=await flow;
    const result=await (await postForm('/auth/token',{grant_type:'authorization_code',code,
      code_verifier:verifier,client_id:client},signal)).json();
    return {client_id:client,access_token:result.access_token,refresh_token:result.refresh_token};
  }finally{server.close();server.closeAllConnections();}
}

const grants=viewerGrants(signal=>browserApproval(signal));
// For a browser other than the default one. The caller shows the one-time address.
export const grantsUsing=(open,options)=>viewerGrants(signal=>browserApproval(signal,open),options);
async function getViewer(access,path,signal){
  if(!['/api/states/'+linkedSensor,'/api/states/'+startButton,'/api/camera_proxy_stream/'+linkedCamera].includes(path))throw failure('NOT_LINKED');
  const response=await fetch(HA+path,{headers:{Authorization:'Bearer '+access},
    redirect:'error',signal,cache:'no-store'});
  if(!response.ok){await response.body?.cancel();throw failure(response.status===401?'SIGN_IN':'NOT_READY');}
  return response;
}

// Enrollment and checks only read status, after the same registry check used
// for normal viewing. Do not commit a new grant if that read fails.
export async function viewerLogin(action,signal,provider=grants){
  if(!['remember','check','forget'].includes(action))throw failure('SIGN_IN');
  const linked=await localService(signal);
  if(action==='forget')return provider.forget(linked);
  if(!linked)throw failure('NOT_LINKED');
  let diagnostic;
  const result=await provider.obtain(signal,action,async(access,cancel)=>{
    const st=await (await getViewer(access,'/api/states/'+linkedSensor,cancel)).json();
    if(st.entity_id!==linkedSensor)throw failure('NOT_LINKED');
    diagnostic=viewerDiagnostic(st);
  });
  try{return {login:result.source,...diagnostic};}
  finally{await provider.close(result);}
}

// Remembered access can be read back without anyone at the PC. Used to verify a
// Stop that went unconfirmed. Never opens a browser or presses a button.
const isIdle=st=>!st.attributes.streaming&&['idle','stopped','auto_stopped','timeout_waiting_video','error'].includes(st.state);
export async function viewerIdle(signal,provider=grants){
  const {state,streaming}=await viewerLogin('check',signal,provider);
  return isIdle({state,attributes:{streaming}});
}

async function authorize(signal,mode='open'){
    const result=await grants.obtain(signal,mode);
    return {
      get:(path,requestSignal)=>getViewer(result.access_token,path,requestSignal),
      async speak(pcm,stamp,requestSignal,seconds,progress){
        if(!Buffer.isBuffer(pcm)||!pcm.length||pcm.length>480000||pcm.length%2)
          return {state:'invalid_audio'};
        const response=await fetch(HA+'/api/bratbot/speak',{
          method:'POST',redirect:'error',cache:'no-store',signal:requestSignal,
          headers:{Authorization:'Bearer '+result.access_token,'Content-Type':'application/octet-stream',
            'X-Bratbot-Format':'s16le-24000-mono','X-Bratbot-Start':stamp,
            ...(seconds?{'X-Bratbot-Listen-Seconds':String(seconds)}:{}),
            ...(progress?{'X-Bratbot-Call-Progress':'1'}:{})},body:pcm
        });
        if(!response.ok){
          await response.body?.cancel();
          return {state:({400:'invalid_audio',401:'sign_in',403:'admin_required',404:'unavailable'})[response.status]??'unconfirmed'};
        }
        if(progress&&response.headers.get('content-type')?.split(';')[0]==='application/x-ndjson')
          return readCallStream(response.body,progress);
        return response.json();
      },
      async press(button,requestSignal){
        if(button!==startButton&&button!==stopButton)throw failure('NOT_LINKED');
        const response=await fetch(HA+'/api/services/button/press',{
          method:'POST',redirect:'error',cache:'no-store',signal:requestSignal,
          headers:{Authorization:'Bearer '+result.access_token,'Content-Type':'application/json'},
          body:JSON.stringify({entity_id:button})
        });
        if(!response.ok){
          await response.body?.cancel();
          throw failure(response.status===401||response.status===403?'SIGN_IN':'SERVICE_ERROR');
        }
        // HA returns state changes tied to this particular service call.
        const changes=await response.json();
        const value=Array.isArray(changes)&&changes.find(row=>row.entity_id===button)?.state;
        if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))throw failure('NO_RECEIPT');
        return value;
      },
      close:()=>grants.close(result)
    };
}

// One in-memory HA authorization for this application window. The camera
// is still stopped on each Stop. Separate windows acquire fresh access.
export function windowViewer({login=authorize,linked=localService,keepMs=600000}={}){
  let session,until=0,timer,releasing,closed=false;
  async function forget(){
    clearTimeout(timer);
    const last=session;
    session=null;
    if(last)releasing=last.close().catch(()=>{});
    await releasing;
  }
  async function borrow(signal){
    clearTimeout(timer);
    if(closed)throw failure('SIGN_IN');
    if(session&&performance.now()>=until)await forget();
    if(!session){
      const acquired=await login(signal);
      if(closed||signal.aborted){await acquired.close();throw failure('SIGN_IN');}
      session=acquired;
      until=performance.now()+keepMs;
    }
    const current=session;
    return {
      get:(...args)=>current.get(...args),
      press:(...args)=>current.press(...args),
      speak:(...args)=>current.speak(...args),
      async close(){
        if(session!==current)return;
        if(closed||performance.now()>=until)return forget();
        timer=setTimeout(forget,until-performance.now());
        timer.unref();
      }
    };
  }
  return {
    async open(signal,options={}){
      try{return await homeVideo(signal,{...options,linked,login:borrow});}
      catch(e){if(e?.code==='SIGN_IN'||e?.code==='STOP_UNCONFIRMED')await forget();throw e;}
    },
    async close(){closed=true;await forget();}
  };
}

function dimensions(buf){
  if(buf[0]!==255||buf[1]!==216||buf.at(-2)!==255||buf.at(-1)!==217)throw failure('NOT_READY');
  for(let i=2;i+9<buf.length&&buf[i]===255;){
    const m=buf[i+1],len=buf.readUInt16BE(i+2);
    if(len<2||i+len+2>buf.length)break;
    if([192,193,194].includes(m)&&len>=8){
      const width=buf.readUInt16BE(i+7),height=buf.readUInt16BE(i+5);
      if(width>=160&&width<=4096&&height>=90&&height<=2160)return {width,height};
      break;
    }
    i+=2+len;
  }
  throw failure('NOT_READY');
}

export async function* frames(body){
  let b=Buffer.alloc(0);
  for await(const chunk of body){
    b=Buffer.concat([b,chunk]);
    if(b.length>2700000)throw failure('NOT_READY');
    while(true){
      const n=b.indexOf('\r\n\r\n');
      if(n<0){if(b.length>2048)throw failure('NOT_READY');break;}
      const head=b.subarray(0,n).toString('ascii').trim();
      const size=Number(head.match(/^Content-Length: *(\d+)$/im)?.[1]);
      if(!head.startsWith('--frame\r\n')||!/^Content-Type: *image\/jpeg$/im.test(head)||
        !Number.isSafeInteger(size)||size<100||size>2400000)throw failure('NOT_READY');
      if(b.length<n+4+size)break;
      const data=b.subarray(n+4,n+4+size);
      b=b.subarray(n+4+size);
      yield {mimeType:'image/jpeg',...dimensions(data),data:data.toString('base64')};
    }
  }
}

// The local buffer is a synchronous observer. Never await a listener or let
// its errors obstruct hangup, drive cancellation or release of the viewer.
export function notifyMemory(memory,method,...args){
  if(!memory)return;
  const failed=()=>{if(method!=='clear')notifyMemory(memory,'clear');};
  try{memory[method](...args)?.catch?.(failed);}catch{failed();}
}

// Demand active telemetry as well as advancing MJPEG. The integration can
// send a placeholder or a stale still every ten seconds when idle.
export async function homeVideo(signal,{linked=localService,login=authorize,activate=false,progress=()=>{},memory,savedOnly=false}={}){
  notifyMemory(memory,'clear');
  signal.throwIfAborted();
  if(!await linked(signal))throw failure(linked===localService?'NOT_RUNNING':'NOT_LINKED');
  signal.throwIfAborted();
  progress('authorize');
  const consent=AbortSignal.any([signal,AbortSignal.timeout(360000)]);
  let auth;
  try{auth=await login(consent,savedOnly?'check':'open');}
  catch(e){throw failure(['NOT_LINKED','NO_GRANT'].includes(e?.code)?e.code:'SIGN_IN');}
  signal=AbortSignal.any([signal,AbortSignal.timeout(99000)]);
  const controller=new AbortController();
  let seq=0,last=null,closed=false,request,checked,closing,stamp,uncertain=false,received=-Infinity;
  const status=async cancel=>{
    const st=await (await auth.get('/api/states/'+linkedSensor,cancel)).json();
    if(st.entity_id!==linkedSensor||typeof st.attributes?.streaming!=='boolean')throw failure('NOT_READY');
    return st;
  };
  const active=st=>st.state==='video_received'&&st.attributes.streaming;
  const release=async()=>{
    try{
      if(!stamp)return !uncertain;
      const cancel=AbortSignal.timeout(6500);
      const st=await status(cancel);
      if(isIdle(st))return true;
      // Another Start supersedes this view. Never stop the replacement.
      const button=await (await auth.get('/api/states/'+startButton,cancel)).json();
      if(button.entity_id!==startButton||!Number.isFinite(Date.parse(button.state)))return false;
      if(button.state!==stamp)return true;
      await auth.press(stopButton,cancel);
      for(let i=0;i<5;i++){
        if(isIdle(await status(cancel)))return true;
        await delay(150,null,{signal:cancel});
      }
      return false;
    }catch{return false;}
    finally{await auth.close().catch(()=>{});}
  };
  const close=()=>{
    if(closed)return closing;
    closed=true;controller.abort();
    if(stamp)notifyMemory(memory,'clear');
    return closing=release();
  };
  const sameStart=async cancel=>{
    const button=await (await auth.get('/api/states/'+startButton,cancel)).json();
    return button.entity_id===startButton&&button.state===stamp;
  };
  const checkStatus=async cancel=>{
    if(!active(await status(cancel)))throw failure('NOT_READY');
    checked=performance.now();
  };
  try{
    progress('checking');
    let st=await status(signal);
    if(!active(st)){
      if(!activate)throw failure('NOT_READY');
      if(!isIdle(st))throw failure('BUSY');
      signal.throwIfAborted();
      progress('starting');
      // Do not cancel an in-flight button press. Its response tells us
      // which session to stop if the user closed the window during startup.
      uncertain=true;
      try{stamp=await auth.press(startButton,AbortSignal.timeout(55000));}
      catch(e){if(e?.code==='SIGN_IN')uncertain=false;throw e;}
      if(!stamp)throw failure('NO_RECEIPT');
      uncertain=false;
      signal.throwIfAborted();
      progress('waiting');
      const limit=AbortSignal.any([signal,AbortSignal.timeout(12000)]);
      for(;;){
        st=await status(limit);
        if(active(st))break;
        if(['error','timeout_waiting_video','unavailable'].includes(st.state))
          throw Object.assign(failure('START_FAILED'),{diagnostic:viewerDiagnostic(st)});
        await delay(350,null,{signal:limit});
      }
    }
    checked=performance.now();
    progress('frames');
    signal.throwIfAborted();
    signal.addEventListener('abort',close,{once:true});
    let stream;
    try{stream=await auth.get('/api/camera_proxy_stream/'+linkedCamera,controller.signal);}
    finally{signal.removeEventListener('abort',close);}
    if(!/^multipart\/x-mixed-replace;\s*boundary="?frame"?$/i.test(stream.headers.get('content-type')??''))
      throw failure('NOT_READY');
    const iter=frames(stream.body);
    const recording=!!(stamp&&memory);
    async function next(cancel){
      if(request||closed)throw failure('NOT_READY');
      request=AbortSignal.any([cancel,AbortSignal.timeout(seq<2?10500:1800)]);
      request.addEventListener('abort',close,{once:true});
      try{
        request.throwIfAborted();
        if(!recording&&performance.now()-checked>1000)await checkStatus(request);
        let packet;
        do{
          packet=await iter.next();
          request.throwIfAborted();
          if(packet.done)throw failure('NOT_READY');
        }while(packet.value.data===last);
        const arrived=performance.now(),capturedAt=new Date().toISOString();
        // A replacement can also report video_received. Verify our Start
        // receipt before retaining anything and on each telemetry refresh.
        if(recording&&seq>0&&(seq===1||performance.now()-checked>1000)){
          await checkStatus(request);
          if(!await sameStart(request))throw failure('NOT_READY');
          request.throwIfAborted();
        }
        last=packet.value.data;
        received=arrived;
        const sample={sequence:++seq,capturedAt,frame:packet.value};
        if(recording&&seq>1&&!closed)notifyMemory(memory,'pushFrame',{...sample,frame:{...sample.frame}});
        return sample;
      }catch(e){void close();throw e;}
      finally{request.removeEventListener('abort',close);request=null;}
    }
    await next(signal); // Drop the initial image, which may predate the stream.
    progress('advancing');
    // Always drain incoming parts even while MCP is idle. Never treat bytes
    // waiting in a network buffer as a fresh observation minutes later.
    let pending=next(controller.signal);
    async function drain(){
      try{
        while(!closed){
          await pending;
          pending=next(controller.signal);
        }
      }catch{close();}
    }
    void drain();
    return {
      owned:!!stamp,
      get closed(){return closed;},
      get fresh(){return !closed&&performance.now()-received<950;},
      async speak(pcm,cancel,seconds,drive){
        if(closed||!stamp)return {state:'not_owned'};
        const stop=AbortSignal.any([cancel,controller.signal,AbortSignal.timeout(36000+(seconds||0)*1000)]);
        try{
          await checkStatus(stop);
          if(!await sameStart(stop)){
            if(recording)void close();
            return {state:'not_owned'};
          }
        }catch(error){
          if(recording&&!stop.aborted)void close();
          throw error;
        }
        stop.throwIfAborted();
        const fresh=()=>!closed&&!stop.aborted&&performance.now()-received<950;
        if(!drive)return auth.speak(pcm,stamp,stop,seconds);
        const drop=()=>drive.stop();
        stop.addEventListener('abort',drop,{once:true});
        try{
          return await auth.speak(pcm,stamp,stop,seconds,event=>drive.beat(event,fresh));
        }finally{
          stop.removeEventListener('abort',drop);
          drop();
        }
      },
      async next(cancel){
        if(closed)throw failure('NOT_READY');
        cancel.throwIfAborted();
        cancel.addEventListener('abort',close,{once:true});
        try{
          const value=await pending;
          if(closed||cancel.aborted)throw failure('NOT_READY');
          return value;
        }finally{cancel.removeEventListener('abort',close);}
      },
      close
    };
  }catch(e){
    if(!await close())throw failure('STOP_UNCONFIRMED');
    throw e;
  }
}
