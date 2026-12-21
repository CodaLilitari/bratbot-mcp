import test from 'node:test';
import assert from 'node:assert/strict';
import {createShortMemory} from './native/short-memory.mjs';

const epoch=Date.UTC(2026,11,20,7,15,5);
function fixture(t){
  const clock={ms:epoch};
  const memory=createShortMemory({now:()=>clock.ms});
  t.after(memory.clear);
  return {clock,...memory};
}
function picture(sequence,atMs,size=100){
  // The viewer validates full JPEG structure upstream. Use synthetic bytes.
  const bytes=Buffer.alloc(size,sequence%256);
  bytes.writeUInt16BE(0xffd8);
  bytes.writeUInt16BE(0xffd9,size-2);
  return {sequence,capturedAt:new Date(atMs).toISOString(),
    frame:{data:bytes.toString('base64'),mimeType:'image/jpeg',width:640,height:360}};
}
function clip(count,offset=0,edit=()=>{}){
  const buf=Buffer.alloc(44+count*2);
  buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);
  buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);
  buf.writeUInt32LE(16000,24);buf.writeUInt32LE(32000,28);buf.writeUInt16LE(2,32);
  buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(count*2,40);
  for(let i=0;i<count;i++)buf.writeUInt16LE((offset+i)%65536,44+i*2);
  edit(buf);
  return {data:buf.toString('base64'),mimeType:'audio/wav'};
}
function read(block){
  assert.equal(block.mimeType,'audio/wav');
  const wav=Buffer.from(block.data,'base64');
  const size=(block.endMs-block.startMs)*32;
  assert.equal(wav.length,44+size);
  assert.equal(wav.readUInt32LE(4),36+size);
  assert.equal(wav.toString('ascii',36,40),'data');
  assert.equal(wav.readUInt32LE(40),size);
  assert.equal(wav.readUInt32LE(24),16000);
  return wav.subarray(44);
}

test('default review is chronological, includes both endpoints and uses elapsed time even under bursts',t=>{
  const {pushFrame,watch}=fixture(t);
  for(const n of [5,0,1,2,3,4,6,7,8,9,10,11])
    assert.ok(pushFrame(picture(n,epoch-5000+(n<=5?n*1000:n))));
  assert.equal(pushFrame(picture(5,epoch)),false);
  const result=watch();
  assert.deepEqual(result.frames.map(f=>f.sequence),[0,1,2,3,4,5]);
  assert.deepEqual(result.frames.at(-1),{...picture(5,epoch).frame,sequence:5,atMs:epoch});
  assert.deepEqual([result.startMs,result.endMs],[epoch-5000,epoch]);
  result.frames.at(-1).data='';
  assert.deepEqual(watch({frames:1}).frames,[{...picture(5,epoch).frame,sequence:5,atMs:epoch}]);
  assert.deepEqual(watch({seconds:1}).frames.map(f=>f.sequence),[4,5]);
});

test('ten-second window expires even without pushes, rejects stale and future frames',t=>{
  const {pushFrame,watch,clock}=fixture(t);
  assert.equal(pushFrame(picture(1,epoch-10001)),false);
  assert.equal(pushFrame(picture(2,epoch+1)),false);
  assert.ok(pushFrame({...picture(3,epoch),capturedAt:epoch-10000}));
  assert.equal(watch({seconds:10}).frames.length,1);
  clock.ms++;
  assert.deepEqual(watch({seconds:10}).frames,[]);
});

test('thinning preserves time coverage at count and byte limits',t=>{
  const {pushFrame,watch,clear}=fixture(t);
  for(let n=0;n<=250;n++)pushFrame(picture(n,epoch-10000+n*40));
  assert.deepEqual(watch({seconds:10,frames:2}).frames.map(f=>f.sequence),[0,250]);
  clear();
  for(let n=0;n<=10;n++)pushFrame(picture(n,epoch-10000+n*1000,2000000));
  const {frames}=watch({seconds:10,frames:12});
  assert.equal(frames.length,8);
  assert.deepEqual([frames[0].sequence,frames.at(-1).sequence],[0,10]);
  assert.equal(pushFrame(picture(11,epoch,2400001)),false);
});

