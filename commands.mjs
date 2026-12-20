import { runtime } from './runtime.mjs';
import { SafeFailure } from './stock.mjs';
import { videoAction, timing } from './x1-video.mjs';

export const intents=['forward','backward','left','right','stop_drive','stop_task','dock','navigate'];
export function commandFor({action,x,y}) {
  if (action==='navigate') {
    if(![x,y].every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=100000))
      throw new SafeFailure('Supply two integer coordinates in native stock map units.');
    return ['GoToPosition',x+','+y];
  }
  if(x!==undefined || y!==undefined)throw new SafeFailure('Coordinates apply to navigation only.');
  if(['forward','backward','left','right'].includes(action))return ['Move',action];
  if(action==='stop_drive')return ['Move','stop'];
  if(action==='stop_task')return ['Stop'];
  if(action==='dock')return ['Charge'];
  throw new SafeFailure('Unknown action.');
}

// Run the real command translator with no transport, no credentials and no account.
export function preview(intent) {
  const command=commandFor(intent);
  const {EcovacsDevice}=runtime('ecovacs-deebot');
  const CapabilityManager=runtime('ecovacs-deebot/library/managers/capabilityManager');
  const Dispatcher=runtime('ecovacs-deebot/library/managers/commandDispatcher');
  const dispatches=['1b23du','1vxt52'].map(id=>{
    const bot=Object.create(EcovacsDevice.prototype);
    bot.deviceClass=id;
    bot.vacuum={class:id};
    bot.capabilityManager=new CapabilityManager(bot);
    bot.vacBotCommand=runtime('ecovacs-deebot/library/command');
    bot.dispatcher=new Dispatcher(bot);
    const captured=[];
    bot.ecovacs={sendCommand({name,args}){
      const {id:ignored,...body}=args;
      captured.push({name,body});
      return true;
    }};
    bot.run(...command);
    if(bot.getPlatformType()!=='X1'||captured.length!==1)throw new SafeFailure('Unexpected client dispatch.');
    return captured[0];
  });
  if(JSON.stringify(dispatches[0])!==JSON.stringify(dispatches[1]))
    throw new SafeFailure('X1 OMNI profiles diverged.');
  const video=dispatches[0].name==='move';
  const dispatch=video ? {name:'move',body:videoAction(intent.action)} : dispatches[0];
  return {source:video?'ecovacs-home-3.18.0-dt10':'offline-client-dispatch',physicalCommandSent:false,action:intent.action,
    matchingProfiles:2,dispatch,physicalEffect:'unverified',
    ...(video ? {route:'dt10_video_online', delivery:'cloud-message', ct:'m',
      timing, sdkDispatch:dispatches[0], liveTransportVerified:false} : {}),
    warning:intent.action==='navigate'?'Stock client uses a cleaning task with mapPoint. Cleaning behavior unknown.':null};
}
