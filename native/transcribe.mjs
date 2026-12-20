import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('./transcribe.py',import.meta.url));
const cancelled=()=>new DOMException('Transcription cancelled.','AbortError');
const failed=()=>Error('Local English speech recognition unavailable.');

// One private process per clip. Only PCM travels over stdin and only text over stdout.
export async function transcribe(pcm,signal){
  if(signal?.aborted)throw cancelled();
  if(!Buffer.isBuffer(pcm)||pcm.length<2||pcm.length>16000*2*15||pcm.length%2)
    throw new TypeError('Expected 16 kHz mono s16le audio up to 15 seconds.');
  const {SystemRoot,LOCALAPPDATA,USERPROFILE}=process.env;
  if(process.platform!=='win32'||!SystemRoot||!LOCALAPPDATA||!USERPROFILE)throw failed();
  const base=join(LOCALAPPDATA,'BratbotMCP','speech');
  const python=join(base,'venv','Scripts','python.exe');
  const packages=join(base,'venv','Lib','site-packages');
  const model=join(USERPROFILE,'.cache','huggingface','hub','models--Systran--faster-whisper-small.en',
    'snapshots','d1d751a5f8271d482d14ca55d9e2deeebbae577f');
  return new Promise((resolve,reject)=>{
    const child=execFile(python,['-I','-B','-X','utf8',script,packages,model],{
      shell:false,windowsHide:true,timeout:15000,maxBuffer:16384,signal,
      env:{SystemRoot,HF_HOME:packages,HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',
        HF_HUB_DISABLE_IMPLICIT_TOKEN:'1',TOKENIZERS_PARALLELISM:'false',OPENBLAS_NUM_THREADS:'1'}
    },(error,text)=>{
      if(signal?.aborted)return reject(cancelled());
      if(error)return reject(failed());
      resolve(text.trim());
    });
    child.stdin.on('error',()=>reject(signal?.aborted?cancelled():failed()));
    child.stdin.end(pcm);
  });
}