test('15-second robot clip is cropped to 10 seconds, shorter reads do not consume it',t=>{
  const {pushAudio,watch,clock}=fixture(t);
  assert.ok(pushAudio(clip(15*16000)));
  assert.deepEqual(watch().audio,[]);
  const [short]=watch({audio:true}).audio;
  assert.deepEqual([short.startMs,short.endMs],[epoch-5000,epoch]);
  assert.equal(read(short).readUInt16LE(),160000%65536);
  const [long]=watch({seconds:10,audio:true}).audio;
  assert.deepEqual([long.startMs,long.endMs],[epoch-10000,epoch]);
  assert.equal(read(long).readUInt16LE(),80000%65536);
  clock.ms+=9999;
  const [tail]=watch({seconds:10,audio:true}).audio;
  assert.deepEqual([tail.startMs,tail.endMs],[epoch-1,epoch]);
  assert.equal(read(tail).readUInt16LE(),(240000-16)%65536);
  clock.ms++;
  assert.deepEqual(watch({seconds:10,audio:true}).audio,[]);
});

test('WAV samples remain clock-aligned through gaps, overlaps and out-of-order arrivals',t=>{
  const {pushAudio,watch}=fixture(t);
  const sound=()=>watch({audio:true}).audio;
  assert.ok(pushAudio(clip(16,30),epoch));
  assert.ok(pushAudio(clip(16,10),epoch-2));
  assert.deepEqual(sound().map(c=>[c.startMs,c.endMs]),[[epoch-3,epoch-2],[epoch-1,epoch]]);
  assert.ok(pushAudio(clip(16,20),epoch-1));
  assert.ok(pushAudio(clip(4,90),epoch-1+1/16));
  const joined=sound();
  assert.equal(joined.length,1);
  const pcm=read(joined[0]);
  assert.deepEqual([0,16,28,29,32,33,47].map(i=>pcm.readUInt16LE(2*i)),[10,20,32,90,93,31,45]);
});

test('odd padded RIFF metadata is excluded and fractional sample times are preserved',t=>{
  const {pushAudio,watch}=fixture(t);
  const block=clip(17);
  const buf=Buffer.from(block.data,'base64');
  const padded=Buffer.concat([buf.subarray(0,36),Buffer.from('JUNK\x01\0\0\0x\0'),buf.subarray(36)]);
  padded.writeUInt32LE(padded.length-8,4);
  assert.ok(pushAudio({...block,data:padded.toString('base64')},epoch-999));
  assert.equal(watch({audio:true}).audio[0].startMs,epoch-1000-1/16);
  const [trimmed]=watch({seconds:1,audio:true}).audio;
  assert.equal(trimmed.startMs,epoch-1000);
  assert.equal(read(trimmed).readUInt16LE(),1);
});

test('bounded disjoint clips, explicit clearing and backwards clock discard old media',t=>{
  const {pushFrame,pushAudio,watch,clear,clock}=fixture(t);
  for(let i=0;i<40;i++)pushAudio(clip(16),epoch-78+2*i);
  const {audio}=watch({audio:true});
  assert.equal(audio.length,32);
  assert.equal(audio.at(-1).endMs,epoch);
  for(const reset of [clear,()=>clock.ms--]){
    pushFrame(picture(1,epoch-10));
    pushAudio(clip(16),epoch-10);
    reset();
    assert.deepEqual(watch({audio:true}),{startMs:clock.ms-5000,endMs:clock.ms,frames:[],audio:[]});
  }
});

test('invalid media and invalid watch settings never yield output',t=>{
  const {pushFrame,pushAudio,watch}=fixture(t);
  const frame=picture(1,epoch);
  for(const bad of [{mimeType:'image/png'},{width:-1},{data:'eA=='},{data:frame.frame.data+'!' }])
    assert.equal(pushFrame({...frame,frame:{...frame.frame,...bad}}),false);
  for(const edit of [
    b=>b.write('RIFX'),b=>b.writeUInt32LE(10,4),b=>b.writeUInt16LE(3,20),
    b=>b.writeUInt16LE(2,22),b=>b.writeUInt32LE(8000,24),b=>b.writeUInt16LE(8,34),
    b=>b.writeUInt32LE(31,40),b=>b.writeUInt32LE(64,40)
  ])assert.equal(pushAudio(clip(16,0,edit)),false);
  assert.equal(pushAudio(clip(240001)),false);
  assert.equal(pushAudio(clip(16),epoch+1),false);
  assert.equal(pushAudio(clip(16),epoch-10000),false);
  assert.equal(pushAudio({...clip(16),mimeType:'audio/mp3'}),false);
  assert.deepEqual(watch({audio:true}).audio,[]);
  assert.deepEqual(watch().frames,[]);
  for(const options of [{seconds:0},{seconds:11},{seconds:1.5},{frames:0},{frames:13},{audio:'yes'}])
    assert.throws(()=>watch(options),RangeError);
});
