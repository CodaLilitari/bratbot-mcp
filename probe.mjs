import {launch} from './client.mjs';
import {dialog} from './stock.mjs';
import {setTimeout as wait} from 'node:timers/promises';
const mode=process.argv[2];
if(!['--fixture','--read-only'].includes(mode))process.exit(2);
if(process.argv.length>4||![undefined,'--feedback','--observe'].includes(process.argv[3]))process.exit(2);
const live=mode==='--read-only';
const report=value=>process.stdout.write(JSON.stringify(value)+'\n');
let connected=false,session;
try {
  session=await launch(mode);
  if(live){
    const auth=await session.call('bratbot_connect');
    if(auth.isError){
      report({error:auth.content[0].text});
      process.exitCode=1;
    } else {
      connected=auth.structuredContent?.matched==='Bratbot';
      if(!connected)throw new Error();
      report({accountMatch:true,model:'X1 OMNI',device:'Bratbot'});
    }
  }
  if(connected || !live){
    const data=await session.call('bratbot_read');
    if(data.isError)throw new Error();
    const state=data.structuredContent;
    const pos=await session.call('bratbot_position');
    const fresh=pos.isError ? null : pos.structuredContent?.available===true;
    const {source,simulated,results,battery,clean,charge,hardware,firmware,charger,poseStatus,durationMs}=state;
    let repeat=null;
    const observe=process.argv[3]==='--observe';
    if((observe||process.argv[3]==='--feedback') && results.GetPosition==='response'){
      const count=observe?6:1;
      if(observe)report({source,simulated,observe:'Read only. Comparing subsequent samples with the first. Changes may reflect localization noise.',baseline:fresh});
      for(let n=1;n<=count;n++){
        if(live)await wait(5200);
        const next=await session.call('bratbot_read',{positionOnly:true});
        const value=next.structuredContent;
        const usable=value?.outcome==='complete' && value?.ageMs<15000;
        const comparable=!!(fresh && usable && state.mapGeneration===value.mapGeneration);
        repeat={available:!!usable,poseStatus:value?.poseStatus??'check failed',durationMs:value?.durationMs?.GetPosition,
          samePose:comparable?['x','y','angle'].every(k=>state.pose[k]===value.pose[k]):null};
        if(observe)report({source,simulated,sample:n,...repeat,
          coordinatesChanged:comparable?(state.pose.x!==value.pose.x||state.pose.y!==value.pose.y):null,
          headingChanged:comparable?state.pose.angle!==value.pose.angle:null});
        if(!usable || !comparable)break;
      }
    }
    const outcome=state.outcome==='complete'&&(!fresh||repeat?.available===false)?'partial':state.outcome;
    if(outcome!=='complete')process.exitCode=outcome==='partial'?3:1;
    report({source,simulated,results,outcome,battery,clean,charge,hardware,firmware,
      freshPosition:fresh,poseStatus,chargerPosition:charger!=null,durationMs,repeat});
    if(live){
      const fmt=v=>v??'unavailable';
      const notice=['Bratbot matched. Read-only test '+outcome+'.',
        'Battery '+(battery==null?'unavailable':battery+'%')+'. Charging state '+fmt(charge)+'. Task '+fmt(clean)+'.',
        'Firmware '+fmt(firmware)+'. Hardware '+fmt(hardware)+'.',
        'Fresh position '+(fresh===null?'check failed.':fresh?'available.':'unavailable.'),
        repeat?'Follow-up position '+(repeat.available?'available.':'unavailable.'):''].join(' ');
      void dialog('Notice',notice).catch(()=>{});
    }
  }
} catch {
  report({error:'MCP check could not complete. No raw service errors logged.'});
  process.exitCode=1;
} finally {
  if(connected)await session.call('bratbot_disconnect').catch(()=>{process.exitCode=1;});
  if(session)await session.client.close().catch(()=>{process.exitCode=1;});
}
