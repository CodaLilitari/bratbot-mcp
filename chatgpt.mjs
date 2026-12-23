// A separate ChatGPT front end for the same supervised Windows MCP.
import {randomBytes,randomInt} from 'node:crypto';
import {BlockList,isIP} from 'node:net';
import {pathToFileURL} from 'node:url';
import {crc32,deflateSync} from 'node:zlib';
import {check,robot,share} from './remote.mjs';
import {chatGPTClient} from './remote-pairing.mjs';
import {SafeFailure} from './stock.mjs';

// https://developers.openai.com/api/docs/guides/ip-addresses
// Fail closed if the published list or the pinned public client is unavailable.
export function connectorFilter({prefixes}){
  if(!Array.isArray(prefixes)||!prefixes.length||prefixes.length>20000)throw Error('Unexpected address list.');
  const ranges=new BlockList();
  for(const record of prefixes){
    const v=record.ipv4Prefix?4:6,entry=v===4?record.ipv4Prefix:record.ipv6Prefix;
    const [ip,bits,...more]=String(entry).split('/');
    if(isIP(ip)!==v||more.length||!/^\d{1,3}$/.test(bits)||Number(bits)<(v===4?8:16)||Number(bits)>(v===4?32:128))
      throw Error('Unexpected connector prefix.');
    ranges.addSubnet(ip,Number(bits),'ipv'+v);
  }
  return ip=>!!isIP(ip)&&ranges.check(ip,'ipv'+isIP(ip));
}

export async function checkHost(get=fetch){
  const read=async url=>{
    const r=await get(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
    if(!r.ok)throw Error('No document.');
    return r.json();
  };
  try{
    const [addresses,client]=await Promise.all([read('https://openai.com/chatgpt-connectors.json'),read(chatGPTClient.client_id)]);
    if(client.client_id!==chatGPTClient.client_id||!client.redirect_uris?.includes(chatGPTClient.redirect_uris[0])||
       !client.token_endpoint_auth_methods_supported?.includes('none'))throw Error('Client changed.');
    return connectorFilter(addresses);
  }catch{throw new SafeFailure('Could not verify ChatGPT connector addresses and client metadata. Sharing is off.');}
}

// A small randomized visual fixture. The answer is visible on the PC but absent
// from the MCP text and the PNG metadata. No camera or filesystem input.
const uint=n=>{const data=Buffer.alloc(4);data.writeUInt32BE(n);return data;};
function chunk(type,buf){
  const data=Buffer.concat([Buffer.from(type),buf]);
  return Buffer.concat([uint(buf.length),data,uint(crc32(data))]);
}
export function postcard(side=randomInt(2)?'left':'right',stamp=randomBytes(3).toString('hex')){
  const width=400,height=200,line=1+3*width,pixels=Buffer.alloc(height*line);
  const points=Array.from({length:10},(_,i)=>{
    const r=i%2?32:71,a=i*Math.PI/5;
    return [r*Math.sin(a),-r*Math.cos(a)];
  });
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const dx=x%200-100,dy=y-100;
    let inside=false;
    for(let i=0;i<10;i++){
      const [a,b]=points[i],[c,d]=points[(i+1)%10];
      if((b>dy)!==(d>dy)&&dx<(c-a)*(dy-b)/(d-b)+a)inside=!inside;
    }
    const star=(x<200)===(side==='left');
    const rgb=star?(inside?0xffc857:0x152034):(dx*dx+dy*dy<=56*56?0x4cd6d1:0x152034);
    pixels.writeUIntBE(rgb,y*line+1+3*x,3);
  }
  const data=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([uint(width),uint(height),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]).toString('base64');
  return {stamp,side,data};
}

const rehearsal='bratbot_postcard';
const allowed=new Set(['bratbot_capabilities','bratbot_camera_status','bratbot_look','bratbot_start_view',
  'bratbot_watch','bratbot_drive_setup','bratbot_ask_to_drive','bratbot_drive','bratbot_send_home',
  'bratbot_speak','bratbot_listen','bratbot_disconnect']);
