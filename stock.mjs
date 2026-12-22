import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runtime } from './runtime.mjs';
import { Telemetry } from './telemetry.mjs';
import { ownerLogin } from './owner-login.mjs';
import { controlWindow } from './control-window.mjs';
import { permitDurations,tapDurations } from './x1-video.mjs';

const READS = Object.freeze(['GetBatteryState','GetChargeState','GetCleanState','GetPosition']);
const WIRE_READS = new Set(['getBattery','getChargeState','getCleanInfo','getCleanInfo_V2','getPos']);
const requestScope=new AsyncLocalStorage();
function checkActive(){
  const signal=requestScope.getStore();
  if(signal?.aborted)throw new SafeFailure('Operation cancelled or expired.');
  return signal;
}
export async function withSignal(signal,fn){
  return requestScope.run(signal,async()=>{
    checkActive();
    const result=await fn();
    checkActive();
    return result;
  });
}
const X1 = new Set(['1b23du', '1vxt52']);
const dialogPath = fileURLToPath(new URL('./private-dialog.ps1',import.meta.url));
const ps = join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');

export class SafeFailure extends Error {}
export function publicError(e) {
  return e instanceof SafeFailure ? e.message : 'Operation failed. No service response or private details logged.';
}

export function dialog(mode,notice='') {
  return new Promise((resolve,reject)=>{
    const signal=checkActive();
    const child = spawn(ps, ['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Sta','-File',dialogPath,'-Mode',mode],
      {windowsHide:['Check','SaveSession','Saved'].includes(mode),stdio:['pipe','pipe','ignore'],timeout:mode==='Login'?610000:310000,signal});
    let reply='';
    child.stdin.on('error',()=>{});
    child.stdin.end('Bratbot-local-prompt-v1\r\n'+notice+'\r\n');
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk=>{ reply+=chunk; if(reply.length>32768)child.kill(); });
    child.on('error',()=>reject(new SafeFailure('Local dialog unavailable.')));
    child.on('close',code=>{
      if (code===2) return reject(new SafeFailure('Sign-in cancelled or expired.'));
      if (code===4) return reject(new SafeFailure('No saved sign-in available. Run Read Bratbot.cmd on the PC and choose to remember the sign-in.'));
      if (code===0 && mode==='Check') return resolve(true);
      if (code===0) {
        try {
          const result=JSON.parse(reply);
          if(result.approved===true) return resolve(result);
        } catch {}
      }
      reject(new SafeFailure('Local dialog failed to return a value.'));
    });
  });
}

// Validate the one intended account device without displaying the account inventory.
export function matchDevice(devices) {
  const named = devices.filter(d => [d.nick, d.name, d.deviceName].some(
    text=> typeof text==='string' && text.trim().toLowerCase()==='bratbot'));
  if (named.length!==1) throw new SafeFailure('A unique device named Bratbot was not found.');
  if (!X1.has(named[0].class)) throw new SafeFailure('Bratbot does not match a known X1 OMNI device class.');
  return named[0];
}

export function httpPolicy(config) {
  const u=new URL(config.url);
  if(u.protocol!=='https:' || u.port || u.username || u.password ||
     !/^[a-z0-9.-]+\.(ecovacs\.com|ecouser\.net)$/.test(u.hostname))
    throw new SafeFailure('Unexpected service destination. Request blocked.');
  const outer=checkActive();
  const signal=outer&&config.signal?AbortSignal.any([outer,config.signal]):outer??config.signal;
  return {...config,maxRedirects:0,timeout:12000,proxy:false,signal};
}

let configured=false;
export function loadClient(){
  if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') throw new SafeFailure('TLS verification must be enabled.');
  const requireLib=createRequire(runtime.resolve('ecovacs-deebot'));
  const axios=requireLib('axios').default;
  if(!configured){axios.interceptors.request.use(httpPolicy); configured=true;}
  return runtime('ecovacs-deebot');
}

