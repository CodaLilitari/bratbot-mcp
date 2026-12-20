import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('./synthesize.ps1',import.meta.url));
const maxBytes=24000*2*10;
const cancelled=()=>new DOMException('Speech synthesis cancelled.','AbortError');
const failed=()=>Error('Local speech synthesis failed.');

// Return one complete utterance or fail. Never pass a partial phrase to the speaker.
export async function synthesize(text,signal){
  if(signal?.aborted)throw cancelled();
  if(typeof text!=='string'||text.length>240||!/[\p{L}\p{N}]/u.test(text)||
     /[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)){
    throw new TypeError('Use one line of plain text, 1 to 240 characters.');
  }
  if(process.platform!=='win32')throw Error('Local speech requires Windows.');
  const {SystemRoot}=process.env;
  const exe=join(SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise((resolve,reject)=>{
    const proc=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-File',script],
      {windowsHide:true,shell:false,stdio:['pipe','pipe','ignore'],env:{SystemRoot}});
    const chunks=[];
    let length=0,done=false;
    const timer=setTimeout(()=>finish(Error('Local speech synthesis timed out.')),12000);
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
      // One gain for the whole phrase keeps the voice's dynamics and 6 dB of headroom.
      const gain=Math.min(2,16384/peak);
      for(let i=0;i<length;i+=2)pcm.writeInt16LE(Math.round(pcm.readInt16LE(i)*gain),i);
      finish(null,pcm);
    });
    signal?.addEventListener('abort',abort,{once:true});
    proc.stdin.end(text.trim(),'utf8');
  });
}
