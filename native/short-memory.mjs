// One instance per opted-in live view. Only feed it MJPEG arrivals and the
// receiver's completed robot audio blocks. No capture, files or device access.
const WINDOW_MS=10000, MAX_IMAGES=200, MAX_IMAGE_BYTES=16*1024*1024, MAX_CLIPS=32;
const BYTES_PER_MS=32; // 16 kHz signed 16-bit mono PCM, 16 samples per ms.

function decode(data,maxBytes){
  if(typeof data!=='string'||!data.length||data.length>4*Math.ceil(maxBytes/3))return null;
  const buf=Buffer.from(data,'base64');
  if(buf.length<=maxBytes&&buf.toString('base64')===data)return buf;
  buf.fill(0);
  return null;
}

// Walk RIFF chunks, including padding on odd ancillary chunks. Never treat
// header bytes or trailing metadata as speech.
function samples(wav){
  const tag=i=>wav.toString('latin1',i,i+4);
  if(wav.length<44||tag(0)!=='RIFF'||wav.readUInt32LE(4)!==wav.length-8||tag(8)!=='WAVE')return null;
  let format=false,pcm;
  for(let i=12;i<wav.length;){
    if(i+8>wav.length)return null;
    const n=wav.readUInt32LE(i+4),start=i+8,next=start+n+(n%2);
    if(next>wav.length)return null;
    if(tag(i)==='fmt '){
      if(format||n<16||wav.readUInt16LE(start)!==1||wav.readUInt16LE(start+2)!==1||
         wav.readUInt32LE(start+4)!==16000||wav.readUInt32LE(start+8)!==32000||
         wav.readUInt16LE(start+12)!==2||wav.readUInt16LE(start+14)!==16)return null;
      format=true;
    }else if(tag(i)==='data'){
      if(!format||pcm||!n||n%2||n>15*32000)return null;
      pcm=wav.subarray(start,start+n);
    }
    i=next;
  }
  return pcm;
}

function wave(pcm){
  const wav=Buffer.alloc(44+pcm.length);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(pcm.length,40);
  pcm.copy(wav,44);
  try{return wav.toString('base64');}finally{wav.fill(0);}
}

export function sample(images,count){
  if(images.length<=count)return images;
  if(count===1)return [images.at(-1)];
  const first=images[0].atMs,span=images.at(-1).atMs-first;
  const result=[images[0]];
  let idx=1;
  for(let i=1;i<count-1;i++){
    const target=first+span*i/(count-1);
    // Reserve one distinct source frame for each remaining slot.
    while(idx<images.length-(count-i)&&
      Math.abs(images[idx+1].atMs-target)<Math.abs(images[idx].atMs-target))idx++;
    result.push(images[idx++]);
  }
  result.push(images.at(-1));
  return result;
}