const secureTool=tool=>{
  const securitySchemes=[{type:'oauth2',scopes:['bratbot']}];
  // Expose just the parameters this host actually honors. In particular the
  // Windows name validator uses a JS Unicode regexp that some clients reject.
  const inputSchema=structuredClone(tool.inputSchema);
  delete inputSchema.$schema;
  const properties=inputSchema.properties;
  if(tool.name==='bratbot_ask_to_drive')delete properties.name;
  if(tool.name==='bratbot_listen'||tool.name==='bratbot_speak')delete properties.voice;
  if(tool.name==='bratbot_drive'){
    const {description,anyOf}=properties.holdMs;
    properties.holdMs={description,type:'integer',enum:anyOf.map(x=>x.const)};
  }
  const title=tool.title??tool.name.replace(/^bratbot_/,'').replaceAll('_',' ').replace(/^./,ch=>ch.toUpperCase());
  return {name:tool.name,title,description:tool.description,inputSchema,annotations:tool.annotations,securitySchemes,_meta:{securitySchemes}};
};
const error=text=>({isError:true,content:[{type:'text',text}]});

// Only the PC window owns openVisit. No model tool can arm the visit, extend it,
// or press Allow. The existing local drive permit and STOP remain in force.
export function visitor({device=robot({voice:'lily'}),card=postcard(),now=Date.now}={}){
  let end=0,used=false,closed=false,invited=null;
  const live=()=>!closed&&end>now();
  // Correlation only, never authentication. OAuth and the PC window are required.
  // This value stays in memory and is never echoed to the model or written to logs.
  const chat=meta=>{
    const id=meta?.['openai/session'];
    return typeof id==='string'&&id.length>0&&id.length<=512?id:null;
  };
  return {
    invitation:()=>invited?card.stamp:null,
    openVisit(){
      if(!invited||closed||end)throw Error('No pending visit.');
      return end=now()+15*60000;
    },
    async list(){
      const {tools}=await device.list();
      return {tools:[secureTool({name:rehearsal,title:'Check the Bratbot link',description:'Check visit status and see a generated test card. No live camera, microphone, sound or movement.',
        inputSchema:{type:'object',properties:{},additionalProperties:false},
        annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}),
        ...tools.filter(t=>allowed.has(t.name)).map(secureTool)]};
    },
    async call({name,arguments:args,_meta},signal){
      if(closed)return error('The visit has ended.');
      const who=chat(_meta);
      if(invited&&who!==invited)return error('This visit belongs to another chat. No robot action.');
      if(name===rehearsal){
        if(!who)return error('ChatGPT did not send a conversation ID. This visit stays locked.');
        invited??=who;
        const status=live()?'Live visit enabled on the PC. Driving still requires Allow.':'Test only. The robot is locked.';
        return {content:[{type:'text',text:status+' Synthetic postcard '+card.stamp+'. This is not a camera frame.'},
          {type:'image',mimeType:'image/png',data:card.data}]};
      }
      if(!allowed.has(name))return error('This tool is not available on a visit.');
      if(!live()||!who)return error('Test only. Use bratbot_postcard first. A person on the PC must open the visit before any robot tool can run.');
      signal?.throwIfAborted();
      used=true;
      // Keep a distinct speaker and a truthful local label, regardless of model defaults.
      if(name==='bratbot_ask_to_drive')args={name:'Lily (ChatGPT)'};
      if(name==='bratbot_speak'||name==='bratbot_listen')args={...args,voice:'lily'};
      return device.call({name,arguments:args??{}},signal);
    },
    async close(){closed=true;invited=null;await device.close({disconnect:used});}
  };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2);
  if(args.length>1||args.length&&args[0]!=='--check'||!process.env.LOCALAPPDATA){
    console.error('Use node chatgpt.mjs [--check]');process.exit(2);
  }
  try{
    const from=await checkHost(),wanted=443;
    if(args.includes('--check')){
      await check(undefined,(...line)=>console.log(line.join(' ').replace(/\S+\.ts\.net\S*/g,'[private address]')),wanted);
      console.log('Verified OpenAI address list and ChatGPT OAuth client. No share started.');
    }else{
      const card=postcard();
      console.log('Test postcard',card.stamp,'| gold star on the',card.side);
      await share({chatGPT:true,from,bratbot:visitor({card}),wanted,report:(...words)=>console.log(...words)});
    }
  }catch(e){console.error(e instanceof SafeFailure?e.message:'Could not start ChatGPT sharing.');process.exitCode=1;}
}
