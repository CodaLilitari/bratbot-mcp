import {transcribe} from './transcribe.mjs';
import {facts} from '../camera.mjs';

// Keep raw audio out of structuredContent and out of the normal text-only path.
export async function listenTurn(camera,{cue,seconds=10,includeAudio=false,includeReview=false,speechGainDb,voice},signal,recognize=transcribe,drive,perception){
  const {audioBlock,...meta}=await camera.listen(cue,seconds,signal,drive,speechGainDb,voice);
  if(drive)meta.drive=await drive.finish();
  const ok=meta.state==='heard'&&!!audioBlock;
  let note=meta.detail;
  const media=[];
  if(ok){
    meta.microphone=true;
    meta.inputDevice='Bratbot';
    meta.pcMicrophone=false;
    // Sample one owned view before offline recognition can age out the ring.
    // Only the explicitly requested, complete reply WAV can accompany it.
    let review;
    if(includeReview&&perception&&camera.isOwnedLive()&&!signal.aborted){
      try{
        const entry=await perception.review(camera,{seconds:Math.min(10,seconds+1),frames:6},signal);
        if(!entry.isError)review=entry;
      }catch{} // A failed preview must not lose the completed call report.
    }
    const wav=Buffer.from(audioBlock.data,'base64');
    const start=performance.now();
    try{
      signal.throwIfAborted();
      meta.transcript=await recognize(wav.subarray(44),signal);
      meta.recognition=meta.transcript?'transcribed':'no_speech';
      note=meta.transcript?null:'Audio received. No English speech recognized.';
    }catch{
      meta.recognition=signal.aborted?'cancelled':'unavailable';
      if(!signal.aborted)note='Audio received. Local transcription unavailable. Setup-Speech.ps1 installs and checks it on the PC.';
    }finally{wav.fill(0);meta.recognitionMs=Math.round(performance.now()-start);}
    // A cancelled turn returns no media. Keep the report if a tap was requested.
    if(!drive)signal.throwIfAborted();
    if(includeReview&&review&&!signal.aborted&&camera.isOwnedLive()){
      const {frames,startMs,endMs}=review.structuredContent;
      const replyEndMs=meta.replyEndMs;
      meta.review={frames,startMs,endMs,audio:includeAudio&&Number.isSafeInteger(replyEndMs)?
        [{startMs:replyEndMs-meta.replyMs,endMs:replyEndMs,mimeType:audioBlock.mimeType}]:[],
        timing:meta.replyTiming};
      media.push(...review.content.filter(block=>block.type==='image'));
    }
    if(includeAudio&&!signal.aborted&&(!includeReview||camera.isOwnedLive()))media.push(audioBlock);
  }
  return {isError:!ok||!!drive&&(meta.drive.state!=='submitted'||meta.drive.stopResponses<2),
    content:[...(note?[{type:'text',text:note}]:[]),facts(ok?{source:'robot microphone',...meta}:meta),...media],
    structuredContent:meta};
}
