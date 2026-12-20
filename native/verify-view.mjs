// Explicit PC viewer smoke test. Never save or print images, login data or URLs.
import {launch} from '../client.mjs';
if(process.argv.length!==3||process.argv[2]!=='--live')process.exit(2);
const {call,client}=await launch('--windows-view');
const safeState=s=>typeof s==='string'&&/^[A-Z_]{2,25}$|^(ready|linked)$/.test(s)?s:'unknown';
function sample(reply){
  const meta=reply.structuredContent??{};
  const picture=reply.content.find(c=>c.type==='image');
  if(!picture||reply.isError||picture.mimeType!=='image/jpeg'||!meta.viewerReady){
    console.log('Viewer status',safeState(meta.state));
    if(meta.state==='START_FAILED')console.log(meta.detail);
    throw Error('No video');
  }
  const jpeg=Buffer.from(picture.data,'base64');
  if(jpeg.readUInt16BE(0)!==0xffd8||jpeg.readUInt16BE(jpeg.length-2)!==0xffd9)throw Error('Bad image');
  console.log('Frame',Number(meta.sequence),Number(meta.width),'x',Number(meta.height),'started here',meta.startedHere===true);
  return {seq:meta.sequence,jpeg};
}
try{
  const check=await call('bratbot_camera_status');
  console.log('Registration',safeState(check.structuredContent?.state));
  if(check.structuredContent?.registered!==true)throw Error('Not linked');
  console.log('Starting Live View. Use the local Home Assistant approval page if prompted.');
  const begin=Date.now();
  const first=sample(await client.callTool({name:'bratbot_start_view',arguments:{}},undefined,{
    timeout:510000,onprogress:({message})=>{
      if(['authorize','checking','starting','waiting','frames','advancing'].includes(message))
        console.log(Math.round((Date.now()-begin)/1000)+'s',message);
    }
  }));
  const second=sample(await call('bratbot_look'));
  if(first.jpeg.equals(second.jpeg)||second.seq<=first.seq)throw Error('No advancement');
  console.log('Two distinct advancing JPEGs received in memory.');
}catch{
  console.log('Could not verify two live frames.');process.exitCode=1;
}finally{
  try{
    const closed=await call('bratbot_disconnect');
    if(closed.isError||closed.structuredContent?.sessionOpen!==false)throw Error();
    console.log('Viewer released.');
  }catch{
    console.log('Stop unconfirmed. Check Home Assistant.');process.exitCode=1;
  }
  await client.close();
}
