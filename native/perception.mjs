import {createShortMemory,sample} from './short-memory.mjs';
import {compareFrames} from './motion.mjs';

const unavailable=state=>({isError:true,structuredContent:{state},
  content:[{type:'text',text:state}]});
const info=({data,...metadata})=>metadata;

export function reviewBlocks({frames,audio,startMs,endMs},additional={}){
  const evidence={startMs,endMs,frames:frames.map(info),audio:audio.map(info),
    timing:'Video arrival and estimated audio interval in local milliseconds. Gaps are unobserved.',...additional};
  const content=[{type:'text',text:JSON.stringify(evidence)}];
  for(const f of frames)content.push({type:'image',mimeType:f.mimeType,data:f.data});
  for(const a of audio)content.push({type:'audio',mimeType:a.mimeType,data:a.data});
  return {structuredContent:evidence,content};
}

// Keep the receiver independent of inference. One background comparison at
// most. Drop intermediate work instead of accumulating lag during calls.
export function createPerception({now=Date.now,compare=compareFrames,continuous=true}={}){
  const ring=createShortMemory({now});
  let epoch=0,job,next=-Infinity,lastMotion=null,burst;
  const history=()=>lastMotion&&now()-lastMotion.atMs<3000?lastMotion:null;
  function clear(){
    epoch++;job?.abort();lastMotion=null;next=-Infinity;
    burst?.forget();ring.clear();
  }
  function pushFrame(sample){
    if(!ring.pushFrame(sample))return false;
    if(!continuous||job||now()<next)return true;
    next=now()+950;
    const owner=new AbortController();
    job=owner;
    setImmediate(async()=>{
      try{
        if(owner.signal.aborted)return;
        const {frames}=ring.watch({seconds:1,frames:2});
        if(frames.length!==2)return;
        const result=await compare(...frames,{signal:owner.signal});
        if(!owner.signal.aborted)lastMotion={atMs:frames[1].atMs,...result};
      }catch{lastMotion=null}
      finally{if(job===owner)job=null}
    });
    return true;
  }
  const memory={pushFrame,pushAudio:ring.pushAudio,clear};
  async function review(camera,{seconds=5,frames=6,audio=false,measure=false,region}={},signal){
    if(!camera.isOwnedLive())return unavailable('owned_view_required');
    const session=epoch;
    const data=ring.watch({seconds,frames:measure?2:frames,audio});
    if(!data.frames.length||now()-data.frames.at(-1).atMs>1600)return unavailable('no_recent_frame');
    if(!measure)return reviewBlocks(data,{latestMotion:history()});
    if(data.frames.length<2)return unavailable('two_frames_required');
    let result;
    try{result=await compare(...data.frames,{signal,region});}
    catch{return unavailable('comparison_unavailable')}
    if(signal?.aborted||session!==epoch||!camera.isOwnedLive())return unavailable('view_closed');
    const out={...result,calibratedDistance:false,obstacleClearance:'unknown'};
    return {structuredContent:out,content:[{type:'text',text:JSON.stringify(out)}]};
  }

  // The voice turn plus device reports can outlast our ten-second rolling
  // window. Hold a bounded selection from the pulse for that request only.
  function evidence({limit=12}={}){
    let timer,snapshot,pulseAt=null,cancelled=false;
    const session=epoch;
    function take(){
      if(cancelled||epoch!==session||pulseAt===null)return;
      const data=ring.watch({seconds:8,frames:12});
      const frames=data.frames.filter(f=>f.atMs>=pulseAt-1900);
      if(frames.length)snapshot={...data,frames,startMs:frames[0].atMs};
    }
    function onDispatch(){
      if(pulseAt!==null||cancelled||epoch!==session)return;
      pulseAt=now();
      timer=setTimeout(()=>{try{take()}catch{}},6000);
      timer.unref();
    }
    function forget(){clearTimeout(timer);snapshot=null;cancelled=true;if(burst?.forget===forget)burst=null;}
    async function finalize(reply,camera,signal){
      try{
        if(!snapshot)take();
        const shot=snapshot;
        if(!shot||!camera.isOwnedLive()||reply.structuredContent?.drive?.attempted!==true)return reply;
        const first=shot.frames[0],last=shot.frames.at(-1);
        let change=null;
        if(first.atMs<=pulseAt&&last.atMs>pulseAt){
          try{change=await compare(first,last,{signal})}catch{}
        }
        if(cancelled||signal?.aborted||session!==epoch||!camera.isOwnedLive())return reply;
        const viewed=reviewBlocks({...shot,frames:sample(shot.frames,limit)},{pulseAt,change,physicalStopConfirmed:false});
        return {...reply,content:[...reply.content,...viewed.content],
          structuredContent:{...reply.structuredContent,observation:viewed.structuredContent}};
      }catch{return reply}
      finally{forget()}
    }
    burst={onDispatch,finalize,forget};
    return burst;
  }
  return {memory,review,evidence};
}
