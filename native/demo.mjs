// Synthetic 16:9 alignment grid and scan line. Only Node built-ins, no device access.
import {crc32,deflateSync} from 'node:zlib';
import {setTimeout as wait} from 'node:timers/promises';

const width=480,height=270;
function chunk(name,bytes){
  const out=Buffer.alloc(12+bytes.length);
  out.writeUInt32BE(bytes.length);
  out.write(name,4,'ascii');
  bytes.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
  return out;
}
const header=Buffer.alloc(13);
header.writeUInt32BE(width);
header.writeUInt32BE(height,4);
header[8]=8; header[9]=2;
const signature=Buffer.from([137,80,78,71,13,10,26,10]);
const start=chunk('IHDR',header),end=chunk('IEND',Buffer.alloc(0));
function grid(sequence){
  const stride=1+width*3;
  const buf=Buffer.alloc(height*stride);
  const line=sequence*6%width;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const offset=y*stride+1+x*3;
    const edge=x%30===0||y%30===0;
    const r2=(x-width/2)**2+(y-height/2)**2;
    const ring=Math.abs(r2-85**2)<190||Math.abs(r2-38**2)<85;
    const cross=(Math.abs(y-height/2)<2||Math.abs(x-width/2)<2)&&r2<10000;
    if(ring||cross||Math.abs(x-line)<2)buf.writeUIntBE(0x58f7cf,offset,3);
    else{
      buf[offset]=12+(edge?24:0);
      buf[offset+1]=33+(edge?25:0)+Math.floor(x/8);
      buf[offset+2]=53+(edge?20:0)+Math.floor(y/6);
    }
  }
  return Buffer.concat([signature,start,chunk('IDAT',deflateSync(buf,{level:1})),end]).toString('base64');
}
export async function demoSource(signal){
  let sequence=0;
  const closed=new AbortController();
  return {
    canTurn:false,
    async next(cancel){
      await wait(75,null,{signal:AbortSignal.any([signal,cancel,closed.signal])});
      const frame={width,height,mimeType:'image/png',data:grid(++sequence)};
      return {sequence,capturedAt:new Date().toISOString(),frame};
    },
    close(){closed.abort();return true;}
  };
}
