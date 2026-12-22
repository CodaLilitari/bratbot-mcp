import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {respell} from '../say-as.mjs';

const script=fileURLToPath(new URL('./synthesize.ps1',import.meta.url));
const neural=fileURLToPath(new URL('./voice.py',import.meta.url));
const folder=join(process.env.LOCALAPPDATA||'','BratbotMCP','kokoro-v1');
const python=join(folder,'venv','Scripts','python.exe');
export const localVoices=process.platform==='win32'&&isAbsolute(folder)&&existsSync(python)&&
  ['kokoro-v1.0.onnx','voices-v1.0.bin','venv/Lib/site-packages/kokoro_onnx/__init__.py']
    .every(file=>existsSync(join(folder,file)));
// Every name except Zira needs a profile in voice.py.
export const voices=Object.freeze(['coda','lily','red','zira']);
const maxBytes=24000*2*10;
// Most of this is loading the model. A busy PC can need 25 seconds for a ten-second line.
export const renderLimitMs=45000;
const cancelled=()=>new DOMException('Speech synthesis cancelled.','AbortError');
const failed=()=>Error('Local speech synthesis failed.');

// The voices read symbols out by name, so a heart becomes "black heart". Leave them out.
export const speakable=text=>text
  .replace(/\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F|\u200D\p{Extended_Pictographic})*|[*_~`]/gu,' ')
  .replace(/\p{Zs}+/gu,' ').replace(/ (?=[.,!?;:])|^ | $/g,'');

// Return one complete utterance or fail. Never pass a partial phrase to the speaker.
export async function synthesize(text,signal,gainDb=0,voice='zira'){
  if(signal?.aborted)throw cancelled();
  if(!voices.includes(voice))throw new TypeError('Unknown voice.');
  if(!Number.isFinite(gainDb)||gainDb < -12||gainDb>3)throw new TypeError('Invalid speech gain.');
  if(typeof text==='string')text=speakable(text);
  if(typeof text!=='string'||text.length>240||!/[\p{L}\p{N}]/u.test(text)||
     /[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)){
    throw new TypeError('Use one line of plain text, 1 to 240 characters.');
  }
  const line=respell(text);
  if(line.length>240)throw new RangeError('Speech exceeds 240 characters. Shorten the message.');
  if(process.platform!=='win32')throw Error('Local speech requires Windows.');
  const {SystemRoot}=process.env;
  const sapi=voice==='zira';
  if(!sapi&&!localVoices)throw Error('Optional local voices are not installed.');
  const exe=sapi?join(SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'):python;
  const args=sapi?['-NoLogo','-NoProfile','-NonInteractive','-File',script]:
    ['-I','-B','-X','utf8',neural,folder,voice];
  return new Promise((resolve,reject)=>{
    const proc=spawn(exe,args,{windowsHide:true,shell:false,stdio:['pipe','pipe','ignore'],
      env:{SystemRoot,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}});
    const chunks=[];
    let length=0,done=false;
    const timer=setTimeout(()=>finish(new DOMException('Local speech synthesis timed out.','TimeoutError')),renderLimitMs);
    const abort=()=>finish(cancelled());
    const fail=()=>finish(failed());
    function finish(error,pcm){
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      if(error){
        proc.stdin.destroy();
        proc.stdout.destroy();
        if(proc.exitCode===null)proc.kill();
        reject(error);
      }else resolve(pcm);
    }
    proc.on('error',fail);
    proc.stdin.on('error',fail);
    proc.stdout.on('error',fail);
    proc.stdout.on('data',chunk=>{
      length+=chunk.length;
      if(length>maxBytes)return fail();
      chunks.push(chunk);
    });
    proc.once('close',code=>{
      if(done)return;
      if(code===2)return finish(new RangeError('Speech exceeds 10 seconds. Shorten the message.'));
      if(code!==0||!length||length%2)return fail();
      const pcm=Buffer.concat(chunks,length);
      let peak=0;
      for(let i=0;i<length;i+=2)peak=Math.max(peak,Math.abs(pcm.readInt16LE(i)));
      if(!peak)return fail();
      // One gain across the line. The loudest setting leaves about 3 dB of headroom.
      const gain=Math.min(2,16384/peak)*10**(gainDb/20);
      for(let i=0;i<length;i+=2)pcm.writeInt16LE(Math.round(pcm.readInt16LE(i)*gain),i);
      finish(null,pcm);
    });
    signal?.addEventListener('abort',abort,{once:true});
    proc.stdin.end(line,'utf8');
  });
}
