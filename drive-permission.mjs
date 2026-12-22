import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {SafeFailure} from './stock.mjs';

const script=fileURLToPath(new URL('./drive-window.ps1',import.meta.url));
const ps=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const openWindow=()=>spawn(ps,['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Sta','-File',script],
  {windowsHide:false,stdio:['pipe','pipe','ignore']});
const reasons={
  refused:'Not allowed. The person at the PC said no or did not answer.',
  stopped:'The person at the PC stopped driving. Ask before you continue.',
  expired:'The allowed time is over. Ask again to continue.',
  silent:'The window on the PC stopped responding, so driving ended.',
  unconfirmed:'The last stop was not confirmed. Have the person check the robot, then ask again.',
  disconnected:'Driving ended with the session.',
  unavailable:'The window could not open on the PC.'
};

// Only a person at this PC can allow driving, in a window no tool here can press.
// It allows a limited number of short taps for a limited time. It reports several
// times a second while it is open. A tap needs a recent report, and silence ends it.
// Each permission starts with short taps. Longer ones work once one has been answered.
export function drivePermission({show=openWindow,minutes=10,moves=30,shortMs=300,freshMs=700,silentMs=2500,pauseMs=30000}={}){
  let view=null,ended=null,endedAt=-Infinity;
  // The charging contacts let go long before the robot is out of its station, so the
  // robot cannot tell when turning is safe. The person can.
  let leaving=false;
  function end(v,reason){
    if(v.over)return;
    v.over=true;
    ended=v.allowed||reason!=='stopped'?reason:'refused';
    endedAt=performance.now();
    if(view===v)view=null;
    clearTimeout(v.quiet);clearTimeout(v.limit);
    v.stop.abort();
    v.answer.resolve();
    v.child.stdin.end();
    // The window closes when its input ends. Do not leave one that hangs on screen.
    setTimeout(()=>v.child.kill(),2000).unref();
  }
  function open(who){
    const v={allowed:false,over:false,proven:false,beat:-Infinity,left:moves,stop:new AbortController(),answer:Promise.withResolvers()};
    try{v.child=show();}catch{throw new SafeFailure(reasons.unavailable);}
    view=v;ended=null;
    const listen=()=>{clearTimeout(v.quiet);v.quiet=setTimeout(()=>end(v,'silent'),silentMs);};
    const heard=word=>{
      if(v.over)return;
      if(word==='allowed'&&!v.allowed){
        v.allowed=true;
        v.until=performance.now()+minutes*60000;
        v.limit=setTimeout(()=>end(v,'expired'),minutes*60000);
        v.beat=performance.now();
        listen();
        v.answer.resolve();
      }else if(word==='beat'&&v.allowed){v.beat=performance.now();listen();}
      else if(word==='stopped')end(v,performance.now()>=v.until-1000?'expired':'stopped');
    };
    let pending='';
    v.child.stdout.setEncoding('utf8');
    v.child.stdout.on('data',text=>{
      pending+=text;
      const lines=pending.split('\n');
      pending=lines.pop().slice(-64);
      for(const line of lines)heard(line.trim());
    });
    v.child.stdin.on('error',()=>{});
    v.child.on('error',()=>end(v,'unavailable'));
    v.child.on('close',code=>end(v,code?'unavailable':'stopped'));
    v.child.stdin.write('Bratbot-drive-window-v1\n'+JSON.stringify({minutes,moves,who})+'\n');
  }
  function status(){
    if(!view)return {state:ended??'not_asked',...(ended?{detail:reasons[ended]}:{})};
    if(!view.allowed)return {state:'waiting',detail:'The question is open on the PC. Call again to keep waiting.'};
    return {state:'allowed',secondsLeft:Math.max(0,Math.round((view.until-performance.now())/1000)),movesLeft:view.left,
      ...(leaving?{forwardOnly:true}:{}),longerMoves:view.proven};
  }
  return {
    status,
    get allowed(){return !!view?.allowed;},
    // Wait for an answer, but come back before a host gives up on the call.
    async ask(who,signal,waitMs=40000){
      // After a no or a Stop, talk to the person before putting the question back up.
      if(!view&&['refused','stopped'].includes(ended)&&performance.now()-endedAt<pauseMs)return status();
      if(!view)open(who);
      const v=view,waiting=new AbortController();
      if(!v.allowed)await Promise.race([v.answer.promise,
        delay(waitMs,null,{signal:AbortSignal.any([signal,waiting.signal])}).catch(()=>{})]);
      waiting.abort();
      return status();
    },
    // One permit is one tap. It stops being valid the moment the window does.
    take({direction,holdMs=0,clear=false}={}){
      const v=view;
      if(!v?.allowed)throw new SafeFailure(v||!ended?'Driving is not allowed yet. Use bratbot_ask_to_drive.':reasons[ended]);
      if(v.left<1)throw new SafeFailure('No moves left. Ask again to continue.');
      if(leaving&&!clear&&!['forward','home'].includes(direction))
        throw new SafeFailure('Still leaving the dock, so only forward works. Ask the person whether the robot is clear of it.');
      if(holdMs>shortMs&&!v.proven)throw new SafeFailure('Make one short move first. Longer ones work after the robot answers it.');
      if(clear)leaving=false;
      v.left--;
      return {signal:v.stop.signal,live:()=>!v.over&&performance.now()-v.beat<freshMs,
        // A move that was never sent does not count. An uncertain stop ends the permission.
        settle({attempted,confirmed,last,docked=false}){
          if(attempted===false)v.left++;
          else if(docked)leaving=true;
          if(v.over)return;
          if(attempted!==false&&!confirmed)return end(v,'unconfirmed');
          if(attempted&&last!=='home')v.proven=true;
          if(attempted!==false)v.last=last;
          v.child.stdin.write(JSON.stringify({left:v.left,last:v.last??''})+'\n');
        }};
    },
    close(){if(view)end(view,'disconnected');}
  };
}
