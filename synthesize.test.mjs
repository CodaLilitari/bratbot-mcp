import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {speakable,synthesize,localVoices,voices} from './native/synthesize.mjs';

const line="Hello there. This is a test. Can you hear me?";
const windows={skip:process.platform!=='win32'||process.env.BRATBOT_TEST_SPEECH!=='1',timeout:15000};
const neural={skip:process.env.BRATBOT_TEST_VOICES!=='1'&&(windows.skip||!localVoices),timeout:30000};

function peakOf(pcm){
  let peak=0;
  for(let i=0;i<pcm.length;i+=2)peak=Math.max(peak,Math.abs(pcm.readInt16LE(i)));
  return peak;
}

test('rejects invalid text without echoing it',async()=>{
  for(const input of [null,4,'','  ','?','x'.repeat(241),'<speak>private</speak>',
    'private\nline','private\u0000','private\u2028','private\u202e','private\ud800']){
    await assert.rejects(synthesize(input),error=>error instanceof TypeError&&!error.message.includes('private'));
  }
});

test('symbols stay silent and the words stay as written',async()=>{
  for(const [written,spoken] of [["Hey you. It’s me. 🖤","Hey you. It’s me."],['Hey 🖤.','Hey.'],['You *came* right _up_ to me 🦊👑','You came right up to me'],
    ['Good\u00a0morning ❤️ to you 👨‍👩‍👧!','Good morning to you!'],['Wait… 9 to 5 — it’s #1, ok?','Wait… 9 to 5 — it’s #1, ok?'],['🖤','']])
    assert.equal(speakable(written),spoken);
  await assert.rejects(synthesize('🖤 🦊'),TypeError);
});

test('already aborted requests never start rendering',async()=>{
  await assert.rejects(synthesize(line,AbortSignal.abort()),{name:'AbortError'});
});

test('voice and gain validation precede rendering',async()=>{
  for(const voice of [null,'other','Zira','../coda',{}])
    await assert.rejects(synthesize(line,undefined,0,voice),TypeError);
  for(const gain of [NaN,Infinity,-12.01,3.01,'3',null])
    await assert.rejects(synthesize(line,undefined,gain),TypeError);
});

test('every listed preset has a complete blend of stock voices within safe speed and pitch',async()=>{
  const source=await readFile(new URL('./native/voice.py',import.meta.url),'utf8');
  const profiles=[...source.matchAll(/^ {4}"(\w+)": \(\{(.+?)\}, ([\d.]+), ([\d.]+)\),$/gm)];
  assert.deepEqual(profiles.map(([,name])=>name).sort(),voices.filter(name=>name!=='zira').sort());
  for(const [,name,blend,speed,pitch] of profiles){
    const parts=[...blend.matchAll(/"([ab][fm]_[a-z]+)": ([\d.]+)/g)];
    assert.ok(parts.length>1,name);
    assert.ok(Math.abs(parts.reduce((sum,[,,weight])=>sum+Number(weight),0)-1)<1e-9,name);
    assert.ok(speed>=.9&&speed<=1.1&&pitch>=.92&&pitch<=1,name);
  }
});

test('explicit missing voices never silently substitute Zira',
  {skip:process.platform!=='win32'||localVoices},async()=>{
  for(const voice of ['coda','lily','red'])
    await assert.rejects(synthesize(line,undefined,0,voice),/not installed/);
});

test('installed Kokoro presets return distinct bounded PCM without playback',neural,async()=>{
  assert.ok(localVoices,'Install the optional voices first.');
  const heard=[];
  for(const voice of ['coda','lily','red']){
    const pcm=await synthesize(line,undefined,0,voice);
    assert.ok(pcm.length>48000&&pcm.length<=480000&&pcm.length%2===0);
    assert.ok(heard.every(other=>!pcm.equals(other)));
    assert.equal(peakOf(pcm),16384);
    heard.push(pcm);
  }
});

test('per-line gain is bounded and leaves headroom', {...windows,timeout:30000}, async()=>{
  for(const gain of [-12,3]){
    const pcm=await synthesize(line,undefined,gain,'zira');
    assert.equal(peakOf(pcm),Math.round(16384*10**(gain/20)));
  }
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
