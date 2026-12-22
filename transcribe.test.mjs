import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {synthesize,voices} from './native/synthesize.mjs';
import {transcribe} from './native/transcribe.mjs';

const local={skip:process.platform!=='win32'||process.env.BRATBOT_TEST_SPEECH!=='1',timeout:65000};
const max=16000*2*15;

test('local recognition rejects invalid clips and honours pre-cancellation',async()=>{
  for(const bad of [null,'audio',new Uint8Array(2),Buffer.alloc(0),Buffer.alloc(3),Buffer.alloc(max+2)])
    await assert.rejects(transcribe(bad),TypeError);
  await assert.rejects(transcribe(Buffer.alloc(2),AbortSignal.abort()),{name:'AbortError'});
});

test('recognition expects the robot and every named voice',async()=>{
  const source=await readFile(new URL('./native/transcribe.py',import.meta.url),'utf8');
  const expected=/hotwords="([^"]+)"/.exec(source)?.[1]??'';
  for(const name of ['bratbot',...voices.filter(voice=>voice!=='zira')])
    assert.match(expected,new RegExp('\\b'+name+'\\b','i'));
});

test('local recognition cancels an active subprocess',local,async()=>{
  const controller=new AbortController();
  const pending=transcribe(Buffer.alloc(max),controller.signal);
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
});

// Zira outputs 24 kHz. Interpolate at 16 kHz and add deterministic test noise.
function sample(pcm,gain,noise){
  const audio=Buffer.alloc(2*Math.floor(pcm.length/3));
  let seed=7;
  for(let i=0;i<audio.length/2;i++){
    const at=Math.floor(i*1.5)*2;
    const value=(pcm.readInt16LE(at)+pcm.readInt16LE(at+i%2*2))/2;
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    audio.writeInt16LE(Math.round(gain*value+noise*(seed/2**31-1)),i*2);
  }
  return audio;
}

test('offline English recognition distinguishes speech from silence and noise',local,async t=>{
  const voice=await synthesize('Can you hear me? The blue book is on the table.');
  for(const [name,pcm,speech] of [
    ['clean',sample(voice,1,0),true],
    ['quiet',sample(voice,0.04,0),true],
    ['noisy',sample(voice,0.45,500),true],
    ['silence',Buffer.alloc(max),false],
    ['noise',sample(voice,0,400),false]
  ]){
    const start=performance.now();
    const text=await transcribe(pcm);
    t.diagnostic(name+' '+Math.round(performance.now()-start)+' ms');
    if(speech)assert.match(text,/can you hear me.*blue book is on the table/i);
    else assert.equal(text,'');
  }
});