// Keep the ordinary application installation ID stable across sign-ins. No
// account, password, verification code or login token is written here.
function installationId(){
  const path=join(process.env.LOCALAPPDATA,'BratbotMCP','client-id.txt');
  try {writeFileSync(path,randomUUID(),{flag:'wx'});}
  catch(e){if(e.code!=='EEXIST')throw new SafeFailure('Local client ID unavailable.');}
  const id=readFileSync(path,'utf8').trim();
  if(!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))throw new SafeFailure('Invalid local client ID.');
  return id;
}

function failAt(stage, e) {
  checkActive();
  if (e instanceof SafeFailure) throw e;
  const status = e?.response?.status;
  const serviceCode=/^Failure code (\d{4,5}):/.exec(e?.message)?.[1];
  if(e?.message==='Incorrect account id or password')throw new SafeFailure(stage+' failed. Account or password rejected.');
  const reason = Number.isInteger(status) ? ' HTTP '+status :
     ['ENOTFOUND','ECONNRESET','ETIMEDOUT','ECONNABORTED','ECONNREFUSED','ERR_TLS_CERT_ALTNAME_INVALID',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED'].includes(e?.code) ? ' '+e.code :
       serviceCode ? ' Service code '+serviceCode :
       ['1005','1012','1013','0003'].includes(e?.code) ? ' Service code '+e.code :
       /getConfig|PUBLIC\.KEY\.CONFIG/.test(e?.message) ? ' Verification configuration unavailable.' :
       e?.message==='Missing email confirmation' ? ' No email receipt returned by the service.' :
       e?.message==='Missing verification challenge' ? ' No verification challenge returned.' :
       e?.message==='Incomplete login response' ? ' No confirmed sign-in returned.' : '';
  throw new SafeFailure(stage+' failed.'+reason);
}

async function openOwnerDevice(prompt=dialog, lib=loadClient(), id=prompt===dialog?installationId():randomUUID(),savedOnly=false) {
  const {EcovacsAPI}=lib;
  let stage='Local prompt';
  try {
    const info=await prompt(savedOnly?'Saved':'Login');
    stage='ECOVACS sign-in';
    if(!/^[A-Z]{2}$/.test(info.country))throw new SafeFailure('Invalid region.');
    const Account=ownerLogin(EcovacsAPI);
    const api=new Account(EcovacsAPI.getDeviceId(id,0),info.country);
    if(info.session){
      stage='Remembered ECOVACS sign-in';
      try {await api.restoreAccountSession(info.session);}
      catch(e){
        if(e instanceof EcovacsAPI.AccountSessionRejected)
          throw new SafeFailure('Saved sign-in expired or mismatched. Run forget-login.ps1 before a fresh local sign-in.');
        throw e;
      } finally {info.session=null;}
    } else try {
      const pending=api.connect(info.account,info.input);
      info.input=null;
      await pending;
    } catch(e) {
      if(!(e instanceof EcovacsAPI.DeviceVerificationRequired))throw e;
      if(savedOnly)throw new SafeFailure('ECOVACS requires verification. No email requested.');
      stage='Verification configuration';
      await api.getVerificationPublicKey();
      await prompt('Verify');
      stage='ECOVACS verification email';
      await api.requestDeviceVerificationCode();
      const verification=await prompt('Code');
      stage='ECOVACS verification';
      await api.verifyDevice(verification.input.trim());
      verification.input=null;
    }
    stage='ECOVACS device list';
    const robot=matchDevice(await api.devices());
    if(info.remembered===true){
      stage='Remember sign-in on this PC';
      const session=api.getAccountSession();
      if(!session)throw new SafeFailure('No verified account session returned.');
      await prompt('SaveSession',JSON.stringify({session}));
    }
    stage='X1 client initialization';
    // Do not open the MQTT connection. runAsync uses authenticated HTTPS.
    return api.getDeviceObj(robot,{rejectUnauthorized:true});
  } catch(e){
    try {failAt(stage,e);} catch(failure){
      if(prompt===dialog && !savedOnly && !/cancelled|expired/.test(failure.message)){
        // Acknowledge locally as well as sending the sanitized status to MCP.
        void dialog('Notice',publicError(failure)).catch(()=>{});
      }
      throw failure;
    }
  }
}

export async function signIn(...args) {
  return new Reader(await openOwnerDevice(...args));
}

// Separate from the normal MCP. Use only a previously authorized owner login.
export async function checkDelivery() {
  const {checkBatteryDelivery}=await import('./x1-portal.mjs');
  const device=await openOwnerDevice(undefined,undefined,undefined,true);
  return checkBatteryDelivery(device);
}

export async function checkSpeakerLevel() {
  const {readSpeakerLevel}=await import('./x1-portal.mjs');
  return readSpeakerLevel(await openOwnerDevice(undefined,undefined,undefined,true));
}
export async function adjustSpeakerLevel(expected,target) {
  const {setSpeakerLevel}=await import('./x1-portal.mjs');
  return setSpeakerLevel(await openOwnerDevice(undefined,undefined,undefined,true),expected,target);
}
export async function checkDriveStatus() {
  const {readDriveStatus}=await import('./x1-portal.mjs');
  return readDriveStatus(await openOwnerDevice(undefined,undefined,undefined,true));
}

export async function idleComparisonReader() {
  const {idleComparison}=await import('./x1-portal.mjs');
  return idleComparison(await openOwnerDevice(undefined,undefined,undefined,true));
}

export async function checkReports(seconds=15,compare=false) {
  const {observeReports}=await import('./x1-portal.mjs');
  const device=await openOwnerDevice(undefined,undefined,undefined,true);
  const reader=new Reader(device);
  return observeReports(device,reader,seconds,checkActive(),compare);
}

// Explicit one-off owner test, never registered on the read-only MCP server.
export async function checkDriveStop() {
  const {observeDriveStop}=await import('./x1-portal.mjs');
  const device=await openOwnerDevice(undefined,undefined,undefined,true);
  return observeDriveStop(device,new Reader(device),checkActive());
}

// Only the separate operator-present modes call this. A client reconnect
// with the same expiry must not duplicate a command after a lost response.
let supervisedUsed=false;
const usedPermits=new WeakSet();
// One tap per process, or one per permit from the window on the PC.
export function claimTap(permit){
  if(permit?usedPermits.has(permit):supervisedUsed)return false;
  if(permit)usedPermits.add(permit);
  else supervisedUsed=true;
  return true;
}
export async function supervisedTrial(expiresAt,direction,holdMs,voice=null) {
  const permit=voice?.permit;
  if(voice){
    if(!['left','right','forward','backward'].includes(direction)||!permit&&holdMs!==150||
       !(voice.signal instanceof AbortSignal)||!voice.canDispatch())
      throw new SafeFailure(permit?'No open window on the PC.':'No active drive call.');
  }else if(!['left','right'].includes(direction))throw new SafeFailure('Expected left or right.');
  if(holdMs!==undefined&&!(permit?permitDurations:tapDurations).includes(holdMs))throw new SafeFailure('Unknown tap duration.');
  const {supervisedTap}=await import('./x1-portal.mjs');
  const timeLeft=expiresAt-Date.now();
  if(!Number.isSafeInteger(expiresAt)||timeLeft<5000||timeLeft>60000||!claimTap(permit))
    throw new SafeFailure('No current one-shot window.');
  return controlWindow(expiresAt).run(async()=>{
    const tap=supervisedTap(expiresAt,voice);
    const device=await openOwnerDevice(undefined,undefined,undefined,true);
    if(voice&&!voice.canDispatch())throw new SafeFailure(permit?'The window or the picture was lost while connecting.':'Call expired during connection.');
    return tap(device,new Reader(device),checkActive(),direction,holdMs);
  });
}

// The robot's own trip home. The caller holds a person's permission.
export async function homeTrip(options) {
  const {returnHome}=await import('./x1-portal.mjs');
  return returnHome(await openOwnerDevice(undefined,undefined,undefined,true),options);
}

function restrictSession(session) {
  // The installed SDK schedules another getChargeState on idle. Suppress
  // all such background work, and allow only the expected explicit reads.
  const send=session.sendCommand.bind(session);
  session.sendCommand=(command,options)=>{
    if(!options?.returnPromise)return;
    if(!WIRE_READS.has(command?.name))throw new SafeFailure('Blocked command outside read-only scope.');
    return send(command,options);
  };
  // On this instance only, handle successful getPos responses without
  // dropping a zero coordinate or a repeat measurement at the same location.
  // Telemetry still rejects invalid/relocating and incomplete poses.
  session.dispatcher._msgPos=function(data){
    this.emitMessage('ChargingPosition',data?.chargePos?.[0]??null);
    this.emitMessage('Position',data?.deebotPos??null,data);
  };
}

export class Reader {
  #device;
  #telemetry=new Telemetry();
  #busy=false;
  #poseStatus='not reported';
  constructor(device) {
    this.#device=device;
    if(device.ecovacs) restrictSession(device.ecovacs);
    for(const name of ['BatteryInfo','ChargeState','CleanReport','ChargingPosition'])
      device.on(name,v=>this.#telemetry.ingest(name,v));
    device.on('Position',v=>{
      this.#telemetry.ingest('Position',v);
      this.#poseStatus=this.snapshot().pose?'valid':v==null?'not reported':
        v.invalid?'robot flagged invalid':'incomplete position';
    });
    device.on('RelocationState',v=>{
      if(v==='required'){this.#telemetry.ingest('Position',null);this.#poseStatus='relocation required';}
    });
    device.on('CurrentMapMID',v=>this.#telemetry.ingest('CurrentMapId',v));
    device.on('HeaderInfo',v=>{
      if(v?.fwVer)this.#telemetry.ingest('FirmwareVersion',v.fwVer);
      if(v?.hwVer)this.#telemetry.ingest('HardwareVersion',v.hwVer);
    });
    device.on('error',()=>{});
  }
  snapshot(){return this.#telemetry.snapshot();}
  async videoSettings(){
    if(this.#busy)throw new SafeFailure('Read already running.');
    this.#busy=true;
    try {
      checkActive();
      const {readVideoSettings}=await import('./x1-portal.mjs');
      checkActive();
      return await readVideoSettings(this.#device);
    } finally {this.#busy=false;}
  }
  async driveStatus(){
    if(this.#busy)throw new SafeFailure('Read already running.');
    this.#busy=true;
    try {
      checkActive();
      const {readDriveStatus}=await import('./x1-portal.mjs');
      return {source:'stock-https',readOnly:true,results:await readDriveStatus(this.#device)};
    } finally {this.#busy=false;}
  }
  async poll(positionOnly=false){
    if(this.#busy)throw new SafeFailure('Read already running.');
    this.#busy=true;
    const results={};
    const durationMs={};
    try {
      this.#poseStatus='not reported';
      for(const event of positionOnly?['Position','ChargingPosition']:
        ['BatteryInfo','ChargeState','CleanReport','Position','ChargingPosition'])
        this.#telemetry.ingest(event,null);
      for(const read of positionOnly?['GetPosition']:READS){
        checkActive();
        const started=performance.now();
        try {
          await this.#device.runAsync(read,{timeoutMs:7500});
          results[read]='response';
        } catch(e){
          try {failAt(read,e);}catch(safe){results[read]=publicError(safe);}
          if(e?.response?.status===401 || e?.response?.status===429 || e instanceof SafeFailure)break;
        } finally { durationMs[read]=Math.round(performance.now()-started); }
      }
      checkActive();
      const state=this.snapshot();
      const poseStatus=state.pose?'valid':this.#poseStatus==='valid'?'cleared':this.#poseStatus;
      if(positionOnly)return {source:'stock-https',device:'Bratbot',readOnly:true,
        results,durationMs,poseStatus,pose:state.pose,ageMs:state.ageMs.pose,mapGeneration:state.mapGeneration,
        outcome:state.pose && results.GetPosition==='response'?'complete':'failed'};
      const valid=['battery','charge','clean','pose'].filter((key,i)=>
        results[READS[i]]==='response' && state[key]!==null);
      const outcome=valid.length===4?'complete':valid.length?'partial':'failed';
      return {source:'stock-https',device:'Bratbot',readOnly:true,results,durationMs,poseStatus,outcome,...state};
    } finally {this.#busy=false;}
  }
}
