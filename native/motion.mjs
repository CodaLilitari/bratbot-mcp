import {existsSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('./motion.py',import.meta.url));
const cancelled=()=>new DOMException('Frame comparison cancelled.','AbortError');
const failed=()=>Error('Local frame comparison unavailable or invalid JPEG.');
const within=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;

export const motionPython=process.platform==='win32'
  ?join(process.env.LOCALAPPDATA??'','BratbotMCP','motion','venv','Scripts','python.exe'):'python3';
export const motionInstalled=process.platform==='win32'&&isAbsolute(motionPython)&&existsSync(motionPython);

function checkFrame(f){
  if(f?.mimeType!=='image/jpeg'||typeof f.data!=='string'||
    f.data.length<4||f.data.length>3200000||f.data.length%4||/[^A-Za-z0-9+/=]/.test(f.data)||
    !within(f.width,160,4096)||!within(f.height,90,2160)||
    !within(f.atMs,0,Number.MAX_SAFE_INTEGER)||!within(f.sequence,0,Number.MAX_SAFE_INTEGER))
    throw new TypeError('Expected a bounded, timestamped JPEG frame.');
}

function box({x,y,width,height}){
  if(![x,y,width,height].every(Number.isFinite)||x<0||y<0||width<=0||height<=0||
    x+width>1||y+height>1)throw new RangeError('Expected a normalized rectangle inside the first frame.');
  return {x,y,width,height};
}

// Keep camera data off disk and the command line. The worker has no account
// configuration and never receives other frame or caller-supplied fields.
export async function compareFrames(first,last,{region,signal}={}){
  if(signal?.aborted)throw cancelled();
  checkFrame(first);
  checkFrame(last);
  const {width,height}=first;
  if(last.width!==width||last.height!==height||last.sequence<=first.sequence||last.atMs<first.atMs)
    throw new RangeError('Expected advancing frames with matching dimensions.');
  const input=JSON.stringify({width,height,region:region==null?null:box(region),
    first:first.data,last:last.data});
  if(input.length>6401024)throw new RangeError('Frame data too large.');

  const {SystemRoot,LOCALAPPDATA}=process.env;
  const win=process.platform==='win32';
  if(win&&(!SystemRoot||!LOCALAPPDATA||!isAbsolute(LOCALAPPDATA)))throw failed();
  const python=motionPython;
  const info={width,height,firstSequence:first.sequence,lastSequence:last.sequence,
    elapsedMs:last.atMs-first.atMs};
  return new Promise((resolve,reject)=>{
    const child=execFile(python,['-I','-B',script],{
      windowsHide:true,shell:false,timeout:6000,maxBuffer:16384,signal,
      env:{SystemRoot,...(win?{}:{PATH:process.env.PATH}),
        OPENBLAS_NUM_THREADS:'1',OPENCV_OPENCL_RUNTIME:'disabled',
        OPENCV_IO_MAX_IMAGE_WIDTH:'4096',OPENCV_IO_MAX_IMAGE_HEIGHT:'2160',
        OPENCV_IO_MAX_IMAGE_PIXELS:'8847360'}
    },(error,text)=>{
      if(signal?.aborted)return reject(cancelled());
      if(error)return reject(failed());
      try{resolve({...info,...JSON.parse(text)});}catch{reject(failed());}
    });
    child.stdin.on('error',()=>reject(signal?.aborted?cancelled():failed()));
    child.stdin.end(input);
  });
}
