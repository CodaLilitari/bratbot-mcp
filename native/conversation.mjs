import {transcribe} from './transcribe.mjs';

// Keep raw audio out of structuredContent and out of the normal text-only path.
export async function listenTurn(camera,{cue,seconds=10,includeAudio=false},signal,recognize=transcribe,drive){
  const {audioBlock,...meta}=await camera.listen(cue,seconds,signal,drive);
  if(drive)meta.drive=await drive.finish();
  const ok=meta.state==='heard'&&!!audioBlock;
  const content=[{type:'text',text:meta.detail}];
  if(ok){
    meta.microphone=true;
    meta.inputDevice='Bratbot';
    meta.pcMicrophone=false;
    const wav=Buffer.from(audioBlock.data,'base64');
    try{
      signal.throwIfAborted();
      meta.transcript=await recognize(wav.subarray(44),signal);
      meta.recognition=meta.transcript?'transcribed':'no_speech';
      content[0].text=meta.transcript?JSON.stringify({source:'robot microphone',transcript:meta.transcript}):
        'Audio received. No English speech recognized.';
    }catch{
      meta.recognition='unavailable';
      content[0].text='Audio received. Local transcription unavailable.';
    }finally{wav.fill(0);}
    signal.throwIfAborted();
    if(includeAudio)content.push(audioBlock);
  }
  if(drive)content.push({type:'text',text:JSON.stringify(meta.drive)});
  return {isError:!ok||!!drive&&(meta.drive.state!=='submitted'||meta.drive.stopResponses<2),
    content,structuredContent:meta};
}
