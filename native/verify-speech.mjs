// One audible line in a single owned call. No image, audio or user text in output.
import {createInterface} from 'node:readline/promises';
import {launch} from '../client.mjs';

const examples=new Map([
  ['--hello',"Hello there. This is a test. Can you hear me?"],
  ['--test','Testing, one, two, three.']
]);
const option=process.argv[2];
if(process.argv.length!==3||(!examples.has(option)&&option!=='--prompt'))process.exit(2);
let line=examples.get(option);
if(option==='--prompt'){
  const ui=createInterface({input:process.stdin,output:process.stdout});
  try{
    line=(await ui.question('One English line to speak aloud on Bratbot, or Enter to cancel: ')).trim();
  }finally{ui.close();}
  if(!line)process.exit(0);
  if(line.length>240||!/[\p{L}\p{N}]/u.test(line)||/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(line)){
    console.log('Use one plain text line, up to 240 characters.');process.exit(2);
  }
}
const {client,call}=await launch('--windows-view');
const frame=reply=>!reply.isError&&reply.structuredContent?.viewerReady===true&&
  reply.content.some(c=>c.type==='image'&&c.mimeType==='image/jpeg');
const stop=new AbortController();
process.once('SIGINT',()=>stop.abort());
try{
  const check=await call('bratbot_camera_status');
  if(!check.structuredContent?.registered)throw Error();
  console.log('Starting Live View for one line. Approve the local Home Assistant connection in your browser.');
  const first=await client.callTool({name:'bratbot_start_view',arguments:{}},undefined,{
    timeout:510000,signal:stop.signal,onprogress:({message})=>{
      if(['authorize','checking','starting','waiting','frames','advancing'].includes(message))
        console.log('Viewer',message);
    }
  });
  if(!frame(first)){
    if(typeof first.structuredContent?.detail==='string')console.log(first.structuredContent.detail);
    throw Error();
  }
  if(!first.structuredContent.startedHere){
    console.log('Another viewer started this call. No line sent.');
    process.exitCode=1;
  }else{
    console.log('Fresh video. Sending one line.');
    const response=await client.callTool({name:'bratbot_speak',arguments:{text:line}},undefined,
      {timeout:58000,signal:stop.signal});
    const result=response.structuredContent;
    if(!result)throw Error();
    console.log('Speech',result.state,result.detail);
    if('callActive' in result)console.log('X1 voice call active',result.callActive);
    if('callCode' in result)console.log('Call result code',result.callCode);
    if('callClosed' in result)console.log('X1 accepted End Call',result.callClosed);
    if(result.packets)console.log('Duration (ms)',result.durationMs,'packets',result.packets,'bytes',result.bytes);
    if(response.isError)process.exitCode=1;
    if(!stop.signal.aborted){
      const after=await call('bratbot_look');
      const fresh=frame(after)&&after.structuredContent.sequence>first.structuredContent.sequence;
      console.log('Video continued',fresh);
      if(!fresh)process.exitCode=1;
    }
  }
}catch{
  console.log('Test incomplete. No automatic retry.');
  process.exitCode=1;
}finally{
  try{
    const result=await call('bratbot_disconnect');
    if(result.isError||result.structuredContent?.sessionOpen!==false)throw Error();
    console.log('Viewer released.');
  }catch{
    console.log('Stop unconfirmed. Check Home Assistant and stop Live View there.');
    process.exitCode=1;
  }
  await client.close();
}
