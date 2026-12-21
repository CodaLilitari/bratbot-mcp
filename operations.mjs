import {SafeFailure,withSignal} from './stock.mjs';

// One operation at a time, and an off switch that works while one is running.
// `patient` names the operations a plain end() lets finish on their own.
export function operations({patient=[],canEnd=false}={}){
  let active=null,closing=null;
  // A shared operation may run beside the one in progress and never blocks it.
  async function run(name,fn,{signal,shared=false}){
    if(!shared&&closing)throw new SafeFailure('The session is closing. Try again in a moment.');
    if(!shared&&active)throw new SafeFailure('One operation already in progress.'+
      (canEnd?' Wait for '+active.name+' or call bratbot_disconnect to end it.':''));
    const {promise,resolve}=Promise.withResolvers();
    const task={name,stop:new AbortController(),done:promise};
    if(!shared)active=task;
    let result;
    try{
      const scope=AbortSignal.any([signal,task.stop.signal]);
      await withSignal(scope,async()=>{result=await fn(scope);});
    }catch(e){
      // A cancelled call that finished its cleanup still has a report. Return it,
      // so a drive that was cut short keeps its record of the release attempts.
      if(result===undefined)throw task.stop.signal.aborted?new SafeFailure('Ended by bratbot_disconnect.'):e;
    }finally{
      if(active===task)active=null;
      resolve();
    }
    return result;
  }
  // Cancel a pending start, sign-in, read or drive at once and wait for its own
  // cleanup before releasing anything. A second call with now cuts a wait short.
  function end(now,release){
    if(now)active?.stop.abort();
    return closing??=(async()=>{
      const task=active;
      if(task){
        if(!patient.includes(task.name))task.stop.abort();
        await task.done;
      }
      await release();
      return task?.stop.signal.aborted?task.name:null;
    })().finally(()=>{closing=null;});
  }
  return {run,end,get current(){return active?.name??null;}};
}