export function createShortMemory({now=Date.now}={}){
  const images=[],clips=[];
  let bytes=0,timer,last=-Infinity;

  function dropImage(index){
    const [image]=images.splice(index,1);
    bytes-=image.jpeg.length;
    image.jpeg.fill(0);
  }
  function clear(){
    clearTimeout(timer);
    timer=undefined;
    while(images.length)dropImage(-1);
    while(clips.length)clips.pop().pcm.fill(0);
    last=-Infinity;
  }
  function expire(){
    const t=now();
    if(!Number.isSafeInteger(t*16))throw new RangeError('Invalid clock');
    if(t<last)clear(); // A wall-clock correction must not resurrect old data.
    last=t;
    const cutoff=t-WINDOW_MS;
    while(images.length&&images[0].atMs<cutoff)dropImage(0);
    while(clips.length&&clips[0].endMs<=cutoff)clips.shift().pcm.fill(0);
    const clip=clips[0];
    if(clip&&clip.startMs<cutoff){
      const skip=(cutoff-clip.startMs)*BYTES_PER_MS;
      clip.pcm.fill(0,0,skip);
      clip.pcm=clip.pcm.subarray(skip);
      clip.startMs=cutoff;
    }
    return t;
  }
  // Every read and write enforces the exact cutoff. Also release expired
  // buffers while the caller is idle, without keeping Node alive.
  function arm(){
    if(timer||(!images.length&&!clips.length))return;
    timer=setTimeout(()=>{
      timer=undefined;
      expire();
      arm();
    },100).unref();
  }
  function pushFrame({frame,capturedAt,sequence}={}){
    const t=expire();
    const atMs=typeof capturedAt==='string'?Date.parse(capturedAt):capturedAt;
    const {data,mimeType,width,height}=frame??{};
    if(mimeType!=='image/jpeg'||!Number.isSafeInteger(atMs)||atMs<t-WINDOW_MS||atMs>t||
       !Number.isSafeInteger(sequence)||sequence<0||
       !Number.isInteger(width)||width<1||width>4096||!Number.isInteger(height)||height<1||height>2160||
       images.some(image=>image.sequence===sequence))return false;
    const jpeg=decode(data,2400000);
    if(!jpeg)return false;
    if(jpeg.length<4||jpeg.readUInt16BE(0)!==0xffd8||jpeg.readUInt16BE(jpeg.length-2)!==0xffd9){
      jpeg.fill(0);return false;
    }
    let idx=images.length;
    while(idx&&images[idx-1].atMs>atMs)idx--;
    images.splice(idx,0,{jpeg,mimeType,atMs,sequence,width,height});
    bytes+=jpeg.length;
    // Thin dense stretches first so bursts cannot crowd out the whole window.
    while(images.length>MAX_IMAGES||bytes>MAX_IMAGE_BYTES){
      const span=i=>images[i+1].atMs-images[i-1].atMs;
      let drop=1;
      for(let i=2;i<images.length-1;i++)if(span(i)<span(drop))drop=i;
      dropImage(drop);
    }
    arm();
    return true;
  }
  function pushAudio({data,mimeType}={},endMs=now()){
    const t=expire();
    if(mimeType!=='audio/wav'||typeof endMs!=='number'||!Number.isSafeInteger(endMs*16)||
       endMs>t||endMs<=t-WINDOW_MS)return false;
    const wav=decode(data,15*32000+4096);
    if(!wav)return false;
    try{
      const pcm=samples(wav);
      if(!pcm)return false;
      const startMs=Math.max(t-WINDOW_MS,endMs-pcm.length/BYTES_PER_MS);
      const incoming=pcm.subarray(pcm.length-(endMs-startMs)*BYTES_PER_MS);
      // Sorted, disjoint intervals. A newer delivery replaces overlapping
      // samples. Never concatenate across a gap or synthesize missing audio.
      let i=0;
      while(i<clips.length&&clips[i].endMs<startMs)i++;
      let j=i;
      while(j<clips.length&&clips[j].startMs<=endMs)j++;
      const start=i<j?Math.min(startMs,clips[i].startMs):startMs;
      const end=i<j?Math.max(endMs,clips[j-1].endMs):endMs;
      const merged=Buffer.alloc((end-start)*BYTES_PER_MS);
      for(const clip of clips.splice(i,j-i)){
        clip.pcm.copy(merged,(clip.startMs-start)*BYTES_PER_MS);
        clip.pcm.fill(0);
      }
      incoming.copy(merged,(startMs-start)*BYTES_PER_MS);
      clips.splice(i,0,{startMs:start,endMs:end,pcm:merged});
      if(clips.length>MAX_CLIPS)clips.shift().pcm.fill(0);
      arm();
      return true;
    }finally{wav.fill(0);}
  }
  function watch({seconds=5,frames=6,audio=false}={}){
    if(!Number.isInteger(seconds)||seconds<1||seconds>10||
       !Number.isInteger(frames)||frames<1||frames>12||typeof audio!=='boolean')
      throw new RangeError('Expected 1–10 seconds, 1–12 frames and a boolean audio option');
    const endMs=expire(),startMs=endMs-seconds*1000;
    const selected=sample(images.filter(f=>f.atMs>=startMs),frames);
    const sound=[];
    if(audio)for(const clip of clips){
      if(clip.endMs<=startMs)continue;
      const start=Math.max(clip.startMs,startMs);
      const data=wave(clip.pcm.subarray((start-clip.startMs)*BYTES_PER_MS));
      sound.push({data,mimeType:'audio/wav',startMs:start,endMs:clip.endMs});
    }
    return {startMs,endMs,frames:selected.map(({jpeg,...meta})=>({...meta,data:jpeg.toString('base64')})),audio:sound};
  }
  return {pushFrame,pushAudio,watch,clear};
}
