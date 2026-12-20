import test from 'node:test';
import assert from 'node:assert/strict';
import {synthesize} from './native/synthesize.mjs';

const line="Hello there. This is a test. Can you hear me?";
const windows={skip:process.platform!=='win32'||process.env.BRATBOT_TEST_SPEECH!=='1',timeout:15000};

test('rejects invalid text without echoing it',async()=>{
  for(const input of [null,4,'','  ','?','x'.repeat(241),'<speak>private</speak>',
    'private\nline','private\u0000','private\u2028','private\u202e','private\ud800']){
    await assert.rejects(synthesize(input),error=>error instanceof TypeError&&!error.message.includes('private'));
  }
});

test('already aborted requests never start rendering',async()=>{
  await assert.rejects(synthesize(line,AbortSignal.abort()),{name:'AbortError'});
});

test('an in-flight abort cancels the renderer',windows,async()=>{
  const controller=new AbortController();
  const rendering=synthesize(line,controller.signal);
  controller.abort();
  await assert.rejects(rendering,{name:'AbortError'});
});

test('local Zira produces a short, audible raw PCM phrase with headroom',windows,async t=>{
  const pcm=await synthesize(line);
  assert.ok(Buffer.isBuffer(pcm));
  assert.equal(pcm.length%2,0);
  assert.notEqual(pcm.toString('ascii',0,4),'RIFF');
  const seconds=pcm.length/48000;
  assert.ok(seconds>1.5&&seconds<6);
  let peak=0,power=0;
  for(let i=0;i<pcm.length;i+=2){
    const sample=pcm.readInt16LE(i);
    peak=Math.max(peak,Math.abs(sample));
    power+=sample*sample;
  }
  const rms=Math.sqrt(power/(pcm.length/2));
  t.diagnostic('Duration '+seconds.toFixed(2)+' s, peak '+peak+', RMS '+rms.toFixed(0));
  assert.ok(peak>=6000&&peak<=16384);
  assert.ok(rms>350&&rms<8000);
});

test('long speech is rejected before any partial phrase is returned',windows,async()=>{
  await assert.rejects(synthesize('One, two, three. '.repeat(13)),RangeError);
});
